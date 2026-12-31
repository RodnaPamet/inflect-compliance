/**
 * MCP request authentication — the single entry gate for /api/mcp.
 *
 * INHERITS the existing machine-to-machine auth exactly: a Bearer TenantApiKey
 * is verified by `verifyApiKey` (the SAME function every public `/api/**` route
 * uses via `getLegacyCtx`), producing a full RLS-scoped `RequestContext`
 * (tenantId, userId = key creator, role, appPermissions derived from scopes,
 * apiKeyId, apiKeyScopes). There is NO parallel auth path — the MCP server is a
 * thin adapter over this.
 *
 * On top of key verification, MCP access requires the `mcp:read` CAPABILITY
 * scope — a key valid for the REST API cannot reach the agent surface unless it
 * was explicitly minted with `mcp:read`. Individual tools then additionally
 * enforce their RESOURCE scope (e.g. `risks:read`) + the usecase's own
 * permission check + RLS. `mcp:read` is the "may talk to MCP at all" gate;
 * resource scopes gate individual tools.
 *
 * THIRD GATE, and it asks a different question from the other two. Scope asks
 * what a credential may do; the agent-registration gate asks WHO IS ACTING. A
 * tenant with `requireRegisteredAgent` on refuses a key that does not name an
 * ACTIVE `RegisteredAgent`, however widely scoped that key is — so the register
 * is what decides which agents may run, and suspending an agent there actually
 * stops its traffic. Refusals write a hash-chained `AUTHZ_DENIED` row.
 *
 * The gate runs LAST, after key verification and the capability check, for the
 * same reason the read-tier rate limiter sits after the JWT gate: an
 * unauthenticated or unscoped caller should get the cheaper refusal, and the
 * expensive one should not be reachable by anyone holding no valid key.
 *
 * FOURTH GATE (Epic Agentic 2), and it asks the question the other three cannot:
 * WHOSE AUTHORITY IS THIS? `verifyApiKey` derives `role` and `appPermissions`
 * from the KEY'S SCOPES alone, so a key minted with `risks:write` by a READER
 * resolves to EDITOR with `risks.create` — reach its principal never had. That
 * is the confused deputy exactly as documented: ambient scope, no per-action
 * check against the requesting identity. `resolveAgentAuthority` resolves the
 * principal through the SAME `resolveTenantContext` a signed-in human goes
 * through and intersects the two, so the credential can never exceed the person
 * it speaks for. A principal that no longer resolves is a refusal, audited with
 * a reason naming the credential to rebind — see `agent-authority.ts`.
 *
 * ## TWO CREDENTIAL SHAPES REACH THIS DOOR, AND ONLY THIS DOOR
 *
 *   • `iflk_…` — the long-lived `TenantApiKey`. No audience: it may reach any
 *     tool its agent is granted, exactly as before.
 *   • `ifxt_…` — an RFC 8693 EXCHANGED token, minted at `POST /api/mcp/token`
 *     from one of those keys and scoped to a named audience (a set of tool
 *     names, or the resources surface). Short-lived, signed, and refused at
 *     anything outside its audience — see `token-exchange.ts`.
 *
 * An exchanged token is accepted HERE and nowhere else. `getTenantCtx`'s API-key
 * path recognises `iflk_` only, so an `ifxt_` presented at `/api/t/**` is a 401.
 * That is deliberate and is half of the audience property: a credential minted
 * for one MCP tool is not a credential for the REST surface either. It also
 * means the workflow engine — which enters through `resolveMcpInvocation` with a
 * ctx built by `getTenantCtx` — can never be started with an exchanged token, so
 * there is no path where orchestration launders a narrow audience into a wide
 * one.
 *
 * The exchanged token names its issuing key by ID and carries no copy of it.
 * Resolution goes through `resolveApiKeyById`, which runs the IDENTICAL
 * revocation / expiry / tenant-liveness checks `verifyApiKey` runs — the same
 * function tail, not a second implementation — so a key revoked after exchange
 * cannot be used through the token it minted.
 */
import type { NextRequest } from 'next/server';

import { extractBearerToken, resolveApiKeyById, verifyApiKey } from '@/lib/auth/api-key-auth';
import {
    assertRegisteredAgent,
    evaluateAgentRegistration,
    governedAgentIdOf,
    type AgentGateVerdict,
} from '@/lib/agentic/agent-registration-gate';
import {
    resolveAutonomyCeiling,
    riskTierCeilingFor,
} from '@/lib/agentic/autonomy-ceiling';
import {
    isExchangedToken,
    mintExchangedToken,
    verifyExchangedToken,
    MCP_RESOURCES_AUDIENCE,
    type Clock,
    type MintedToken,
    systemClock,
} from './token-exchange';
import { mayUsePersonTools } from '@/lib/modules/person-tools';
import { isKnownMcpTool, MCP_MODULE_PERSON_TOOL_NAMES, MCP_TOOL_NAMES } from './tool-catalogue';
import { parseExternalToolName } from './external-tool-name';
import { admitsMcpEndpoint } from './endpoint-scope';
import { pinFromCard } from '@/lib/agentic/policy-card-pin';
import { resolveExternalReadTools } from './tools/external-tools';
import {
    resolveAgentAuthority,
    PrincipalUnresolvedError,
    type AgentPrincipal,
    type PrincipalDenialReason,
} from '@/lib/agentic/agent-authority';
import { listGrantedToolNames } from '@/lib/agentic/agent-tool-exposure';
import { pausedProposeTools } from '@/lib/agentic/module-skill-brake';
import { loadPolicyCardInForce } from '@/lib/agentic/policy-card-store';
import { appendAuditEntry } from '@/lib/audit';
import { logger } from '@/lib/observability/logger';
import { unauthorized, forbidden, badRequest } from '@/lib/errors/types';
import { NOT_IN_EDITION } from '@/lib/edition/edition';
import { tenantRefusesSideDoor } from '@/lib/edition/tenant-edition';
import { readPolicyOf, withPolicyDomains } from '@/lib/server/module-policy-surface.server';
import type { RequestContext } from '@/app-layer/types';

import { denyToolCall, type McpInvocation } from './authorize';

/**
 * Enforce an MCP capability scope (`mcp:read` or `mcp:propose`). Mirrors
 * `enforceApiKeyScope`'s grant logic (`*` / `mcp:*` / `mcp:<cap>`). `mcp:read`
 * is the endpoint gate; `mcp:propose` gates the propose-not-commit write tools
 * and is strictly more privileged. Throws `forbidden` when the key lacks it.
 */
export function enforceMcpCapability(ctx: RequestContext, capability: 'read' | 'propose' | 'orchestrate'): void {
    const scopes = ctx.apiKeyScopes;
    // Session-auth (no api key) — MCP is API-key only, but be defensive.
    if (!scopes) return;
    if (scopes.includes('*') || scopes.includes('mcp:*') || scopes.includes(`mcp:${capability}`)) return;
    throw forbidden(`API key does not have the "mcp:${capability}" capability scope.`);
}

export interface McpAuthResult {
    /**
     * The EFFECTIVE context — principal ∧ credential. Every tool runs on this,
     * never on the raw key context, which is why it is the only `ctx` this
     * module returns.
     */
    ctx: RequestContext;
    /** Everything one tool call is authorized against. */
    invocation: McpInvocation;
}

const PRINCIPAL_DENIAL_MESSAGE: Record<PrincipalDenialReason, string> = {
    principal_not_a_member:
        'The user this API key was created by is no longer a member of this tenant. An agent holds its principal\'s authority and no more, so the key must be re-minted by a current member.',
    principal_deactivated:
        'The user this API key was created by has been deactivated. An agent holds its principal\'s authority and no more.',
    principal_removed:
        'The user this API key was created by has been removed from this tenant. An agent holds its principal\'s authority and no more.',
    principal_tenant_unavailable:
        'This API key\'s principal could not be resolved in this tenant.',
};

/**
 * The refusal when a credential\'s principal no longer resolves. ONE
 * hash-chained `AUTHZ_DENIED` row, best-effort, then the 403 — the same shape
 * the registration gate uses, because it is the same class of event.
 */
async function denyUnresolvedPrincipal(
    ctx: RequestContext,
    reason: PrincipalDenialReason,
    surface: { method: string; path: string },
): Promise<never> {
    try {
        await appendAuditEntry({
            tenantId: ctx.tenantId,
            userId: ctx.userId,
            actorType: 'API_KEY',
            // The KEY, not the user — the credential is the thing an operator
            // has to act on, and the user is already in `userId`.
            entity: 'TenantApiKey',
            entityId: ctx.apiKeyId ?? 'unknown-api-key',
            action: 'AUTHZ_DENIED',
            details: `Agent principal unresolved for ${surface.method} ${surface.path}`,
            detailsJson: {
                category: 'access',
                event: 'authz_denied',
                gate: 'agent_principal',
                reason,
                apiKeyId: ctx.apiKeyId ?? null,
                agentId: ctx.agentId ?? null,
                method: surface.method,
                path: surface.path,
            },
            requestId: ctx.requestId,
            metadataJson: { apiKeyId: ctx.apiKeyId ?? null, reason },
        });
    } catch (err) {
        logger.warn('audit: failed to record agent-principal AUTHZ_DENIED', {
            requestId: ctx.requestId,
            tenantId: ctx.tenantId,
            error: err instanceof Error ? err.message : String(err),
        });
    }
    throw forbidden(PRINCIPAL_DENIAL_MESSAGE[reason]);
}

/**
 * The refusal of a key that may reach `/api/mcp` only through an exchanged,
 * audience-scoped token, presented directly (#5004). ONE hash-chained
 * `AUTHZ_DENIED` row, best-effort, then the 403. The message names the remedy:
 * it is a configuration the caller can fix, as the gate's other refusals do.
 */
const DIRECT_KEY_USE_MESSAGE =
    'This API key may reach MCP tools only through an audience-scoped token. ' +
    'Exchange it at POST /api/mcp/token for the tools you will call, and present that token instead.';

/**
 * A run cannot be started with an exchanged token (`getTenantCtx` does not
 * accept one), and every tool call a run makes carries no audience. So a key
 * that requires the exchange starts no run: the engine would otherwise be the
 * way around the requirement.
 */
const RUN_START_MESSAGE =
    'This API key may reach MCP tools only through an audience-scoped token, and an agent run ' +
    'calls its tools with no audience. Start runs with a key that does not require the exchange.';

async function denyDirectKeyUse(
    ctx: RequestContext,
    surface: { method: string; path: string },
    message: string = DIRECT_KEY_USE_MESSAGE,
): Promise<never> {
    try {
        await appendAuditEntry({
            tenantId: ctx.tenantId,
            userId: ctx.userId,
            actorType: 'API_KEY',
            entity: 'TenantApiKey',
            entityId: ctx.apiKeyId ?? 'unknown-api-key',
            action: 'AUTHZ_DENIED',
            details: `API key presented directly at ${surface.method} ${surface.path}; it requires an exchanged token`,
            detailsJson: {
                category: 'access',
                event: 'authz_denied',
                gate: 'token_exchange_required',
                reason: 'TOKEN_EXCHANGE_REQUIRED',
                apiKeyId: ctx.apiKeyId ?? null,
                agentId: ctx.agentId ?? null,
                method: surface.method,
                path: surface.path,
            },
            requestId: ctx.requestId,
            metadataJson: { apiKeyId: ctx.apiKeyId ?? null, reason: 'TOKEN_EXCHANGE_REQUIRED' },
        });
    } catch (err) {
        logger.warn('audit: failed to record token-exchange AUTHZ_DENIED', {
            requestId: ctx.requestId,
            tenantId: ctx.tenantId,
            error: err instanceof Error ? err.message : 'non-Error thrown',
        });
    }
    throw forbidden(message);
}

/**
 * Refuse a key that requires the exchange at the start of an agent run (#5004),
 * with the same audited row as the refusal at `/api/mcp`. Asked by
 * `startWorkflowRun` before the run row exists. A no-op for every other caller.
 */
export async function assertRunStartNotByExchangeOnlyKey(
    ctx: RequestContext,
    surface: { method: string; path: string },
): Promise<void> {
    if (ctx.apiKeyRequiresTokenExchange !== true) return;
    await denyDirectKeyUse(ctx, surface, RUN_START_MESSAGE);
}

/**
 * A credential that has been verified and admitted to the endpoint, and
 * nothing more: no registration gate yet, and no invocation.
 *
 * ## Why authentication is two steps (#4205)
 *
 * Building the invocation is the expensive half. It resolves the principal,
 * loads the policy card and sends one live `tools/list` to every external
 * connection the agent has grants on. `/api/mcp` charges the per-key budget
 * between the two steps, so a key that is over its budget, or a request that
 * is malformed, is refused before any of that work is done. When the budget
 * was charged after the whole of authentication, a key over its budget still
 * drove those outbound calls on every request, and a malformed body drove them
 * without being charged at all.
 */
export interface VerifiedMcpCredential {
    /** The raw key context. `apiKeyId` is the verified key, and the budget's key. */
    keyCtx: RequestContext;
    audience: readonly string[] | null;
    tokenExpiresAt: Date | null;
    now: Clock;
    surface: { method: string; path: string };
}

/**
 * Infleqt Audit has no MCP (0H): a key in an audit-edition workspace is
 * refused at `/api/mcp` and at the token exchange, whatever its scopes. The
 * key's tenant row is already loaded, so a workspace with no organization
 * costs no query.
 */
async function assertEditionAdmitsMcp(organizationId: string | null | undefined): Promise<void> {
    if (await tenantRefusesSideDoor({ organizationId }, 'mcp')) {
        throw forbidden('MCP is not part of Infleqt Audit.', { reason: NOT_IN_EDITION });
    }
}

/**
 * Step one: verify the Bearer credential and its MCP capability scope. Cheap:
 * a key lookup and, for an exchanged token, a signature check. Throws
 * `unauthorized` if the key is missing or invalid, and `forbidden` if it lacks
 * an MCP capability scope.
 */
export async function verifyMcpCredential(
    req: NextRequest,
    options: { now?: Clock } = {},
): Promise<VerifiedMcpCredential> {
    const now = options.now ?? systemClock;
    const token = extractBearerToken(req.headers.get('authorization'));
    if (!token) {
        throw unauthorized('MCP requires a Bearer TenantApiKey');
    }

    const clientIp =
        req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
        req.headers.get('x-real-ip') ??
        null;

    // Two credential shapes, ONE resolution tail. An exchanged token is verified
    // (signature, server, expiry — all on the injected clock) and then resolves
    // its ISSUING KEY through the same checks a directly-presented key gets, so
    // there is no second set of liveness rules for the token path to drift from.
    let audience: readonly string[] | null = null;
    let tokenExpiresAt: Date | null = null;
    let result;
    if (isExchangedToken(token)) {
        const claims = verifyExchangedToken(token, { now });
        audience = claims.audience;
        tokenExpiresAt = claims.expiresAt;
        result = await resolveApiKeyById(claims.apiKeyId, clientIp);
        // A token whose tenant no longer matches the key's is refused rather
        // than trusted: the claim is signed, but the KEY is the authority on
        // which tenant it belongs to, and a mismatch means one of them moved.
        if (result.valid && result.ctx.tenantId !== claims.tenantId) {
            throw unauthorized('MCP token does not match its issuing credential.');
        }
    } else {
        result = await verifyApiKey(token, clientIp);
    }
    if (!result.valid) {
        throw unauthorized(`API key authentication failed: ${result.reason}`);
    }

    // Capability gate: the key must carry an MCP capability — `mcp:read`
    // (read tools) or `mcp:propose` (propose tools), or `mcp:*` / `*`. Individual
    // read tools still require `mcp:read`; propose tools require `mcp:propose`.
    const scopes = result.ctx.apiKeyScopes ?? [];
    if (!admitsMcpEndpoint(scopes)) {
        throw forbidden('API key does not have an MCP capability scope (mcp:read / mcp:propose).');
    }
    await assertEditionAdmitsMcp(result.apiKey.tenant.organizationId);

    return {
        keyCtx: result.ctx,
        audience,
        tokenExpiresAt,
        now,
        surface: { method: req.method, path: new URL(req.url).pathname },
    };
}

/**
 * Step two: the agent-registration gate, then the invocation. Throws (and
 * audits) when this tenant requires every agent to be in the register and this
 * credential is not bound to an ACTIVE one.
 */
export async function completeMcpAuthentication(verified: VerifiedMcpCredential): Promise<McpAuthResult> {
    // A key that requires the exchange is refused when presented directly
    // (#5004). Asked here rather than in `verifyMcpCredential` so the refusal
    // comes after the per-key budget is charged — a holder repeating it spends
    // its own budget and cannot manufacture denial rows for free — and before
    // the registration gate and the invocation, which it makes moot.
    if (verified.audience === null && verified.keyCtx.apiKeyRequiresTokenExchange === true) {
        await denyDirectKeyUse(verified.keyCtx, verified.surface);
    }

    // Its return value is the LIVE ACTIVE agent, or null — a narrower thing than
    // `ctx.agentId`, and the two are used for different jobs. This value keys the
    // deny-by-default tool allowlist, which must apply only to an agent the
    // register currently vouches for. `ctx.agentId` remains the ATTRIBUTION: a
    // proposal made by an agent whose tenant does not enforce the gate is still
    // that agent's proposal, and narrowing the attribution to "only when ACTIVE"
    // would write those rows unattributed. The gate decides whether the request
    // runs and what it may reach; it does not decide who made it.
    const verdict = await assertRegisteredAgent(verified.keyCtx, verified.surface);

    const invocation = await buildMcpInvocation(verified.keyCtx, verdict, verified.surface, {
        audience: verified.audience,
        tokenExpiresAt: verified.tokenExpiresAt,
        now: verified.now,
        ownRecordTools: true,
    });
    return { ctx: invocation.ctx, invocation };
}

/**
 * Authenticate an MCP HTTP request in one call: `verifyMcpCredential` then
 * `completeMcpAuthentication`. Throws `unauthorized` if the Bearer key is
 * missing/invalid, `forbidden` if the key lacks an MCP capability scope, and
 * `forbidden` again (with a hash-chained `AUTHZ_DENIED` row) if the tenant
 * requires registered agents and this key does not name an ACTIVE one.
 *
 * `/api/mcp` calls the two steps separately, to charge the per-key budget
 * between them.
 */
export async function authenticateMcpRequest(
    req: NextRequest,
    options: { now?: Clock } = {},
): Promise<McpAuthResult> {
    return completeMcpAuthentication(await verifyMcpCredential(req, options));
}

/**
 * Assemble everything one tool call is authorized against.
 *
 * Exported because `/api/mcp` is not the only caller of the tool funnel: the
 * agentic workflow engine composes the same tools under a run model, and its
 * whole premise is that it "adds orchestration, NOT new authority". That is only
 * true while it enters through this door. `resolveMcpInvocation` below is the
 * engine's entry point.
 *
 * Throws `forbidden` — after exactly one hash-chained `AUTHZ_DENIED` row — when
 * the credential's principal no longer resolves.
 */
export interface BuildInvocationOptions {
    /**
     * The RFC 8693 audience of the presented token, or `null` for a caller
     * holding the long-lived key itself. `null` and `[]` are different — see
     * `McpInvocation.audience`.
     */
    audience?: readonly string[] | null;
    /** The exchanged token's expiry, re-checked at every tool boundary. */
    tokenExpiresAt?: Date | null;
    /** Injected clock, threaded onto the invocation for the funnel to use. */
    now?: Clock;
    /**
     * Tool calls this run has ALREADY made, for the policy card's per-run
     * budget.
     *
     * The workflow engine resolves a fresh invocation for each execution
     * SEGMENT — a run that pauses at a human checkpoint and resumes gets a
     * second one — so a counter that started at zero every time would hand a run
     * a full budget per checkpoint, and the per-run cap would bound a segment
     * rather than a run. The engine passes its resume position; a direct tool
     * call has nothing before it and correctly starts at zero.
     */
    actionsAlready?: number;
    /**
     * Whether the external catalogues are read: `'LIVE'` (the default, and what
     * every run and every MCP call uses) or `'NOT_READ'`.
     *
     * Reading them is not a read of our own tables. For each connection the
     * agent holds a grant on it decrypts the secret, mints a credential (an
     * Entra exchange can rotate the refresh token, which is WRITTEN back to the
     * connection row, and audited), and sends a live `tools/list` to a third
     * party's server under that server's timeout. A run needs that; a page that
     * only DESCRIBES what a run would be offered must not pay it, or every view
     * becomes a credential exchange and an outbound call.
     *
     * `'NOT_READ'` can only narrow: the invocation carries no external tools,
     * so nothing external is offered, and the grant list is untouched. An
     * invocation built this way is a description, never a run's: its caller
     * must say that external tools were not probed rather than report them as
     * unoffered (`agent-canvas-projection.ts`).
     */
    externalCatalogues?: 'LIVE' | 'NOT_READ';
    /**
     * The workflow run this invocation is built for (Agent 365 Step 5b3). Only
     * a Work IQ connection reads it: its tools are called with the run's
     * member token exchanged through the agent identity, so a build for no
     * run offers no Work IQ tool.
     */
    runId?: string;
    /** The caller is at `/api/mcp` with a key: see `McpInvocation.ownRecordTools`. */
    ownRecordTools?: true;
    /** The caller is the product's own assistant: see `McpInvocation.askedInAssistant`. */
    askedInAssistant?: true;
}

export async function buildMcpInvocation(
    keyCtx: RequestContext,
    verdict: AgentGateVerdict,
    surface: { method: string; path: string },
    options: BuildInvocationOptions = {},
): Promise<McpInvocation> {
    // Authority: resolve the human this credential speaks for and narrow the
    // context to what BOTH of them hold. A SESSION context has already been
    // through `resolveTenantContext` in `getTenantCtx`, so it IS its own
    // principal and re-resolving would be a second identical query — the
    // narrowing only has anything to do when a credential is involved.
    let ctx = keyCtx;
    let principal: AgentPrincipal = {
        userId: keyCtx.userId,
        role: keyCtx.role,
        appPermissions: keyCtx.appPermissions,
        permissions: keyCtx.permissions,
    };

    if (keyCtx.apiKeyId) {
        try {
            const authority = await resolveAgentAuthority(keyCtx);
            ctx = authority.ctx;
            principal = authority.principal;
        } catch (err) {
            if (err instanceof PrincipalUnresolvedError) {
                await denyUnresolvedPrincipal(keyCtx, err.reason, surface);
            }
            throw err;
        }
    }

    // A workspace in EXPLICIT module mode reaches no GRC route, and this funnel
    // is not a route: `/api/mcp` and every engine arrive here instead. So the
    // GRC keys go off on both halves of the authority, and each GRC tool is
    // withheld and refused by the key it already asks for.
    const policy = await readPolicyOf(ctx);
    ctx = policy === 'LEGACY' ? ctx : { ...ctx, appPermissions: withPolicyDomains(ctx.appPermissions, policy) };
    principal =
        policy === 'LEGACY'
            ? principal
            : { ...principal, appPermissions: withPolicyDomains(principal.appPermissions, policy) };

    // The agent the register VOUCHES for. Keys the grant list, the policy card's
    // identity, and every existing reader of `inv.agentId`.
    const agentId = verdict.agentId;

    // The agent whose own controls GOVERN this call — the vouched one, or one an
    // operator has suspended. `governedAgentIdOf` is the single place the
    // SUSPENDED-only rule is spelled; do not re-derive it here or downstream.
    const governedAgentId = governedAgentIdOf(verdict);

    // Deny-by-default exposure, read fresh per request so a revoke takes effect
    // on the next call. THREE answers, not two:
    //
    //   a Set of names — the vouched agent's grants.
    //   an EMPTY Set   — an agent that GOVERNS but is not vouched for, i.e.
    //                    suspended. `isToolExposed` reads an empty set as
    //                    deny-all, which is what `listGrantedToolNames`' own
    //                    docstring already says an empty set means.
    //   `null`         — no governed agent at all: a signed-in human, an
    //                    ordinary integration key, a tenant that switched the
    //                    register off, a DRAFT or RETIRED binding. No list to
    //                    consult; see `agent-tool-exposure.ts` for why that is
    //                    not an exposure bypass.
    //
    // The suspended case does NOT read `RegisteredAgentTool`. Its grant rows are
    // intact and irrelevant: the refusal is about the agent's standing, not
    // about its grants, and consulting them would make a stopped agent's reach
    // depend on a list again — which is the thing the operator just overrode.
    const grantedTools =
        agentId !== null
            ? await listGrantedToolNames(ctx.tenantId, agentId)
            : governedAgentId !== null
              ? new Set<string>()
              : null;

    // The agent's policy card, read fresh per request for the same reason the
    // grants are: an operator who narrows a card has to see the NEXT call
    // refused, not the next deploy.
    //
    // Keyed off the GOVERNED agent. A suspended agent with an authored card is
    // exactly the caller its card was written about, and skipping it meant the
    // governance artefact existed, had been authored, and was silently not
    // applied — while `WorkflowRun` still pinned its version into a write-once,
    // hash-chained column. `null` still means "no declared policy to apply" —
    // an agent with no card, or no governed agent at all — and an absent card
    // must never read as a card that forbids everything.
    const inForce = governedAgentId
        ? await loadPolicyCardInForce(ctx.tenantId, governedAgentId)
        : null;

    // The autonomy ceiling: min(key max, agent's registered level, tier cap).
    //
    // Both agent-side terms are keyed off the GOVERNED agent, and that closes a
    // premise `autonomy-ceiling.ts` states in its header: that a null `keyMax`
    // is safe "because the AGENT term is always present for an agent-bound
    // credential". Suspension used to make BOTH agent terms absent at once
    // while the credential stayed bound, so the min collapsed to
    // `min([UNCLAMPED])` = 6 — a ceiling no tier can reach (LOW caps at 4,
    // CRITICAL at 1). Suspending a CRITICAL agent promoted it from read-only to
    // propose-capable. Adding terms to a `min` can only narrow, so this cannot
    // widen anything.
    //
    // The tier term is still built by NAME rather than by passing
    // `verdict.riskTier` to a function that cannot tell the two nulls apart: "no
    // governed agent" contributes no term, "a governed agent nobody assessed"
    // DENIES.
    const governedTier = governedAgentId === null ? null : { riskTier: verdict.riskTier };
    const autonomyCeiling = resolveAutonomyCeiling({
        keyMax: keyCtx.apiKeyMaxAutonomy,
        agentAutonomy: governedAgentId === null ? null : verdict.autonomyLevel,
        riskTierCeiling: riskTierCeilingFor(governedTier),
    });

    // One `tools/list` per connection the agent has grants on, and nothing at
    // all when it has none — which is every invocation that predates this
    // feature and most that follow it.
    // The pin travels WITH the tools, resolved from the card already in scope
    // above rather than re-read later — see `resolveExternalReadTools`.
    const externalTools =
        options.externalCatalogues === 'NOT_READ'
            ? []
            : await resolveExternalReadTools(ctx, grantedTools, pinFromCard(inForce), { runId: options.runId });

    // The proposing tools this workspace paused because people here refused most of
    // what they proposed (`module-skill-brake.ts`). Left out of the catalogue below,
    // so every list drops them; the call asks again, for a run begun before the pause.
    const pausedTools = await pausedProposeTools(ctx);

    return {
        ctx,
        principal,
        agentId,
        governedAgentId,
        agentStanding: verdict.standing,
        grantedTools,
        // The catalogue SNAPSHOT — a copy, taken now, of what this build offers.
        //
        // `MCP_TOOL_NAMES` is the leaf mirror of the two registries, pinned
        // equal to them by `tests/guards/mcp-tools-use-shared-authz.test.ts`;
        // reading it here is what keeps this module from importing the whole
        // tool graph to learn fourteen strings. The COPY is the point: from here
        // on, resolution enumerates this array and never the live registry, so a
        // tool that becomes offered after this line runs is not loadable by this
        // invocation — no detection required. See `loadable-tools.ts`.
        // A module's tools are in the catalogue too (P11.3c); the registry
        // still resolves one only where the workspace holds the module.
        // This build's catalogue PLUS the external tools this agent holds
        // approved grants for. Both are snapshots taken here; see
        // `external-tools.ts` for why an external catalogue in particular must
        // not be re-read once a run is moving.
        // And, for a person who asks the assistant alone, the modules' tools
        // for a person (6.4e, `person-tools.ts`).
        offeredTools: [
            ...MCP_TOOL_NAMES.filter((name) => !pausedTools.includes(name)),
            ...(mayUsePersonTools({ ctx, askedInAssistant: options.askedInAssistant }) ? Object.values(MCP_MODULE_PERSON_TOOL_NAMES).flat() : []),
            ...externalTools.map((t) => t.name),
        ],
        ...(pausedTools.length > 0 ? { pausedTools } : {}),
        externalTools,
        personalReads: { runId: options.runId ?? null, seen: false },
        // Only a registered agent has a record of its own.
        ...(options.ownRecordTools && ctx.agentId ? { ownRecordTools: true as const } : {}),
        ...(options.askedInAssistant ? { askedInAssistant: true as const } : {}),
        audience: options.audience ?? null,
        autonomyCeiling,
        policyCard: inForce
            ? { inForce, actionsThisRun: options.actionsAlready ?? 0 }
            : null,
        // Carried so a refusal can say WHY the ceiling is where it is. A
        // denial reading `ceiling: -1` with no tier beside it sends an operator
        // to the agent's autonomy level, which is not the thing refusing.
        riskTier: governedAgentId === null ? null : verdict.riskTier,
        credential: {
            apiKeyId: keyCtx.apiKeyId ?? null,
            tokenExpiresAt: options.tokenExpiresAt ?? null,
        },
        now: options.now ?? systemClock,
    };
}

/**
 * The workflow engine's entry point into the tool funnel.
 *
 * Uses `evaluateAgentRegistration` rather than `assertRegisteredAgent`, and the
 * justification has been CORRECTED: this comment used to say "the engine's own
 * route has already decided whether the caller may start a run". It had not.
 * `agent-runs/route.ts` calls `getTenantCtx` and then `startWorkflowRun`, and
 * neither asserted the register — an adversarial review of the integration
 * plan's point 1 found the gate this sentence vouched for did not exist.
 *
 * It does now, for the engine that needs it: `startWorkflowRun` refuses a FLUE
 * run whose caller is not `vouched`, unconditionally and above the row
 * creation. A STATIC run still reaches here unvouched, and that is deliberate
 * — it walks a hand-written step array and carries the key's own scopes, which
 * is the same posture any direct MCP call has.
 *
 * So the reason to evaluate rather than assert is the narrower one that was
 * always true underneath: what this needs from the register is the RESOLVED
 * AGENT ID, so the deny-by-default tool allowlist applies to an agent-driven
 * run exactly as it does to a direct tool call — otherwise orchestration would
 * be a way around it, which is the one thing the engine promises it is not.
 * Refusing here as well would add a second, differently-timed denial to a path
 * that now has one at its door.
 */
export async function resolveMcpInvocation(
    ctx: RequestContext,
    options: { now?: Clock; actionsAlready?: number; externalCatalogues?: 'LIVE' | 'NOT_READ'; runId?: string; askedInAssistant?: true } = {},
): Promise<McpInvocation> {
    const verdict = await evaluateAgentRegistration(ctx);
    return buildMcpInvocation(
        ctx,
        verdict,
        { method: 'POST', path: '/api/mcp (workflow engine)' },
        {
            // No audience: a run cannot be STARTED with an exchanged token
            // (`getTenantCtx` does not accept one), so there is never an
            // audience to carry here. Stated rather than left implicit, because
            // if that ever changes this is the line that has to change with it.
            audience: null,
            now: options.now,
            // How many steps of this run have already executed. See
            // `BuildInvocationOptions.actionsAlready`: without it the per-run
            // action budget would reset at every human checkpoint, and a run
            // with three checkpoints would get four budgets.
            actionsAlready: options.actionsAlready,
            // See `BuildInvocationOptions.externalCatalogues`: only a
            // description of a run (the agent canvas) passes `'NOT_READ'`.
            externalCatalogues: options.externalCatalogues,
            // The run, so a Work IQ connection can act as its member (5b3).
            runId: options.runId,
            // Only the assistant passes it (6.4c of the PM module).
            askedInAssistant: options.askedInAssistant,
        },
    );
}

/**
 * The same invocation with the agent's standing read again, for a caller that
 * outlives the request it was built for: a `subscriptions/listen` stream polls
 * for minutes on one invocation, and a suspension in that time stops it at the
 * next poll as a kill or a revocation does. An enforcing workspace refuses an
 * agent that is no longer ACTIVE here, as it does at the door.
 */
export async function withCurrentAgentStanding(inv: McpInvocation): Promise<McpInvocation> {
    const verdict = await assertRegisteredAgent(inv.ctx, { method: 'POST', path: '/api/mcp' });
    return {
        ...inv,
        agentId: verdict.agentId,
        governedAgentId: governedAgentIdOf(verdict),
        agentStanding: verdict.standing,
    };
}

// ─── RFC 8693 token exchange ─────────────────────────────────────────

export interface McpTokenExchangeResult extends MintedToken {
    /** The agent the minted token speaks for, for the response body. */
    agentId: string | null;
}

/**
 * Exchange a long-lived `TenantApiKey` for a short-lived, audience-scoped token.
 *
 * ## What it refuses, and why each refusal is here rather than at first use
 *
 *   • A SUBJECT TOKEN THAT IS ITSELF AN EXCHANGED TOKEN. No chaining: a token
 *     minted for `list_risks` cannot be re-exchanged for `list_controls`, which
 *     would make the audience a suggestion. Refusing at exchange also means
 *     there is no code path where this function holds two tokens at once.
 *   • AN AUDIENCE NAMING SOMETHING THAT IS NOT A TOOL. Validated against the
 *     live catalogue, so a typo is a 400 at mint rather than a token that
 *     silently works for nothing.
 *   • AN AUDIENCE THE AGENT IS NOT GRANTED. Deny-by-default exposure composes
 *     with the audience rather than sitting beside it: exchange can only ever
 *     narrow what the agent may already reach, never widen it. This refusal
 *     writes the same hash-chained `AUTHZ_DENIED` row an ungranted tool CALL
 *     writes, because it is the same finding one step earlier.
 *
 * ## What it never does
 *
 * It never forwards the subject token. `mintExchangedToken` takes ids, not
 * tokens, so the long-lived credential cannot be embedded in, echoed by, or
 * carried alongside the short-lived one — that is a property of the signature,
 * not a promise in a comment.
 */
export async function exchangeMcpToken(
    subjectToken: string,
    request: { audience: readonly string[]; expiresIn?: number },
    surface: { method: string; path: string },
    options: { clientIp?: string | null; now?: Clock } = {},
): Promise<McpTokenExchangeResult> {
    const now = options.now ?? systemClock;

    if (isExchangedToken(subjectToken)) {
        throw badRequest(
            'An exchanged MCP token cannot be exchanged again. Present the ' +
                'original API key: re-exchange would let a narrow audience be ' +
                'traded for a wider one.',
        );
    }

    const result = await verifyApiKey(subjectToken, options.clientIp ?? null);
    if (!result.valid) {
        throw unauthorized(`API key authentication failed: ${result.reason}`);
    }

    // The same endpoint gate `authenticateMcpRequest` applies: a key with no MCP
    // capability has nothing to exchange FOR.
    const scopes = result.ctx.apiKeyScopes ?? [];
    if (!admitsMcpEndpoint(scopes)) {
        throw forbidden('API key does not have an MCP capability scope (mcp:read / mcp:propose).');
    }
    await assertEditionAdmitsMcp(result.apiKey.tenant.organizationId);

    // The registration gate, unchanged — and it audits its own refusal.
    const verdict = await assertRegisteredAgent(result.ctx, surface);

    // The principal must still resolve. Reusing `buildMcpInvocation` rather than
    // re-deriving means the token is minted against exactly the authority a tool
    // call would have run on, including the deny-by-default grant list.
    const invocation = await buildMcpInvocation(result.ctx, verdict, surface, { now, ownRecordTools: true });

    const audience = [...new Set(request.audience)];
    for (const entry of audience) {
        if (entry === MCP_RESOURCES_AUDIENCE) continue;
        // An external tool is named `mcp__<connectionId>__<tool>` (#5234). It
        // is never in this build's catalogue, and it is reachable only through
        // a grant, so it needs one here even where no grant list applies.
        const external = parseExternalToolName(entry) !== null;
        if (!external && !isKnownMcpTool(entry)) {
            throw badRequest(
                `"${entry}" is not an MCP tool. An audience names tool names, ` +
                    `external tool names (mcp__<connection>__<tool>), or ` +
                    `"${MCP_RESOURCES_AUDIENCE}" for the resources surface.`,
            );
        }
        const notGranted =
            invocation.grantedTools === null
                ? external
                : !invocation.grantedTools.has(entry);
        if (notGranted) {
            await denyToolCall(invocation.ctx, 'tool_not_granted', {
                tool: entry,
                agentId: invocation.agentId,
                message:
                    `This agent is not granted the "${entry}" tool, so no token can be ` +
                    'issued for it. An administrator must grant it in the agent register first.',
                extra: { stage: 'token_exchange' },
            });
        }
    }

    // `verifyApiKey` always sets this on a valid result; asserting it rather
    // than `!`-ing it means a future refactor that stops setting it fails here
    // instead of minting a token whose `kid` names nothing — a token that would
    // then fail the per-call liveness re-read as `missing` and be very hard to
    // trace back to its issuer.
    const apiKeyId = result.ctx.apiKeyId;
    if (!apiKeyId) {
        throw unauthorized('This credential cannot be exchanged for an MCP token.');
    }

    const minted = mintExchangedToken({
        tenantId: invocation.ctx.tenantId,
        apiKeyId,
        agentId: invocation.agentId,
        audience,
        ttlSeconds: request.expiresIn,
        now,
    });

    // Issuance is an authority event and is audited as one — the row names the
    // audience, so an incident review can answer "what was this token for"
    // without the token.
    await appendAuditEntry({
        tenantId: invocation.ctx.tenantId,
        userId: invocation.ctx.userId,
        actorType: 'API_KEY',
        entity: 'TenantApiKey',
        entityId: apiKeyId,
        action: 'MCP_TOKEN_EXCHANGED',
        details: `Issued an audience-scoped MCP token for [${audience.join(', ')}]`,
        detailsJson: {
            category: 'access',
            event: 'mcp_token_exchanged',
            audience,
            agentId: invocation.agentId,
            apiKeyId,
            expiresAt: minted.expiresAt.toISOString(),
        },
        requestId: invocation.ctx.requestId,
        metadataJson: { apiKeyId, audience },
    }).catch((err) => {
        logger.warn('audit: failed to record MCP token exchange', {
            requestId: invocation.ctx.requestId,
            tenantId: invocation.ctx.tenantId,
            error: err instanceof Error ? err.message : String(err),
        });
    });

    return { ...minted, agentId: invocation.agentId };
}
