import { RequestContext } from '../types';
import { env } from '@/env';
import { runInTenantContext } from '@/lib/db-context';
import { logEvent } from '../events/audit';
import {
    LEGACY_MATCH_PROCESSOR,
    TYPESAFE_SUBPROCESSOR_ACTIVE,
} from '@/lib/legacy-access/adjudication-mode';
import { badRequest, forbidden } from '@/lib/errors/types';
import { isPersonContext } from '@/app-layer/request-context-kind';
import { checkWebhookUrl } from '@/app-layer/automation/webhook-safety';
import {
    isPermittedRotationDays,
    MAX_KEY_ROTATION_DAYS,
    MIN_KEY_ROTATION_DAYS,
    resolveRotationAge,
} from '@/lib/agentic/credential-hygiene';
import {
    acknowledgementFrom,
    EXTERNAL_AI_ACK_SELECT,
    isAcknowledged,
} from '@/lib/agentic/external-residency-gate';
import { keysRefusedWhenEnforcing } from '@/lib/agentic/agent-registration-gate';
import {
    TURN_CAP_MAX,
    TURN_CAP_MIN,
    isPermittedTurnCap,
    resolveTurnCaps,
    type TurnCapInputs,
    type TurnCapKey,
    type TurnCaps,
} from '@/lib/agentic/turn-caps';
import { readTurnCapInputs } from '@/lib/agentic/turn-caps-policy';
import { MAX_INCIDENT_AUTHORITY_LENGTH } from '@/lib/incidents/authority';
import { sanitizePlainText } from '@/lib/security/sanitize';
import type { AiGuardMode, AiResidency, LegacyMatchAiMode } from '@prisma/client';

/**
 * Tenant security settings — the WRITE path.
 *
 * ── Why this file exists ────────────────────────────────────────────
 *
 * `TenantSecuritySettings` had exactly ONE writer in the whole repo
 * (`mfa.ts:97`), and it writes only `mfaPolicy` + `sessionMaxAgeMinutes`.
 * Every OTHER field on the model had a live consumer and no way to set it:
 *
 *   maxConcurrentSessions       ← src/lib/security/session-tracker.ts (Epic C.3)
 *   auditStreamUrl / …Secret…   ← src/app-layer/events/audit-stream.ts (Epic C.4)
 *   aiGuardMode                 ← src/app-layer/ai/guard/index.ts
 *   aiResidency / aiLocal*      ← src/app-layer/usecases/risk-suggestions.ts
 *   mfaFailClosed               ← src/auth.ts (fail-closed MFA enforcement)
 *
 * These are shipped, tested features that could not be switched on through
 * the product. Audit-event streaming is the clearest case: the buffer, HMAC
 * signing, retry with idempotency key and OTel metrics all exist and all
 * short-circuit on `if (!settings?.auditStreamUrl …)`.
 *
 * `mfaPolicy` and `sessionMaxAgeMinutes` are deliberately NOT writable here —
 * they already have an owner in `updateTenantMfaPolicy`, and two writers for
 * one field is how settings pages start clobbering each other.
 *
 * ── Patch semantics are load-bearing ────────────────────────────────
 *
 * Only keys PRESENT in the patch are written; `null` explicitly clears. This
 * is not ergonomics, it is correctness: `updateTenantMfaPolicy` upserts the
 * SAME ROW and its update block writes `sessionMaxAgeMinutes: input.… ?? null`
 * unconditionally. A second writer that sent a full row would silently reset
 * whatever the other one owns. Sending only what changed keeps the two
 * writers non-interfering.
 */

/** Reads are admin-only — the row carries an HMAC secret and session policy. */
function assertCanManageSecuritySettings(ctx: RequestContext) {
    if (!ctx.appPermissions.admin.manage) {
        throw forbidden('Only ADMIN or OWNER can manage tenant security settings');
    }
}

/**
 * Turning agent-registration enforcement ON OR OFF needs the AGENT key as well
 * as the settings key (#2444).
 *
 * `admin.manage` governs this row because it holds an HMAC secret and session
 * policy. But `requireRegisteredAgent` is not a settings field in the ordinary
 * sense — it is the switch that decides whether the register, the tool
 * allowlist, both autonomy terms, the policy card, the circuit breaker and the
 * agent arm of the kill switch mean anything at all. Every one of those is
 * gated on `admin.agent_registry`, and it would be incoherent for the switch
 * that makes them load-bearing to be reachable by someone who cannot read the
 * register it enforces.
 *
 * BOTH, not either: this narrows who may flip it, and never widens it. A holder
 * of the agent key alone still cannot write this row.
 */
function assertCanGovernAgentEnforcement(ctx: RequestContext) {
    assertCanManageSecuritySettings(ctx);
    if (!ctx.appPermissions.admin.agent_registry) {
        throw forbidden(
            'Enforcing agent registration also requires the agent register permission — '
                + 'the setting decides whether the register is load-bearing, so it is not '
                + 'separable from being able to read it.',
        );
    }
}

/** A credential that enforcement would stop working, named so a human can act. */
export interface BreakingCredential {
    id: string;
    name: string;
    keyPrefix: string;
    lastUsedAt: Date | null;
}

export interface AgentEnforcementPreflight {
    /** What the tenant does TODAY. */
    enforcing: boolean;
    /**
     * The credentials the tool boundary refuses while enforcement is on — the
     * live keys that can reach it and are not bound to an ACTIVE agent.
     */
    breaking: BreakingCredential[];
}

/**
 * What would break if this tenant started enforcing agent registration.
 *
 * ── WHY A PRE-FLIGHT AND NOT A WARNING ──────────────────────────────
 *
 * The two preconditions interact badly and neither is visible from any screen.
 * `requireRegisteredAgent` was set to false for every pre-existing tenant by the
 * introducing migration — deliberately, because the second precondition was not
 * met: the create-key form sent no `agentId`, so every UI-minted credential
 * stands at `no_binding`. Switching enforcement on without fixing that stops
 * every agent using a UI-minted key, at once, at the tool boundary.
 *
 * A generic "this may affect existing integrations" warning is not enough to act
 * on. THE LIST is: an operator can read it, bind those keys, and come back.
 *
 * ── WHAT COUNTS AS "WOULD BREAK" ────────────────────────────────────
 *
 * A LIVE key the agent tool boundary refuses under enforcement, decided by the
 * gate's own code (`keysRefusedWhenEnforcing`), never by a second predicate
 * here (#4117). That is a key the `/api/mcp` capability gate admits — one
 * carrying `mcp:read`, `mcp:propose`, `mcp:*` or `*` — and that is not bound to
 * an ACTIVE registered agent: unbound, or bound to a DRAFT, SUSPENDED or RETIRED
 * agent, or to one the register no longer holds. This list used to be "every
 * live key with no binding", which named integration keys enforcement never
 * touches and left out keys bound to a stopped agent, which it refuses.
 *
 * Revoked and expired keys are excluded deliberately — they do not work now,
 * so calling them casualties of a change that has not happened would pad the
 * list with rows an operator cannot act on, and a list you cannot act on is a
 * list people learn to skip.
 */
export async function previewAgentEnforcement(
    ctx: RequestContext,
): Promise<AgentEnforcementPreflight> {
    assertCanGovernAgentEnforcement(ctx);

    return runInTenantContext(ctx, async (db) => {
        const row = await db.tenantSecuritySettings.findUnique({
            where: { tenantId: ctx.tenantId },
            select: { requireRegisteredAgent: true },
        });

        // Every LIVE key, bound or not: whether one is refused is the gate's
        // decision, made below by the gate's own code.
        const live = await db.tenantApiKey.findMany({
            where: {
                tenantId: ctx.tenantId,
                revokedAt: null,
                OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
            },
            select: {
                id: true,
                name: true,
                keyPrefix: true,
                lastUsedAt: true,
                agentId: true,
                scopes: true,
            },
            orderBy: [{ lastUsedAt: 'desc' }, { name: 'asc' }],
        });
        const refused = await keysRefusedWhenEnforcing(db, ctx.tenantId, live);
        const breaking = refused.map(({ id, name, keyPrefix, lastUsedAt }) => ({
            id,
            name,
            keyPrefix,
            lastUsedAt,
        }));

        return {
            // An ABSENT row reads as ENFORCING — the column defaults true, and a
            // tenant created after the gate shipped has no row at all. Defaulting
            // this to `false` would tell such a tenant it is unprotected when it
            // is the one tenant that is.
            enforcing: row?.requireRegisteredAgent ?? true,
            breaking,
        };
    });
}

export interface TenantSecurityConfig {
    maxConcurrentSessions: number | null;
    auditStreamUrl: string | null;
    /**
     * The secret itself is NEVER returned. Callers only need to know whether
     * one is configured — the audit streamer refuses to deliver without it,
     * so its presence is the meaningful signal.
     */
    hasAuditStreamSecret: boolean;
    aiGuardMode: AiGuardMode;
    aiResidency: AiResidency;
    legacyMatchAiMode: LegacyMatchAiMode;
    aiLocalBaseUrl: string | null;
    aiLocalModel: string | null;
    /**
     * Whether THIS DEPLOYMENT has a local model gateway (`AI_LOCAL_BASE_URL`).
     *
     * A fact about the deployment, not the tenant, and only its presence: the
     * address itself is never returned. It is what lets the residency control
     * say what `LOCAL_ONLY` will mean here — local models, or AI features that
     * stop rather than send anything out.
     */
    deploymentHasLocalGateway: boolean;
    mfaFailClosed: boolean;
    /**
     * Epic Agentic — refuse `/api/mcp` traffic from a credential not bound to
     * an ACTIVE registered agent.
     *
     * Reported as TRUE when the row is absent, matching what the gate itself
     * does. A settings page that showed "off" for a tenant the gate is
     * enforcing would be worse than no page.
     */
    requireRegisteredAgent: boolean;
    /**
     * Whether the framework Coverage tab shows the evidence-gap panel to
     * admins (owner decision, 2026-12-18). Off unless an admin turned it on;
     * an absent row reads off, exactly as `getFrameworkEvidenceGaps` reads it.
     */
    evidenceGapPanelEnabled: boolean;
    /** Whether that tab compares two dates of the coverage history. Off unless an admin turned it on. */
    coverageHistoryEnabled: boolean;
    /**
     * Who is accountable for recertifications raised without a human asking,
     * or null when this tenant has named nobody and none are raised.
     *
     * REPORTED, not merely stored, for the reason the field above is: a switch
     * that cannot say why it did nothing is the same outage wearing a
     * different label.
     */
    recertificationOwnerUserId: string | null;
    /**
     * The API-key rotation age the credential-hygiene pass applies, in days,
     * or null when this tenant has set none and the pass applies the product
     * default (`DEFAULT_KEY_ROTATION_DAYS`) — and says so on its row (#3708).
     */
    apiKeyRotationDays: number | null;
    /**
     * The NIS2 Article 23 authority this workspace notifies of a significant
     * incident ("CCB (Belgium)", "BSI (Germany)"), or null when none is named.
     * Every incident shows it as the authority to notify.
     */
    incidentAuthority: string | null;
    /**
     * The workspace's stored narrowing of delegations per turn (#4594), or
     * null when it follows the organization's ceiling.
     */
    agentMaxSubagentsPerTurn: number | null;
    /** The same, for tool calls per turn. */
    agentMaxToolCallsPerTurn: number | null;
    /**
     * The value of each cap that APPLIES, the ceiling it was taken under and
     * its basis, so the page can say "narrowed by your organization" when the
     * ceiling binds rather than show a stored number that changes nothing.
     */
    turnCaps: TurnCaps;
}

export interface TenantSecurityConfigPatch {
    maxConcurrentSessions?: number | null;
    auditStreamUrl?: string | null;
    auditStreamSecret?: string | null;
    aiGuardMode?: AiGuardMode;
    aiResidency?: AiResidency;
    legacyMatchAiMode?: LegacyMatchAiMode;
    aiLocalBaseUrl?: string | null;
    aiLocalModel?: string | null;
    mfaFailClosed?: boolean;
    requireRegisteredAgent?: boolean;
    /** Show the evidence-gap panel on the framework Coverage tab to admins. */
    evidenceGapPanelEnabled?: boolean;
    /** Compare two dates of the coverage history on that tab. */
    coverageHistoryEnabled?: boolean;
    /**
     * The user accountable for recertifications raised without a human asking.
     *
     * `null` clears it, which turns automated recertification OFF for this
     * tenant — reported on the sync's execution row rather than skipped
     * quietly.
     */
    recertificationOwnerUserId?: string | null;
    /**
     * The API-key rotation age for credential hygiene, 7..730 days. `null`
     * clears it, which returns the tenant to the product default.
     */
    apiKeyRotationDays?: number | null;
    /**
     * The incident notification authority, free text. Trimmed, stripped of
     * markup and refused above `MAX_INCIDENT_AUTHORITY_LENGTH`; `null`, or a
     * value that is empty once trimmed, clears it.
     */
    incidentAuthority?: string | null;
    /**
     * The workspace's narrowing of delegations per turn, 0..10 and no higher
     * than the organization's ceiling. `null` follows the organization.
     */
    agentMaxSubagentsPerTurn?: number | null;
    /** The same, for tool calls per turn, 1..10. */
    agentMaxToolCallsPerTurn?: number | null;
}

/** The settings column for each per-turn cap (#4594). */
const TURN_CAP_COLUMN: Readonly<Record<TurnCapKey, 'agentMaxSubagentsPerTurn' | 'agentMaxToolCallsPerTurn'>> = {
    delegationsPerTurn: 'agentMaxSubagentsPerTurn',
    toolCallsPerTurn: 'agentMaxToolCallsPerTurn',
};

/**
 * The organization's two ceilings for this workspace, through the turn caps'
 * own reader: the global client, because `Organization` is under org RLS that
 * a workspace admin's context does not satisfy. THROWS on a failed read, so a
 * write is refused rather than checked against a guess.
 */
async function organizationTurnCeilings(tenantId: string): Promise<TurnCapInputs['organization']> {
    return (await readTurnCapInputs(tenantId)).organization;
}

/** The caps that apply, from the workspace's stored values and its organization's ceilings. */
function turnCapsFor(
    organization: TurnCapInputs['organization'],
    row: { agentMaxSubagentsPerTurn: number | null; agentMaxToolCallsPerTurn: number | null } | null,
): TurnCaps {
    return resolveTurnCaps({
        organization,
        workspace: row
            ? { delegationsPerTurn: row.agentMaxSubagentsPerTurn, toolCallsPerTurn: row.agentMaxToolCallsPerTurn }
            : null,
    });
}

const MAX_CONCURRENT_SESSIONS_CEILING = 100;

/**
 * The stored form of an incident authority: markup stripped
 * (`sanitizePlainText`, C.5 — the value is rendered on every incident and may
 * reach a PDF), whitespace collapsed to single spaces and trimmed, and null
 * when nothing is left. Refused above `MAX_INCIDENT_AUTHORITY_LENGTH` once
 * normalised, which the route's schema cannot see.
 */
function normaliseIncidentAuthority(raw: string | null): string | null {
    if (raw === null) return null;
    const value = sanitizePlainText(raw).replace(/\s+/g, ' ').trim();
    if (value.length === 0) return null;
    if (value.length > MAX_INCIDENT_AUTHORITY_LENGTH) {
        throw badRequest(
            `incidentAuthority must be at most ${MAX_INCIDENT_AUTHORITY_LENGTH} characters, or null to clear it.`,
        );
    }
    return value;
}
const MIN_AUDIT_STREAM_SECRET_LENGTH = 16;

export async function getTenantSecurityConfig(
    ctx: RequestContext,
): Promise<TenantSecurityConfig> {
    assertCanManageSecuritySettings(ctx);
    const ceilings = await organizationTurnCeilings(ctx.tenantId);

    return runInTenantContext(ctx, async (db) => {
        const row = await db.tenantSecuritySettings.findUnique({
            where: { tenantId: ctx.tenantId },
            select: {
                maxConcurrentSessions: true,
                auditStreamUrl: true,
                auditStreamSecretEncrypted: true,
                aiGuardMode: true,
                aiResidency: true,
                legacyMatchAiMode: true,
                aiLocalBaseUrl: true,
                aiLocalModel: true,
                recertificationOwnerUserId: true,
                mfaFailClosed: true,
                requireRegisteredAgent: true,
                evidenceGapPanelEnabled: true,
                coverageHistoryEnabled: true,
                apiKeyRotationDays: true,
                incidentAuthority: true,
                agentMaxSubagentsPerTurn: true,
                agentMaxToolCallsPerTurn: true,
            },
        });

        return {
            maxConcurrentSessions: row?.maxConcurrentSessions ?? null,
            auditStreamUrl: row?.auditStreamUrl ?? null,
            hasAuditStreamSecret: Boolean(row?.auditStreamSecretEncrypted),
            aiGuardMode: row?.aiGuardMode ?? ('BALANCED' as AiGuardMode),
            aiResidency: row?.aiResidency ?? ('EXTERNAL' as AiResidency),
            legacyMatchAiMode: row?.legacyMatchAiMode ?? ('OFF' as LegacyMatchAiMode),
            aiLocalBaseUrl: row?.aiLocalBaseUrl ?? null,
            aiLocalModel: row?.aiLocalModel ?? null,
            deploymentHasLocalGateway: Boolean(env.AI_LOCAL_BASE_URL),
            mfaFailClosed: row?.mfaFailClosed ?? false,
            // Absent row reads as ENFORCING — the same rule the gate applies,
            // stated in one more place because a settings page disagreeing with
            // the gate is how an operator turns off something already off and
            // believes the opposite.
            requireRegisteredAgent: row?.requireRegisteredAgent ?? true,
            evidenceGapPanelEnabled: row?.evidenceGapPanelEnabled ?? false,
            coverageHistoryEnabled: row?.coverageHistoryEnabled ?? false,
            // Null is the DEFAULT and it is meaningful: nobody nominated, so
            // nothing is raised automatically.
            recertificationOwnerUserId: row?.recertificationOwnerUserId ?? null,
            // Null is "no setting": the pass applies the product default.
            apiKeyRotationDays: row?.apiKeyRotationDays ?? null,
            // Null is "no authority named": the incident page says so.
            incidentAuthority: row?.incidentAuthority ?? null,
            // Null follows the organization's ceiling (#4594).
            agentMaxSubagentsPerTurn: row?.agentMaxSubagentsPerTurn ?? null,
            agentMaxToolCallsPerTurn: row?.agentMaxToolCallsPerTurn ?? null,
            turnCaps: turnCapsFor(ceilings, row),
        };
    });
}

/**
 * Validate a tenant-supplied audit-stream endpoint at WRITE time.
 *
 * Delivery already runs through `safeFetch` (`audit-stream.ts:178`), which is
 * the authoritative guard — it re-resolves DNS and pins the connection. This
 * check is deliberately additive, for two reasons:
 *
 *   1. An operator typing an internal URL should get an error in the settings
 *      form, not a silent stream of failed deliveries hours later.
 *   2. It keeps unsafe values out of the database entirely, so the stored row
 *      is not itself a description of the internal network.
 *
 * The STRUCTURAL check (`checkWebhookUrl`) is used rather than
 * `assertPublicAddress` because the latter performs DNS resolution, and a
 * settings write should not fail because the operator's endpoint happens to
 * be briefly unresolvable. Delivery re-checks DNS every time regardless.
 */
function assertUsableAuditStreamUrl(rawUrl: string) {
    const verdict = checkWebhookUrl(rawUrl);
    if (!verdict.ok) {
        throw badRequest(
            `Audit stream URL rejected: ${verdict.reason ?? 'not a permitted destination'}`,
        );
    }
}

export async function updateTenantSecurityConfig(
    ctx: RequestContext,
    patch: TenantSecurityConfigPatch,
): Promise<TenantSecurityConfig> {
    assertCanManageSecuritySettings(ctx);
    // The agent-enforcement switch carries its own, stronger gate — and it is
    // checked HERE rather than only on the dedicated route, because a gate that
    // lives on one caller is a gate the next caller does not have.
    if (patch.requireRegisteredAgent !== undefined) {
        assertCanGovernAgentEnforcement(ctx);
    }

    const data: Record<string, unknown> = {};
    const changed: string[] = [];

    if (patch.maxConcurrentSessions !== undefined) {
        const v = patch.maxConcurrentSessions;
        if (v !== null) {
            // The lower bound of 1 is load-bearing, not decoration. The reader
            // in `session-tracker.ts` gates on `maxConcurrent > 0`, so a stored
            // 0 or -1 falls into the SAME branch as null and reads as
            // UNLIMITED. An admin typing 0 to mean "block additional sessions"
            // would get the exact opposite of what they asked for, silently.
            // Rejecting it here is the only place that can say so.
            if (!Number.isInteger(v) || v < 1 || v > MAX_CONCURRENT_SESSIONS_CEILING) {
                throw badRequest(
                    `maxConcurrentSessions must be an integer between 1 and ${MAX_CONCURRENT_SESSIONS_CEILING}, or null for unlimited. ` +
                    '0 is not accepted: the session tracker reads any value below 1 as unlimited.',
                );
            }
        }
        data.maxConcurrentSessions = v;
        changed.push('maxConcurrentSessions');
    }

    if (patch.recertificationOwnerUserId !== undefined) {
        const v = patch.recertificationOwnerUserId;
        if (v !== null) {
            // REFUSED UNLESS THE NAMED USER IS ACTUALLY A MEMBER, because the
            // alternative is a setting that is settable and inert: an id that
            // resolves to nobody stores cleanly, reads back cleanly, and then
            // raises nothing forever while the tenant believes automated
            // recertification is on. `resolveMemberContext` would refuse it at
            // RUN time, which is both too late and too quiet to be the only
            // check.
            //
            // ACTIVE specifically, matching what that resolver accepts — an
            // INVITED or DEACTIVATED member passes a bare existence test and
            // then fails in exactly the same silent way.
            const member = await runInTenantContext(ctx, (db) =>
                db.tenantMembership.findUnique({
                    where: { tenantId_userId: { tenantId: ctx.tenantId, userId: v } },
                    select: { status: true },
                }),
            );
            if (!member || member.status !== 'ACTIVE') {
                throw badRequest(
                    'recertificationOwnerUserId must name an ACTIVE member of this tenant. ' +
                    'The named user would be accountable for reviews this product raises on ' +
                    'their behalf, so a principal it cannot resolve is refused here rather ' +
                    'than at the moment a review is due.',
                );
            }
        }
        data.recertificationOwnerUserId = v;
        changed.push('recertificationOwnerUserId');
    }

    if (patch.apiKeyRotationDays !== undefined) {
        const v = patch.apiKeyRotationDays;
        // Checked here as well as in the route's schema, because a usecase is
        // reachable from callers that are not that route. The DB CHECK is the
        // last word; this is the one that says why in a sentence.
        if (v !== null && !isPermittedRotationDays(v)) {
            throw badRequest(
                `apiKeyRotationDays must be a whole number of days from ${MIN_KEY_ROTATION_DAYS} to ` +
                `${MAX_KEY_ROTATION_DAYS}, or null to use the product default.`,
            );
        }
        data.apiKeyRotationDays = v;
        changed.push('apiKeyRotationDays');
    }

    if (patch.incidentAuthority !== undefined) {
        data.incidentAuthority = normaliseIncidentAuthority(patch.incidentAuthority);
        changed.push('incidentAuthority');
    }

    // THE PER-TURN CAPS (#4594): a workspace may only NARROW its organization's
    // ceiling. A value above the CURRENT ceiling is refused, because it would
    // store a choice that changes nothing; null follows the organization. The
    // range is checked here as well as in the route's schema, for callers that
    // are not that route; the CHECKs are the last word.
    const turnCapKeys = (Object.keys(TURN_CAP_COLUMN) as TurnCapKey[]).filter(
        (key) => patch[TURN_CAP_COLUMN[key]] !== undefined,
    );
    const ceilings = await organizationTurnCeilings(ctx.tenantId);
    if (turnCapKeys.length > 0) {
        const applying = turnCapsFor(ceilings, null);
        for (const key of turnCapKeys) {
            const column = TURN_CAP_COLUMN[key];
            const v = patch[column];
            if (v !== null && v !== undefined) {
                if (!isPermittedTurnCap(key, v)) {
                    throw badRequest(
                        `${column} must be a whole number from ${TURN_CAP_MIN[key]} to ${TURN_CAP_MAX}, ` +
                        'or null to follow the organization.',
                    );
                }
                const ceiling = applying[key].ceiling;
                if (v > ceiling) {
                    throw badRequest(
                        `${column} cannot be above your organization's limit of ${ceiling}: a workspace may only ` +
                        'narrow it. Choose a value up to the limit, or follow the organization.',
                        { reason: 'TURN_CAP_ABOVE_ORGANIZATION_CEILING', field: column, ceiling },
                    );
                }
            }
            data[column] = v;
            changed.push(column);
        }
    }

    if (patch.auditStreamUrl !== undefined) {
        if (patch.auditStreamUrl !== null) assertUsableAuditStreamUrl(patch.auditStreamUrl);
        data.auditStreamUrl = patch.auditStreamUrl;
        changed.push('auditStreamUrl');
    }

    if (patch.auditStreamSecret !== undefined) {
        const s = patch.auditStreamSecret;
        if (s !== null && s.length < MIN_AUDIT_STREAM_SECRET_LENGTH) {
            throw badRequest(
                `auditStreamSecret must be at least ${MIN_AUDIT_STREAM_SECRET_LENGTH} characters`,
            );
        }
        // Written as PLAINTEXT. `auditStreamSecretEncrypted` is listed in the
        // Epic B manifest (encrypted-fields.ts:125), so the Prisma middleware
        // encrypts on write and decrypts on read. Encrypting here would
        // double-encrypt and the streamer's HMAC would silently sign with the
        // wrong key — the failure mode would be a SIEM rejecting every batch.
        data.auditStreamSecretEncrypted = s;
        changed.push('auditStreamSecret');
    }

    for (const key of ['aiGuardMode', 'aiResidency', 'legacyMatchAiMode', 'mfaFailClosed', 'requireRegisteredAgent', 'evidenceGapPanelEnabled', 'coverageHistoryEnabled'] as const) {
        if (patch[key] !== undefined) {
            data[key] = patch[key];
            changed.push(key);
        }
    }

    for (const key of ['aiLocalBaseUrl', 'aiLocalModel'] as const) {
        if (patch[key] !== undefined) {
            data[key] = patch[key];
            changed.push(key);
        }
    }

    if (changed.length === 0) {
        throw badRequest('No settings supplied');
    }

    // Cross-field checks belong here rather than in the Zod schema because the
    // patch may set only ONE side and the other has to come from the stored row.
    return runInTenantContext(ctx, async (db) => {
        const before = await db.tenantSecuritySettings.findUnique({
            where: { tenantId: ctx.tenantId },
            select: {
                aiResidency: true,
                legacyMatchAiMode: true,
                auditStreamUrl: true,
                auditStreamSecretEncrypted: true,
                apiKeyRotationDays: true,
                incidentAuthority: true,
                agentMaxSubagentsPerTurn: true,
                agentMaxToolCallsPerTurn: true,
                evidenceGapPanelEnabled: true,
                coverageHistoryEnabled: true,
            },
        });

        // Audit streaming needs BOTH halves. `audit-stream.ts:137` bails unless
        // `auditStreamUrl` AND `auditStreamSecretEncrypted` are set, and the
        // buffered batch is then dropped — so configuring a URL with no secret
        // produces a settings page that says streaming is on while events are
        // silently discarded. Refusing the half-configuration is the only
        // moment we can tell the operator.
        const nextUrl =
            patch.auditStreamUrl !== undefined ? patch.auditStreamUrl : (before?.auditStreamUrl ?? null);
        const nextSecret =
            patch.auditStreamSecret !== undefined
                ? patch.auditStreamSecret
                : (before?.auditStreamSecretEncrypted ?? null);
        if (nextUrl && !nextSecret) {
            throw badRequest(
                'auditStreamUrl requires auditStreamSecret — the streamer refuses to deliver unsigned batches, so a URL without a secret would silently discard every event',
            );
        }

        // LOCAL_ONLY NEEDS NO GATEWAY OF THE TENANT'S OWN.
        //
        // This used to refuse LOCAL_ONLY unless `aiLocalBaseUrl` was set, on the
        // grounds that a LOCAL_ONLY tenant with no gateway "would send every AI
        // call to a provider the tenant just declared off-limits". No consumer
        // does that any more: every factory short-circuits LOCAL_ONLY before an
        // external branch, and with no gateway each one stops with a named
        // reason (Flue `LOCAL_GATEWAY_NOT_CONFIGURED`, the Tool Runner
        // `tool_runner_local_only_unserved`, the assistant offers no model, risk
        // suggestions fall back to the deterministic templates). That is what
        // the setting asks for, so refusing it only kept a workspace from
        // choosing the stricter posture. It also made the setting unreachable
        // from a page that offers no URL field — and a tenant-typed gateway
        // address is not one to invite (#4545).
        const nextResidency = (patch.aiResidency ?? before?.aiResidency ?? 'EXTERNAL') as AiResidency;

        // ── Step 6c: the adjudication mode ─────────────────────────────
        //
        // Checked HERE, against the stored row merged with the patch, because
        // every refusal below is about a COMBINATION. Validating the field on
        // its own would accept `EXTERNAL` from a tenant whose residency is
        // already LOCAL_ONLY, and the contradiction would only surface at the
        // first model call — in a background job, long after the admin who
        // caused it has closed the page.
        const nextAiMode = (patch.legacyMatchAiMode
            ?? before?.legacyMatchAiMode
            ?? 'OFF') as LegacyMatchAiMode;

        // UNCONDITIONAL since 2026-10-14, where it used to be
        // `&& !env.LAYA_BASE_URL`. The Laya estate was retired on the owner's
        // decision, so there is no local decision model in ANY deployment —
        // `buildLocalProvider` returns the refusing stub — and a mode that
        // cannot be served should be refused where somebody can read the
        // reason, rather than accepted here and silently doing nothing in a
        // background job.
        //
        // The previous wording is worth keeping in mind for whoever reinstates a
        // local model: this was always a DEPLOYMENT value and never a tenant
        // one, because a tenant must not be able to point the local model
        // somewhere of their choosing. That is also why the replacement is not
        // "configure it on the settings page".
        if (nextAiMode === 'LOCAL_ONLY') {
            throw badRequest(
                'legacyMatchAiMode=LOCAL_ONLY is refused: this deployment has no local '
                + 'decision model. The one it had was retired on 2026-10-14, after a '
                + 'measurement showed it answered from prompt LENGTH rather than content — '
                + 'filler text carrying no identity information changed 39 of 69 match '
                + 'decisions, every one of them onto the first candidate. Identity matching '
                + 'runs on the deterministic engine; set OFF.',
            );
        }
        // THE DEPLOYMENT BLOCK FIRST, then the tenant one. Both can hold at
        // once, and the order decides what the admin is told to go and fix.
        //
        // The sub-processor block is UNCONDITIONAL — no tenant setting overcomes
        // it — so it is the binding constraint. Reporting the residency reason
        // first would send somebody to change their residency, which would not
        // unblock them, and they would come back. Report the thing that is
        // actually in the way.
        if (nextAiMode === 'EXTERNAL' && !TYPESAFE_SUBPROCESSOR_ACTIVE) {
            throw badRequest(
                'legacyMatchAiMode=EXTERNAL is refused while the external processor is not '
                + 'an active sub-processor. Turning it on is a DPA change — the processor '
                + 'and its region have to appear in the sub-processor list before any '
                + "tenant's data may reach it — and that is not a settings-page decision.",
            );
        }
        if (nextAiMode === 'EXTERNAL' && nextResidency === 'LOCAL_ONLY') {
            throw badRequest(
                'legacyMatchAiMode=EXTERNAL is refused under aiResidency=LOCAL_ONLY. The '
                + 'effective mode is the stricter of the two, so the stored value would '
                + 'never take effect — and a setting that reads EXTERNAL while behaving as '
                + 'LOCAL_ONLY is worse than a refusal, because somebody will rely on it.',
            );
        }

        await db.tenantSecuritySettings.upsert({
            where: { tenantId: ctx.tenantId },
            // The create branch carries ONLY the supplied fields. Everything
            // else falls to its schema default — notably `mfaPolicy`, which
            // this usecase must never author.
            create: { tenantId: ctx.tenantId, ...data },
            update: data,
        });

        // A MODE CHANGE GETS ITS OWN EVENT, naming the destination.
        //
        // `SECURITY_SETTINGS_UPDATED` below records field NAMES and no values —
        // correct for most of this page, and wrong for the one field that
        // decides whether a customer's data leaves the deployment. "somebody
        // changed legacyMatchAiMode" is not an answer to "when did our data
        // start going to a third party, and which one".
        // A RESIDENCY CHANGE GETS ITS OWN EVENT, with both values, for the
        // reason the adjudication mode does below: it decides whether this
        // workspace's data may reach an external model at all, and
        // `SECURITY_SETTINGS_UPDATED` records field names only. The gateway
        // address is not in it — that one stays a field name.
        const priorResidency = (before?.aiResidency ?? 'EXTERNAL') as AiResidency;
        if (patch.aiResidency !== undefined && patch.aiResidency !== priorResidency) {
            await logEvent(db, ctx, {
                action: 'AI_RESIDENCY_CHANGED',
                entityType: 'TenantSecuritySettings',
                entityId: ctx.tenantId,
                details: `AI residency changed from ${priorResidency} to ${nextResidency}`,
                detailsJson: {
                    category: 'entity_lifecycle',
                    entityName: 'TenantSecuritySettings',
                    operation: 'updated',
                    changedFields: ['aiResidency'],
                    before: { aiResidency: priorResidency },
                    after: { aiResidency: nextResidency },
                },
            });
        }

        if (patch.legacyMatchAiMode !== undefined
            && patch.legacyMatchAiMode !== (before?.legacyMatchAiMode ?? 'OFF')) {
            await logEvent(db, ctx, {
                action: 'LEGACY_MATCH_AI_MODE_CHANGED',
                entityType: 'TenantSecuritySettings',
                entityId: ctx.tenantId,
                details:
                    `Legacy match adjudication mode changed from `
                    + `${before?.legacyMatchAiMode ?? 'OFF'} to ${nextAiMode}`,
                detailsJson: {
                    category: 'entity_lifecycle',
                    entityName: 'TenantSecuritySettings',
                    operation: 'update',
                    before: { legacyMatchAiMode: before?.legacyMatchAiMode ?? 'OFF' },
                    after: {
                        legacyMatchAiMode: nextAiMode,
                        // The processor and its region, so the row answers the
                        // question somebody will actually ask of it.
                        processor: LEGACY_MATCH_PROCESSOR[nextAiMode].processor,
                        processorRegion: LEGACY_MATCH_PROCESSOR[nextAiMode].region,
                    },
                },
            });
        }

        // EACH SWITCH OF A FRAMEWORK REPORT GETS ITS OWN EVENT, with both
        // values, for the reason the rotation age does below: "since when has
        // this workspace been shown it" is the question, and
        // `SECURITY_SETTINGS_UPDATED` records field names only. Saving the
        // stored value again writes none.
        for (const [key, action, name] of [
            ['evidenceGapPanelEnabled', 'EVIDENCE_GAP_PANEL_SWITCH_CHANGED', 'Evidence-gap panel'],
            ['coverageHistoryEnabled', 'COVERAGE_HISTORY_SWITCH_CHANGED', 'Coverage on two dates'],
        ] as const) {
            const prior = before?.[key] ?? false;
            const next = patch[key];
            if (next === undefined || prior === next) continue;
            await logEvent(db, ctx, {
                action,
                entityType: 'TenantSecuritySettings',
                entityId: ctx.tenantId,
                details: `${name} turned ${next ? 'on' : 'off'}`,
                detailsJson: {
                    category: 'entity_lifecycle',
                    entityName: 'TenantSecuritySettings',
                    operation: 'updated',
                    changedFields: [key],
                    before: { [key]: prior },
                    after: { [key]: next },
                },
            });
        }

        // THE ROTATION AGE GETS ITS OWN EVENT, with both values — for the same
        // reason the adjudication mode does above. `SECURITY_SETTINGS_UPDATED`
        // records field names only, and "somebody changed apiKeyRotationDays"
        // does not answer "since when has this workspace judged keys by 30
        // days, and what did it use before". Neither value is sensitive. The
        // EFFECTIVE age rides along, so a null reads as the default it means
        // rather than as an absence.
        if (patch.apiKeyRotationDays !== undefined) {
            const prior = before?.apiKeyRotationDays ?? null;
            const next = patch.apiKeyRotationDays;
            if (prior !== next) {
                const priorAge = resolveRotationAge(prior);
                const nextAge = resolveRotationAge(next);
                await logEvent(db, ctx, {
                    action: 'API_KEY_ROTATION_AGE_CHANGED',
                    entityType: 'TenantSecuritySettings',
                    entityId: ctx.tenantId,
                    details:
                        `API-key rotation age changed from ${priorAge.days} days (${priorAge.source}) ` +
                        `to ${nextAge.days} days (${nextAge.source})`,
                    detailsJson: {
                        category: 'entity_lifecycle',
                        entityName: 'TenantSecuritySettings',
                        operation: 'updated',
                        changedFields: ['apiKeyRotationDays'],
                        before: {
                            apiKeyRotationDays: prior,
                            effectiveDays: priorAge.days,
                            source: priorAge.source,
                        },
                        after: {
                            apiKeyRotationDays: next,
                            effectiveDays: nextAge.days,
                            source: nextAge.source,
                        },
                    },
                });
            }
        }

        // THE INCIDENT AUTHORITY GETS ITS OWN EVENT, with both values, as the
        // rotation age does: "since when have we been telling incident
        // commanders to notify BSI, and whom before" is the question, and
        // `SECURITY_SETTINGS_UPDATED` records field names only. An authority's
        // name is public, so neither value is sensitive.
        if (patch.incidentAuthority !== undefined) {
            const prior = before?.incidentAuthority ?? null;
            const next = (data.incidentAuthority as string | null) ?? null;
            if (prior !== next) {
                await logEvent(db, ctx, {
                    action: 'INCIDENT_AUTHORITY_CHANGED',
                    entityType: 'TenantSecuritySettings',
                    entityId: ctx.tenantId,
                    details:
                        `Incident notification authority changed from ${prior ?? '(none)'} ` +
                        `to ${next ?? '(none)'}`,
                    detailsJson: {
                        category: 'entity_lifecycle',
                        entityName: 'TenantSecuritySettings',
                        operation: 'updated',
                        changedFields: ['incidentAuthority'],
                        before: { incidentAuthority: prior },
                        after: { incidentAuthority: next },
                    },
                });
            }
        }

        // THE PER-TURN CAPS GET THEIR OWN EVENT, with both values, beside
        // `SECURITY_SETTINGS_UPDATED`, as the rotation age does (#4594): "who
        // narrowed delegation here, and from what" is the question it answers.
        // The value that applies rides along, so a null reads as the
        // organization's ceiling it means rather than as an absence.
        const movedTurnCaps = turnCapKeys.filter(
            (key) => (before?.[TURN_CAP_COLUMN[key]] ?? null) !== patch[TURN_CAP_COLUMN[key]],
        );
        if (movedTurnCaps.length > 0) {
            const priorCaps = turnCapsFor(ceilings, before ?? null);
            const nextRow = {
                agentMaxSubagentsPerTurn:
                    patch.agentMaxSubagentsPerTurn !== undefined
                        ? patch.agentMaxSubagentsPerTurn
                        : (before?.agentMaxSubagentsPerTurn ?? null),
                agentMaxToolCallsPerTurn:
                    patch.agentMaxToolCallsPerTurn !== undefined
                        ? patch.agentMaxToolCallsPerTurn
                        : (before?.agentMaxToolCallsPerTurn ?? null),
            };
            const nextCaps = turnCapsFor(ceilings, nextRow);
            const side = (caps: TurnCaps, row: Record<string, number | null>) =>
                Object.fromEntries(
                    movedTurnCaps.map((key) => [
                        TURN_CAP_COLUMN[key],
                        { stored: row[TURN_CAP_COLUMN[key]] ?? null, applies: caps[key].value },
                    ]),
                );
            await logEvent(db, ctx, {
                action: 'AGENT_TURN_CAPS_CHANGED',
                entityType: 'TenantSecuritySettings',
                entityId: ctx.tenantId,
                details:
                    'Per-turn agent limits changed: ' +
                    movedTurnCaps
                        .map((key) => `${TURN_CAP_COLUMN[key]} ${priorCaps[key].value} → ${nextCaps[key].value}`)
                        .join(', '),
                detailsJson: {
                    category: 'entity_lifecycle',
                    entityName: 'TenantSecuritySettings',
                    operation: 'updated',
                    changedFields: movedTurnCaps.map((key) => TURN_CAP_COLUMN[key]),
                    before: side(priorCaps, {
                        agentMaxSubagentsPerTurn: before?.agentMaxSubagentsPerTurn ?? null,
                        agentMaxToolCallsPerTurn: before?.agentMaxToolCallsPerTurn ?? null,
                    }),
                    after: side(nextCaps, nextRow),
                },
            });
        }

        await logEvent(db, ctx, {
            action: 'SECURITY_SETTINGS_UPDATED',
            entityType: 'TenantSecuritySettings',
            entityId: ctx.tenantId,
            details: `Updated tenant security settings: ${changed.join(', ')}`,
            detailsJson: {
                // `entity_lifecycle` because the enum in
                // json-columns.schemas.ts:28-35 has no `configuration` member.
                // This is not a cosmetic choice: `validateAuditDetailsJson`
                // THROWS on an unknown category, and this `logEvent` is awaited
                // inside the `runInTenantContext` transaction — so a bad
                // category would roll the settings write back and return 400 on
                // a perfectly valid request. Deliberately NOT wrapped in
                // `.catch()`: a security-config change must audit or fail
                // loudly. `AUDIT_DETAILS_JSON` below is asserted against the
                // real validator in the unit test for exactly this reason.
                category: 'entity_lifecycle',
                entityName: 'TenantSecuritySettings',
                operation: 'updated',
                // FIELD NAMES ONLY. One of these fields is an HMAC secret and
                // another is an internal endpoint; the audit trail records THAT
                // they changed, never what to.
                changedFields: changed,
            },
        });

        const row = await db.tenantSecuritySettings.findUnique({
            where: { tenantId: ctx.tenantId },
            select: {
                maxConcurrentSessions: true,
                auditStreamUrl: true,
                auditStreamSecretEncrypted: true,
                aiGuardMode: true,
                aiResidency: true,
                legacyMatchAiMode: true,
                aiLocalBaseUrl: true,
                aiLocalModel: true,
                recertificationOwnerUserId: true,
                mfaFailClosed: true,
                requireRegisteredAgent: true,
                evidenceGapPanelEnabled: true,
                coverageHistoryEnabled: true,
                apiKeyRotationDays: true,
                incidentAuthority: true,
                agentMaxSubagentsPerTurn: true,
                agentMaxToolCallsPerTurn: true,
            },
        });

        return {
            maxConcurrentSessions: row?.maxConcurrentSessions ?? null,
            auditStreamUrl: row?.auditStreamUrl ?? null,
            hasAuditStreamSecret: Boolean(row?.auditStreamSecretEncrypted),
            aiGuardMode: row?.aiGuardMode ?? ('BALANCED' as AiGuardMode),
            aiResidency: row?.aiResidency ?? ('EXTERNAL' as AiResidency),
            legacyMatchAiMode: row?.legacyMatchAiMode ?? ('OFF' as LegacyMatchAiMode),
            aiLocalBaseUrl: row?.aiLocalBaseUrl ?? null,
            aiLocalModel: row?.aiLocalModel ?? null,
            deploymentHasLocalGateway: Boolean(env.AI_LOCAL_BASE_URL),
            mfaFailClosed: row?.mfaFailClosed ?? false,
            // Absent row reads as ENFORCING — the same rule the gate applies,
            // stated in one more place because a settings page disagreeing with
            // the gate is how an operator turns off something already off and
            // believes the opposite.
            requireRegisteredAgent: row?.requireRegisteredAgent ?? true,
            evidenceGapPanelEnabled: row?.evidenceGapPanelEnabled ?? false,
            coverageHistoryEnabled: row?.coverageHistoryEnabled ?? false,
            // Null is the DEFAULT and it is meaningful: nobody nominated, so
            // nothing is raised automatically.
            recertificationOwnerUserId: row?.recertificationOwnerUserId ?? null,
            // Null is "no setting": the pass applies the product default.
            apiKeyRotationDays: row?.apiKeyRotationDays ?? null,
            // Null is "no authority named": the incident page says so.
            incidentAuthority: row?.incidentAuthority ?? null,
            // Null follows the organization's ceiling (#4594).
            agentMaxSubagentsPerTurn: row?.agentMaxSubagentsPerTurn ?? null,
            agentMaxToolCallsPerTurn: row?.agentMaxToolCallsPerTurn ?? null,
            turnCaps: turnCapsFor(ceilings, row),
        };
    });
}

/** What the AI features page shows of the acknowledgement below. */
export interface ExternalAiBusinessDataAcknowledgementView {
    /** Present AND attributable, by the gate's own rule (`isAcknowledged`). */
    acknowledged: boolean;
    acknowledgedAt: Date | null;
    /** Who confirmed it, while they are still a member here; otherwise null. */
    acknowledgedBy: string | null;
}

/**
 * Read the acknowledgement `setExternalAiBusinessDataAcknowledgement` records,
 * under the same settings key. Whether it is in force is asked of the gate's own
 * predicate, so the page and a run can never disagree.
 *
 * The stored author is an id with no foreign key, because the act outlives the
 * account. It is turned into a name only through a membership of THIS
 * workspace, so a person who has left is not named.
 */
export async function getExternalAiBusinessDataAcknowledgement(
    ctx: RequestContext,
): Promise<ExternalAiBusinessDataAcknowledgementView> {
    assertCanManageSecuritySettings(ctx);
    return runInTenantContext(ctx, async (db) => {
        const ack = acknowledgementFrom(
            await db.tenantSecuritySettings.findUnique({
                where: { tenantId: ctx.tenantId },
                select: EXTERNAL_AI_ACK_SELECT,
            }),
        );
        if (!isAcknowledged(ack) || !ack.byUserId) {
            return { acknowledged: false, acknowledgedAt: null, acknowledgedBy: null };
        }
        const member = await db.tenantMembership.findFirst({
            where: { tenantId: ctx.tenantId, userId: ack.byUserId },
            select: { user: { select: { name: true, email: true } } },
        });
        return {
            acknowledged: true,
            acknowledgedAt: ack.at,
            acknowledgedBy: member?.user.name || member?.user.email || null,
        };
    });
}

/**
 * ACCEPT, OR WITHDRAW, THE TRANSFER OF BUSINESS DATA TO AN EXTERNAL MODEL
 * (M5, #3872).
 *
 * A run that reads third-party business or personal data out of a system of
 * record and hands it to a model provider outside the deployment is a data
 * TRANSFER. `external-residency-gate.ts` refuses such a run unless this has
 * been recorded; this is the only thing that records it.
 *
 * ── WHY IT IS ITS OWN WRITER ────────────────────────────────────────────────
 *
 * The file's patch semantics exist because two writers that send a full row
 * clobber each other. The same argument makes this a third writer rather than
 * two more keys on `updateTenantSecurityConfig`: the acknowledgement is not a
 * configuration value an admin tunes, it is a dated act with an author, and
 * putting it in a patch body would let it be set as a side effect of saving an
 * unrelated form.
 *
 * ── WHO ─────────────────────────────────────────────────────────────────────
 *
 * `admin.manage`, the same key that chooses `aiResidency`, because this accepts
 * the consequence of that choice rather than a separate one. AND a PERSON: a
 * credential, an agent or a job cannot accept a data transfer on a company's
 * behalf, and `*`-scoped API keys exist. That is a narrowing of the settings
 * key, never a widening — the same shape as
 * `assertCanGovernAgentEnforcement` above.
 *
 * ── WITHDRAWABLE, AND BOTH COLUMNS MOVE TOGETHER ────────────────────────────
 *
 * A transfer somebody consented to can be un-consented, so this clears as well
 * as sets, and every change is audited with its before and after. Both columns
 * are always written together: a CHECK refuses the half-set row, and the gate
 * treats an unattributable acknowledgement as absent, so the two agree.
 *
 * The audit row carries the DATES and the acting user id — no connection name,
 * no tenant content. `detailsJson` streams to the tenant's SIEM.
 */
export async function setExternalAiBusinessDataAcknowledgement(
    ctx: RequestContext,
    input: { acknowledged: boolean },
): Promise<{ acknowledgedAt: Date | null; acknowledgedByUserId: string | null }> {
    assertCanManageSecuritySettings(ctx);
    if (!isPersonContext(ctx)) {
        throw forbidden(
            'Accepting the transfer of business data to an external model provider is an act '
                + 'a person performs, never a credential, an agent or a job.',
            { reason: 'NOT_A_PERSON' },
        );
    }
    // A person context has a user id by construction; asserted rather than
    // coerced, because writing the row with a null author would produce exactly
    // the unattributable acknowledgement the CHECK and the gate both refuse.
    const userId = ctx.userId;
    if (!userId) throw forbidden('An acknowledgement needs an author.', { reason: 'NOT_A_PERSON' });

    return runInTenantContext(ctx, async (db) => {
        const before = await db.tenantSecuritySettings.findUnique({
            where: { tenantId: ctx.tenantId },
            select: {
                externalAiBusinessDataAckAt: true,
                externalAiBusinessDataAckByUserId: true,
            },
        });
        const priorAt = before?.externalAiBusinessDataAckAt ?? null;
        const priorBy = before?.externalAiBusinessDataAckByUserId ?? null;

        const nextAt = input.acknowledged ? new Date() : null;
        const nextBy = input.acknowledged ? userId : null;

        // Idempotent in the direction that matters: re-acknowledging an already
        // acknowledged workspace re-stamps the date and the author, which is
        // correct — it is a fresh act by whoever performed it — but a WITHDRAWAL
        // of an absent acknowledgement changes nothing and is not audited as a
        // change, because no transfer stopped being permitted.
        if (priorAt === null && nextAt === null) {
            return { acknowledgedAt: null, acknowledgedByUserId: null };
        }

        const row = await db.tenantSecuritySettings.upsert({
            where: { tenantId: ctx.tenantId },
            create: {
                tenantId: ctx.tenantId,
                externalAiBusinessDataAckAt: nextAt,
                externalAiBusinessDataAckByUserId: nextBy,
            },
            update: {
                externalAiBusinessDataAckAt: nextAt,
                externalAiBusinessDataAckByUserId: nextBy,
            },
            select: {
                externalAiBusinessDataAckAt: true,
                externalAiBusinessDataAckByUserId: true,
            },
        });

        await logEvent(db, ctx, {
            action: input.acknowledged
                ? 'EXTERNAL_AI_BUSINESS_DATA_ACKNOWLEDGED'
                : 'EXTERNAL_AI_BUSINESS_DATA_ACKNOWLEDGEMENT_WITHDRAWN',
            entityType: 'TenantSecuritySettings',
            entityId: ctx.tenantId,
            details: input.acknowledged
                ? 'Acknowledged that data read over connections marked as carrying business '
                  + 'data may be sent to an external model provider'
                : 'Withdrew the acknowledgement permitting business data to be sent to an '
                  + 'external model provider — agent runs over such connections now refuse',
            detailsJson: {
                category: 'entity_lifecycle',
                entityName: 'TenantSecuritySettings',
                operation: 'updated',
                changedFields: [
                    'externalAiBusinessDataAckAt',
                    'externalAiBusinessDataAckByUserId',
                ],
                before: {
                    acknowledgedAt: priorAt?.toISOString() ?? null,
                    acknowledgedByUserId: priorBy,
                },
                after: {
                    acknowledgedAt: row.externalAiBusinessDataAckAt?.toISOString() ?? null,
                    acknowledgedByUserId: row.externalAiBusinessDataAckByUserId,
                },
            },
        });

        return {
            acknowledgedAt: row.externalAiBusinessDataAckAt,
            acknowledgedByUserId: row.externalAiBusinessDataAckByUserId,
        };
    });
}
