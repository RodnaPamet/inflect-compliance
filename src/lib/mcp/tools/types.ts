/**
 * MCP read-tool contract.
 *
 * Every read tool is a THIN wrapper over an EXISTING read usecase — the same
 * usecase the REST API calls. A tool declares:
 *   - its MCP descriptor (name, description, JSON-schema for args);
 *   - a Zod `argsSchema` (validates/parses the agent's arguments);
 *   - a `resourceScope` — the API-key scope required IN ADDITION to the
 *     `mcp:read` capability gate (e.g. `risks:read`). A key scoped only to
 *     controls cannot call a risks tool;
 *   - an `authorize` block — the SAME authorization the equivalent HUMAN route
 *     applies, named as data rather than re-implemented as code. See
 *     `McpToolAuthorization` below;
 *   - optionally a `redact` projection — for a tool whose payload spans several
 *     domains, which sections fall away when the acting principal cannot see
 *     that domain;
 *   - `run(ctx, args)` — calls exactly one usecase with the tenant ctx. The
 *     usecase performs RLS (`runInTenantContext`) + its own permission check
 *     (`assertCanRead…`) internally, so the tool NEVER touches Prisma directly.
 *
 * All tools funnel through `runReadTool` (registry.ts), which resolves the
 * exposure allowlist, applies `authorize`, enforces the resource scope,
 * validates args, runs the usecase, applies `redact`, and audits the call. That
 * single funnel is what the `mcp-server-coverage` ratchet locks — and what makes
 * "no tool self-authorizes" checkable rather than aspirational.
 */
import type { ZodType } from 'zod';

import type { PermissionKey } from '@/lib/security/permission-key';
import type { ScopeCheckAction } from '@/lib/auth/api-key-auth';
import type { RequestContext } from '@/app-layer/types';

/**
 * The scope actions the api-key layer understands for a resource: the three
 * verbs, plus a NAMED read group (`agent_registry_view`, #3710) that a read
 * tool may require instead of its resource's `read` when that `read` would
 * demand more than the tool reads. One definition, the api-key layer's.
 */
export type ScopeAction = ScopeCheckAction;

/**
 * Which permission set a tool's keys are evaluated against.
 *
 *   • `'effective'` — the principal's permissions INTERSECTED with the
 *     credential's scopes. Correct for every READ tool: a read credential holds
 *     the domain's read scope, so the intersection is exactly "both parties may
 *     view this domain".
 *
 *   • `'principal'` — the human's own permissions alone. Correct for a PROPOSE
 *     tool, and only because the credential scope vocabulary has no verb for
 *     proposing: a propose key carries `mcp:propose` plus a domain READ scope
 *     and deliberately NO `<domain>:write`, since propose-not-commit means the
 *     credential must be unable to write the entity directly. Evaluating
 *     `risks.create` against the intersection would deny every propose call. The
 *     credential's authority to propose is `mcp:propose` + the domain read
 *     scope, both enforced separately; the principal's is `risks.create`.
 *
 * See `src/lib/agentic/agent-authority.ts` for the two views and why they exist.
 */
export type McpAuthorizationBasis = 'effective' | 'principal';

export interface McpToolAuthorization {
    /**
     * The permission keys the equivalent human route demands. Checked through
     * `assertPermission` — the SAME function `requirePermission` calls — so
     * there is no second decision to drift.
     */
    keys?: readonly PermissionKey[];
    /**
     * The shared `assertCanRead` / `assertCanWrite` policy the equivalent human
     * route's usecase applies, for a domain `PermissionSet` has no key for, or
     * behind the key where the usecase still asserts the coarse tier
     * (`list_findings`: `findings.view` at the route, `assertCanRead` in
     * `listFindings`). Applied IN ADDITION to `keys` when both are present.
     */
    policy?: 'read' | 'write';
    basis: McpAuthorizationBasis;
    /**
     * The rung on the 0-6 agent-autonomy ladder that CALLING this tool
     * represents, when it differs from its capability class's default
     * (`AUTONOMY_REQUIRED_BY_CAPABILITY` in `agentic/autonomy-ceiling.ts`:
     * read 1, propose 2, orchestrate 3).
     *
     * Optional rather than required, because the class is ALREADY declared data
     * — the funnel knows whether it is running a read tool or a propose tool —
     * and fourteen hand-written copies of the same `1` would be fourteen
     * opportunities to write `6`. Declare it only where a tool is genuinely more
     * autonomous than its neighbours.
     */
    autonomy?: number;
    /**
     * The human route this mirrors, for the reader and for the guard's error
     * message. Where a tool has no human equivalent, say so here explicitly —
     * an empty string is not accepted.
     */
    mirrors: string;
}

/**
 * One redaction rule: when the acting context lacks `key`, the listed dotted
 * `paths` are removed from the tool's result.
 *
 * This is what makes a cross-domain read tool honest. Gating the CALL is not
 * enough for a payload that aggregates six domains — an agent whose principal
 * cannot see risks must not receive risk counts merely because the tool it
 * called is nominally a controls tool.
 */
export interface McpRedactionRule {
    key: PermissionKey;
    paths: readonly string[];
}

/**
 * A ROW-level filter: for an array inside the result, the permission key each
 * row needs to be visible. Rows whose key the acting context lacks are dropped.
 *
 * The stronger half of the same idea as `McpRedactionRule`. Deleting a whole
 * `riskBySeverity` block is enough when the block IS one domain; a recent-
 * activity feed interleaves every domain in one array, so it has to be filtered
 * per row or a risk-blind principal reads "Risk X created" out of a tool that
 * was never a risks tool.
 */
export interface McpRowRedactionRule {
    /** Dotted path to the array within the tool's result. */
    path: string;
    /**
     * The permission key this row requires, or `null` to keep it unconditionally.
     * `null` is a decision about a row that is known to need no key; a row the
     * rule does not recognise takes a key (`UNLISTED_ACTIVITY_KEY` in
     * `dashboard-redaction.ts`), never `null`.
     *
     * An ARRAY means "any one of these" (#5384): a domain whose read is a
     * disjunction — the agent inventory is the view key OR the register key
     * (`mayReadAgentInventory`) — cannot be expressed as one key without
     * refusing half its readers or admitting a wider set. An empty array is
     * held by nobody, so it drops the row.
     */
    keyOf: (row: unknown) => PermissionKey | readonly PermissionKey[] | null;
}

/**
 * What an external tool's offer has to know about the connection behind it
 * (#3872).
 *
 * `declaresWrite` is `declaresWrite(def.annotations)` — with an A2A send forced
 * to `true`, because asking another organisation's agent to act is a write
 * whatever its definition says, which is the same reason the dispatch's A2A
 * branch sits above its read/write split.
 *
 * `connectionRefusesWrites` is `refusesEveryWrite(connection.mode)` on the
 * ALREADY-COERCED rung, so an unset column reads read-only.
 */
export interface ExternalConnectionFacts {
    readonly connectionId: string;
    readonly connectionName: string;
    readonly declaresWrite: boolean;
    readonly connectionRefusesWrites: boolean;
    /**
     * Does this connection carry third-party business or personal data
     * (`IntegrationConnection.reachesBusinessSystem`, added by J4/#3864 for this
     * route)? THREE states: `true` and `false` are reviewed claims, NULL is
     * nobody having said. The external-residency gate acts on `true` alone.
     */
    readonly reachesBusinessSystem: boolean | null;
}

export interface McpReadTool<TArgs = unknown> {
    /** MCP tool name (snake_case, stable — agents key off it). */
    name: string;
    /** Human/agent-facing description. */
    description: string;
    /** JSON Schema (draft-07 subset) for the tool arguments. */
    inputSchema: Record<string, unknown>;
    /**
     * MCP tool annotations — `readOnlyHint`, `destructiveHint`, and friends —
     * exactly as the declaring server sent them, or absent for a tool this
     * build defines itself.
     *
     * Present because the manifest pin hashes them on their own axis (#2941),
     * and the boundary re-verifies a tool against its pin at call time from
     * THIS object. Without the field the enforcement path could only ever hash
     * `null`, so it compared a constant against a pin taken over the real
     * hints: the axis mismatched on every external call, reported
     * ANNOTATIONS_CHANGED for a tool nothing had touched, and was therefore
     * unable to report a genuine flip differently from the normal state. The
     * catalogue resolver never had the bug — it verifies from the live
     * descriptor, annotations included — so the two seams disagreed about the
     * same pin.
     *
     * Internal tools set nothing and hash `null` on both sides, which is why
     * adding the axis re-approved nothing.
     */
    annotations?: Record<string, unknown>;
    /** Zod schema mirroring `inputSchema` — the runtime validation. */
    argsSchema: ZodType<TArgs>;
    /**
     * The resource scope the caller's API key must hold (checked via
     * `enforceApiKeyScope`) IN ADDITION to `mcp:read`. Read tools use the
     * `read` action, or a NAMED read group whose every flag is a `_view`
     * (`get_discovered_agent` takes `admin:agent_registry_view`, #3710).
     */
    resourceScope: { resource: string; action: ScopeAction };
    /** The human route's own authorization, reused rather than re-stated. */
    authorize: McpToolAuthorization;
    /**
     * For an EXTERNAL tool, what the offer needs to know about its connection
     * (#3872). Absent on every tool this build defines itself, which is why it
     * is optional: an internal tool has no connection and no rung.
     *
     * The two terms are read at invocation-build time by `adapterFor`, from the
     * same `connection.mode` and `declaresWrite(annotations)` the dispatch
     * branches on, so the offer and the funnel cannot disagree about whether a
     * given tool is a write or whether its connection will take one.
     */
    externalConnection?: ExternalConnectionFacts;
    /**
     * Every result of this tool is a person's own data (`personal-reads.ts`).
     * Set for a Work IQ tool; a module's tools are known by their names and set
     * nothing.
     */
    personalSource?: true;
    /**
     * For a tool that returns a person's own data only sometimes: does THIS
     * result hold any? Asked before the result is released.
     */
    personalResult?: (ctx: RequestContext, result: unknown) => Promise<boolean>;
    /**
     * The tool works on the calling agent's OWN record in a module, the session
     * it was handed work in (the PM module's 6.3a), and on nothing else: it
     * `READS` it, or it `WRITES` it. One that writes is on the read surface
     * because it changes no record of anybody's and asks no scope that writes;
     * whatever else an agent wants changed stays behind a proposal. It tells
     * the client that it is not read-only.
     *
     * Offered to an agent calling with its own key and never inside a run,
     * whose engine may repeat a read (`McpInvocation.ownRecordTools`).
     */
    ownRecord?: 'READS' | 'WRITES';
    /** Domain sections that fall away when the principal cannot see them. */
    redact?: readonly McpRedactionRule[];
    /** Rows that fall away when the principal cannot see their domain. */
    redactRows?: readonly McpRowRedactionRule[];
    /**
     * Execute the tool. MUST call exactly one existing read usecase with `ctx`;
     * the usecase owns RLS + permission enforcement. Returns the structured
     * result the agent reasons over (serialised to a JSON text block).
     * `caller` is what `ctx` cannot say, for a tool that answers a person's own
     * question with more than an agent's run gets. The funnel always gives it;
     * without it the caller is not the assistant.
     */
    run: (ctx: RequestContext, args: TArgs, caller?: McpToolCaller) => Promise<unknown>;
}

/**
 * Who called, beyond the context. A run that a person starts from their session,
 * and that no registered agent carries, has that person's context to the last
 * field; `askedInAssistant` (`McpInvocation`) is what tells the two apart.
 */
export interface McpToolCaller {
    readonly askedInAssistant?: true;
}
