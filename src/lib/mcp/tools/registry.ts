/**
 * MCP read-tool registry + the single execution funnel.
 *
 * `runReadTool` is the ONE path every MCP tool call takes. It:
 *   1. resolves the tool by name;
 *   2. AUTHORIZES the invocation through `authorizeToolCall` — deny-by-default
 *      tool exposure, the agent's versioned POLICY CARD, then the credential's
 *      resource scope, then the SAME `assertPermission` / `assertCan*` gate the
 *      equivalent human route uses, against the principal-narrowed context.
 *      Every refusal writes exactly one hash-chained `AUTHZ_DENIED` row;
 *   3. validates the agent's arguments against the tool's Zod schema;
 *   4. runs the tool — which calls exactly one existing read usecase with the
 *      tenant ctx (the usecase owns RLS + its own permission check);
 *   5. REDACTS the domains the acting principal may not see, for the tools whose
 *      payload spans more domains than their gate covers;
 *   6. audits the successful invocation as an `API_KEY` actor (who / which key
 *      / which tool / when).
 *
 * Because exposure, authorization, scope-enforcement, redaction and audit all
 * live HERE (not in each tool), a tool CANNOT self-authorize — there is nowhere
 * for it to do so — and the `mcp-server-coverage` ratchet can assert the whole
 * surface is gated by checking this one funnel plus that every tool declares an
 * `authorize` block.
 */
import { appendAuditEntry } from '@/lib/audit';
import { logger } from '@/lib/observability/logger';
import { badRequest } from '@/lib/errors/types';
import type { RequestContext } from '@/app-layer/types';

import {
    applyRedaction,
    applyRowRedaction,
    authorizeToolCall,
    isToolLoadable,
    resolveOfferedTool,
    loadableSetOf,
    type McpInvocation,
} from '../authorize';
import { loadableToolsDigest } from '../loadable-tools';
import { readsPersonalData, recordPersonalRead } from '../personal-reads';
import { RpcErrorCode, type McpToolDescriptor, type McpToolResult } from '../protocol';
import { provenanceContentBlock } from '@/lib/agentic/content-provenance';

import type { McpReadTool } from './types';
import { getCompliancePostureTool } from './get-compliance-posture';
import { listRisksTool } from './risk-tools';
import { listControlsTool, searchControlsTool } from './control-tools';
import { findCoverageGapsTool, getFrameworkStatusTool } from './framework-tools';
import { listEvidenceExpiringTool } from './evidence-tools';
import { listFindingsTool, listTasksTool } from './work-tools';
import { getTenantContextTool } from './context-tools';
import { getDiscoveredAgentTool, getHarnessRegisterTool } from './harness-tools';
import { getAgentRecertificationEvidenceTool } from './access-review-tools';
import { listAuditWorkpapersTool } from './audit-tools';
import { searchKnowledgeTool } from './knowledge-tools';
import { mayUsePersonTools } from '@/lib/modules/person-tools';
import { canSee } from '../tool-visibility';
import { OWN_RECORD_TOOL_ANNOTATIONS, READ_TOOL_ANNOTATIONS } from '../tool-annotations';
import { conformsToOutputSchema, READ_TOOL_OUTPUT_SCHEMAS, structuredResultOf } from '../tool-output-schemas';
import { toolMounted } from '../mount-gated-tools';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { CRM_AGENT_TOOLS, CRM_PERSON_TOOLS } from '@/lib/modules/crm/agent-tools';
import { ERP_AGENT_TOOLS } from '@/lib/modules/erp/agent-tools';
import { PM_AGENT_TOOLS, PM_PERSON_TOOLS } from '@/lib/modules/pm/agent-tools';

/**
 * The registered read tools — the full tenant-inspection suite. Each is a thin
 * wrapper over an existing read usecase, scope-gated + audited by the funnel.
 */
// Tools are generic in their arg type; the registry stores them with the arg
// type erased to `unknown` (validation happens per-call via each tool's Zod
// `argsSchema`). The double-cast is the standard way to erase an invariant
// generic parameter without `any`.
export const READ_TOOLS = [
    getCompliancePostureTool,
    getTenantContextTool,
    listRisksTool,
    listControlsTool,
    searchControlsTool,
    findCoverageGapsTool,
    getFrameworkStatusTool,
    listEvidenceExpiringTool,
    listFindingsTool,
    listTasksTool,
    getDiscoveredAgentTool,
    getHarnessRegisterTool,
    getAgentRecertificationEvidenceTool,
    listAuditWorkpapersTool,
    searchKnowledgeTool,
] as unknown as ReadonlyArray<McpReadTool<unknown>>;

/**
 * MCP `tools/list` descriptors, filtered to what THIS invocation could actually
 * call: the tools it may LOAD — offered at assembly, granted in the register AND
 * permitted by the agent's policy card — and, of those, only the ones whose
 * permission keys the acting context holds.
 *
 * The card term is the one that was missing. This filter applied the grants and
 * stopped there, so an agent whose card narrowed its grants was still advertised
 * the wider list, and every call it planned against the difference 403'd — which
 * is the exact failure the next paragraph describes, arriving through the door
 * the filter was built to close.
 *
 * Advertising a tool an agent cannot call is not a security hole — the funnel
 * refuses it — but it is a correctness one: an agent plans against `tools/list`,
 * and a catalogue full of tools that 403 turns every plan into a sequence of
 * denials, each of which writes an `AUTHZ_DENIED` row. That row is the primary
 * rogue-agent signal (ASI10); a design that manufactures thousands of them from
 * ordinary planning is a design that trains operators to ignore it.
 */
export function listReadToolDescriptors(inv: McpInvocation): McpToolDescriptor[] {
    // An external tool carries the hints its server declared (pinned, #2941);
    // one of ours carries the hints of its capability class (#6115).
    return loadableReadTools(inv).map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
        ...(t.externalConnection
            ? t.annotations
                ? { annotations: t.annotations }
                : {}
            : { annotations: { ...(t.ownRecord === 'WRITES' ? OWN_RECORD_TOOL_ANNOTATIONS : READ_TOOL_ANNOTATIONS) } }),
        // Ours only: an external tool's result is its server's (#6116).
        ...(!t.externalConnection && READ_TOOL_OUTPUT_SCHEMAS[t.name]
            ? { outputSchema: { ...READ_TOOL_OUTPUT_SCHEMAS[t.name] } }
            : {}),
    }));
}

/**
 * The same filter, returning the TOOLS rather than their wire descriptors.
 *
 * Extracted so a second consumer — the Flue driver's tool adapter, which needs
 * each tool's `authorize` and `resourceScope` to narrow further — reads the
 * offered set from the one place that computes it. The alternative was a second
 * `READ_TOOLS.filter(...)` chain somewhere else, which is the shape that lets
 * two catalogues of the same thing disagree: this filter already gained the
 * policy-card term once, and a copy would not have gained it.
 *
 * Deliberately NOT widened to apply credential scope or the autonomy ceiling.
 * Those are call-time decisions made by `authorizeToolCall`, and a listing that
 * applied them would be making an authorization claim it writes no audit row
 * for. A caller that wants to advertise only what will actually be permitted
 * narrows this further itself, and says so.
 */
export function loadableReadTools(inv: McpInvocation): ReadonlyArray<McpReadTool<unknown>> {
    return allReadTools(inv)
        .filter((t) => isToolLoadable(inv, t.name))
        .filter((t) => canSee(inv, t.authorize.keys));
}

/**
 * This build's read tools, plus the EXTERNAL ones this invocation resolved at
 * assembly.
 *
 * One function so the listing and the funnel enumerate the same set. They were
 * the same expression written twice for about ten minutes, which is exactly how
 * a catalogue and the thing it describes start to disagree — and the disagreement
 * that matters here is the quiet direction: a tool the listing offers and the
 * funnel cannot resolve produces a refusal the model cannot plan around.
 *
 * `inv.externalTools` is already filtered to grants whose pinned definition
 * still matches what the server serves, so nothing about the union re-decides
 * authority — `isToolLoadable` and `authorizeToolCall` do that for both halves
 * identically.
 */
function allReadTools(inv: McpInvocation): ReadonlyArray<McpReadTool<unknown>> {
    const mounted = [
        ...READ_TOOLS,
        ...moduleReadToolsFor(inv.ctx.heldModules).filter((t) => !t.ownRecord || inv.ownRecordTools === true),
        ...(mayUsePersonTools(inv) ? (inv.ctx.heldModules ?? []).flatMap((id) => MODULE_PERSON_TOOLS[id] ?? []) : []),
    ].filter((t) => toolMounted(t.name));
    // A run's `run_code` tool (agent code execution, Step 3) rides the read
    // surface, like an external tool, and only on an invocation whose engine
    // bound it. Loadable only where the manifest and the register say so.
    const code = inv.codeExecution ? [inv.codeExecution.tool] : [];
    // `recall_memory` (agent memory, Step 5) likewise, only where the engine
    // bound the run's agent memory to it.
    const memory = inv.memoryRecall ? [inv.memoryRecall.tool] : [];
    if (inv.externalTools.length === 0 && code.length === 0 && memory.length === 0) return mounted;
    return [...mounted, ...(inv.externalTools as ReadonlyArray<McpReadTool<unknown>>), ...code, ...memory];
}

/**
 * Each module's declared agent tools (Inflect Business P02.2b; U25), by the
 * module that owns them. The dependency points from the engine to the module
 * (the `SEAMS` entry in `eslint-rules/module-boundaries.js`), never back.
 */
export const MODULE_READ_TOOLS: Readonly<Record<GrantedModuleId, ReadonlyArray<McpReadTool<unknown>>>> = {
    CRM: CRM_AGENT_TOOLS,
    ERP: ERP_AGENT_TOOLS,
    PM: PM_AGENT_TOOLS,
};

/**
 * Each module's read tools for a person alone (Islestone module 6.4e), which
 * only `allReadTools` reaches, and only where `mayUsePersonTools` says so. A
 * list of its own, so that whatever walks the tools an agent may be given
 * cannot meet one by accident.
 */
export const MODULE_PERSON_TOOLS: Readonly<Partial<Record<GrantedModuleId, ReadonlyArray<McpReadTool<unknown>>>>> = {
    CRM: CRM_PERSON_TOOLS,
    PM: PM_PERSON_TOOLS,
};

/**
 * The module tools of the modules this request's workspace holds, and no
 * other. A workspace that does not hold a module is neither offered its tools
 * nor able to call one: the name does not resolve, so the call is a protocol
 * error rather than a refusal (a tool the workspace was never sold is not a
 * tool it was denied). Behind this, every module tool's key is switched off
 * where the module is not held (`withHeldModules`), so the funnel's own check
 * refuses it too. Held modules are read once per request, onto the context
 * (`RequestContext.heldModules`); a context that names none holds none.
 */
export function moduleReadToolsFor(
    held: readonly GrantedModuleId[] | null | undefined,
): ReadonlyArray<McpReadTool<unknown>> {
    return (held ?? []).flatMap((id) => MODULE_READ_TOOLS[id] ?? []);
}



export class McpToolNotFoundError extends Error {
    readonly rpcCode = RpcErrorCode.MethodNotFound;
    constructor(name: string) {
        super(`Unknown MCP tool: ${name}`);
        this.name = 'McpToolNotFoundError';
    }
}

/**
 * Execute a read tool through the full authorize → validate → usecase → redact
 * → audit chain. `inv` carries the EFFECTIVE, principal-narrowed context, the
 * principal's own authority, the agent, and that agent's tool allowlist —
 * assembled once per request by `buildMcpInvocation` so a tool cannot construct
 * its own. Throws:
 *   - `McpToolNotFoundError` for an unknown tool,
 *   - `forbidden` (via `authorizeToolCall`, after exactly one `AUTHZ_DENIED`
 *     row) for an ungranted tool, a missing capability or resource scope, or a
 *     principal who may not do this,
 *   - `badRequest` if the arguments fail validation,
 *   - whatever the underlying usecase throws.
 */
export async function runReadTool(
    inv: McpInvocation,
    name: string,
    rawArgs: unknown,
    opts: {
        /**
         * Runs after the tool has resolved and passed the gate, and before
         * anything executes. `/api/mcp` scans a direct caller's arguments here
         * (#4205), so the scan sees only a real tool's name, and a call the
         * gate refuses is recorded as `AUTHZ_DENIED` rather than as a guard
         * verdict. THROWS to refuse.
         */
        beforeRun?: () => Promise<void>;
    } = {},
): Promise<McpToolResult> {
    // 0. LOAD the tool — through this invocation's pinned manifest, never
    //    straight out of `READ_TOOLS`. A name this build does not know at all is
    //    a protocol error (`null` below); a name the registry holds but this
    //    invocation's manifest never offered is a refusal with its own audit
    //    row. See `resolveOfferedTool` and `loadable-tools.ts`.
    const tool = await resolveOfferedTool(inv, allReadTools(inv), name);
    if (!tool) throw new McpToolNotFoundError(name);

    const ctx = inv.ctx;

    // 1. The one gate: token audience → credential liveness → deny-by-default
    //    exposure → the autonomy ceiling → the policy card → credential scope →
    //    the human route's own permission check. Audits exactly one row on
    //    whichever step refuses, and every one of them runs BEFORE step 3.
    //
    //    `capabilityClass: 'read'` is the AUTONOMY class, not a credential
    //    check: read tools deliberately carry no `capability`, because the
    //    endpoint gate already accepted `mcp:read` OR `mcp:propose` and
    //    re-checking here would newly refuse propose-only keys the read tools
    //    they can call today.
    //
    //    `rawArgs` goes in UNVALIDATED, and it has to: the policy card's data
    //    rung can depend on an argument, and validation happens at step 2 —
    //    after the gate, because nothing may run ahead of the gate.
    await authorizeToolCall(inv, { ...tool, capabilityClass: 'read' }, rawArgs);

    // 1b. The caller's own check, after the gate and before anything runs.
    await opts.beforeRun?.();

    // 2. Validate arguments.
    const parsed = tool.argsSchema.safeParse(rawArgs ?? {});
    if (!parsed.success) {
        throw badRequest(`Invalid arguments for tool "${name}": ${parsed.error.message}`);
    }

    // 3. Run the usecase (RLS + permission enforced inside the usecase).
    //    A read of a person's own data is recorded before its result is
    //    released (`personal-reads.ts`).
    if (readsPersonalData(tool)) await recordPersonalRead(ctx, inv.personalReads);
    const data = await tool.run(ctx, parsed.data, inv.askedInAssistant ? { askedInAssistant: true } : {});
    if (await tool.personalResult?.(ctx, data)) await recordPersonalRead(ctx, inv.personalReads);

    // 4. Redact what the principal may not see. Sections first, then rows —
    //    both operate on a structural copy, so a tool can declare either or
    //    both without them fighting over the same object.
    const visible = applyRowRedaction(inv, tool.redactRows, applyRedaction(inv, tool.redact, data));

    // 5. Audit the invocation as an API_KEY actor, naming the card version that
    //    allowed it.
    await auditToolCall(
        ctx,
        name,
        inv.policyCard?.inForce.version ?? null,
        loadableToolsDigest(loadableSetOf(inv)),
    );

    // 6. Label the payload with its PROVENANCE. Appended as a SECOND content
    //    block, never wrapped around the data: `content[0]` is the exact JSON
    //    an agent already parses, and shifting it would break every consumer to
    //    add a banner. The banner is defence in depth and nothing more — a model
    //    can ignore it. What actually stops an injected instruction from
    //    becoming a compliance record is `guardAgentProposal` at the propose
    //    seam, which asks the model nothing.
    //
    //    Written through `provenanceContentBlock` so the wire format has ONE
    //    spelling. IC's own workflow engine reads it back with that module's
    //    `provenanceOfToolResult` — a label only external clients could see was
    //    a label absent from the surface the product actually runs.
    const structuredContent = tool.externalConnection ? undefined : structuredFor(name, visible);
    return {
        content: [
            { type: 'text', text: JSON.stringify(visible, null, 2) },
            provenanceContentBlock(name),
        ],
        ...(structuredContent ? { structuredContent } : {}),
    };
}

/**
 * The result as `structuredContent`, when it matches the schema the tool
 * declares (#6116). A mismatch is a bug, logged, and the call still answers
 * with its text: the specification never wants a structured result that does
 * not conform to the declared schema.
 */
function structuredFor(name: string, visible: unknown): Record<string, unknown> | undefined {
    const schema = READ_TOOL_OUTPUT_SCHEMAS[name];
    if (!schema) return undefined;
    const structured = structuredResultOf(visible);
    if (structured && conformsToOutputSchema(structured, schema)) return structured;
    logger.error('mcp: tool result does not match its declared outputSchema; sent as text only', { tool: name });
    return undefined;
}

/**
 * Audit an MCP tool invocation. Attributed to the API key (M2M) — NOT a human
 * user — via `actorType: 'API_KEY'`, with the key id + tool recorded in
 * structured metadata. Best-effort: an audit-write failure must not fail the
 * tool call (the read already happened; the outer chain already RLS-scoped it).
 */
async function auditToolCall(
    ctx: RequestContext,
    tool: string,
    policyCardVersion: number | null,
    manifestDigest: string,
): Promise<void> {
    await appendAuditEntry({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        actorType: 'API_KEY',
        entity: 'McpTool',
        entityId: tool,
        action: 'MCP_TOOL_INVOKED',
        requestId: ctx.requestId,
        detailsJson: {
            category: 'access',
            tool,
            agentId: ctx.agentId ?? null,
            // Which policy-card version ALLOWED this call. The refusal rows
            // carry the same field, so a reader reconstructing what the rules
            // were does not have to infer the allow case from the absence of a
            // denial. `null` means the agent has no card.
            policyCardVersion,
            // A fingerprint of the SET of tools this invocation could load when
            // it made this call. Two calls in one run reporting different
            // digests is the rug-pull signal: the loadable set moved underneath
            // the agent. A digest and not the list — an audit row answers "same
            // or different", it is not a place to accumulate payload.
            toolManifestDigest: manifestDigest,
        },
        metadataJson: { apiKeyId: ctx.apiKeyId ?? null, scopes: ctx.apiKeyScopes ?? [] },
    }).catch(() => undefined);
}
