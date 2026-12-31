/**
 * The MCP tool catalogue, as a LEAF module.
 *
 * `registry.ts` and `propose-tools.ts` are the definitions, but importing either
 * one pulls in every read and propose usecase behind it. The admin surface that
 * grants a tool to an agent needs only the NAMES, and dragging the whole tool
 * graph into an admin route to learn eleven strings is how a route acquires a
 * dependency on the dashboard cache, the search index and the proposal queue.
 *
 * So the names live here with no imports at all, and
 * `tests/guards/mcp-tools-use-shared-authz.test.ts` asserts this list is exactly
 * what the two registries actually export. A tool added to the registry and not
 * here would be ungrantable — reachable by nobody, silently — which is the
 * failure a catalogue copy invites and the reason the equality is pinned rather
 * than trusted.
 */

/** Read tools — `registry.ts`'s `READ_TOOLS`, by name. */
export const MCP_READ_TOOL_NAMES = [
    'get_compliance_posture',
    'get_tenant_context',
    'list_risks',
    'list_controls',
    'search_controls',
    'find_coverage_gaps',
    'get_framework_status',
    'list_evidence_expiring',
    'list_findings',
    'list_tasks',
    'get_discovered_agent',
    'get_harness_register',
    'get_agent_recertification_evidence',
    'list_audit_workpapers',
    'search_knowledge',
] as const;

/** Propose tools — `propose-tools.ts`'s `PROPOSE_TOOLS`, by name. */
export const MCP_PROPOSE_TOOL_NAMES = [
    'propose_risks',
    'propose_controls',
    'draft_policy',
    'propose_finding',
    'propose_process_map',
] as const;

/**
 * A module's agent tools (Inflect Business P11.3c; U25), by the module that
 * declares them: `MODULE_READ_TOOLS` in `registry.ts`, by name. Copied here for
 * the reason the lists above are, and held equal to each module's own list by
 * `tests/guards/mcp-tools-use-shared-authz.test.ts`.
 *
 * Kept apart from `MCP_READ_TOOL_NAMES`, which is the legacy product's read
 * set and is read as such (the auditor agent's remit is that list and
 * `propose_finding`, never a module's tools). A module tool is grantable only
 * in a workspace that holds its module (`grantAgentTool`), and offered only
 * there (`moduleReadToolsFor`).
 *
 * Keyed by module id as a plain string so this module stays a leaf.
 */
export const MCP_MODULE_READ_TOOL_NAMES = {
    CRM: ['crm_get_sales_metrics', 'crm_list_sales_metric_records', 'crm_list_deals'],
    ERP: ['erp_list_unmatched_bank_transactions', 'erp_suggest_bank_matches'],
    PM: [
        'pm_get_setup',
        'pm_list_projects',
        'pm_list_milestones',
        'pm_list_custom_fields',
        'pm_list_cycles',
        'pm_search',
        'pm_find_related',
        'pm_list_work_items',
        'pm_get_work_item',
        'pm_list_work_item_comments',
        'pm_list_delegated_work',
        'pm_get_delegated_work',
        'pm_report_delegated_work',
    ],
} as const satisfies Readonly<Record<string, readonly string[]>>;

/**
 * The module tools that work on the calling agent's own record (`ownRecord` in
 * `tools/types.ts`), which a run is never offered: only an agent calling with
 * its own key is. What builds an agent that runs here leaves them out.
 */
export const MCP_OWN_RECORD_TOOL_NAMES: readonly string[] = ['pm_list_delegated_work', 'pm_get_delegated_work', 'pm_report_delegated_work'];

/**
 * A module's read tools for a person alone (Islestone module 6.4e), by the
 * module that declares them: `MODULE_PERSON_TOOLS` in `registry.ts`, by name.
 * The in-product assistant offers them to somebody signed in who asks it, and
 * nothing else is: `mayUsePersonTools` (`person-tools.ts`) is the rule and
 * says why.
 *
 * Out of `MCP_TOOL_NAMES`, so `/api/mcp` does not know them, the register
 * grants none, no policy card or run profile names one and no API key's scope
 * opens one. `moduleOfMcpTool` does know them: what they return is the
 * module's, and is recorded and drawn as such.
 */
export const MCP_MODULE_PERSON_TOOL_NAMES = {
    CRM: ['crm_find_customers', 'crm_get_customer', 'crm_find_contacts', 'crm_find_orders', 'crm_get_order'],
    PM: ['pm_get_analytics', 'pm_get_cycle_progress', 'pm_get_forecast', 'pm_search_pages', 'pm_get_page', 'pm_explain_dates', 'pm_show_list'],
} as const satisfies Readonly<Partial<Record<keyof typeof MCP_MODULE_READ_TOOL_NAMES, readonly string[]>>>;

const MODULE_PERSON_TOOL_NAMES: Readonly<Partial<Record<string, readonly string[]>>> = MCP_MODULE_PERSON_TOOL_NAMES;
const MODULE_PERSON_TOOL_NAME_LIST: readonly string[] = Object.values(MCP_MODULE_PERSON_TOOL_NAMES).flat();

type ModuleReadToolName = (typeof MCP_MODULE_READ_TOOL_NAMES)[keyof typeof MCP_MODULE_READ_TOOL_NAMES][number];

const MODULE_READ_TOOL_NAME_LIST: readonly string[] = Object.values(MCP_MODULE_READ_TOOL_NAMES).flat();

/**
 * A module's propose tools (Inflect Business P11.3c3; U25), by the module that
 * declares them: each module proposal action's `toolName`
 * (`src/lib/modules/agent-proposals.ts`), by name, held equal to the registry
 * by `tests/unit/module-agent-proposals.test.ts`. Like the module read tools,
 * apart from `MCP_PROPOSE_TOOL_NAMES`, grantable only in a workspace that
 * holds the module and offered only there (`moduleProposeToolsFor`).
 */
export const MCP_MODULE_PROPOSE_TOOL_NAMES = {
    CRM: ['crm_propose_task'],
    ERP: ['erp_propose_bank_match'],
    PM: ['pm_propose_work_item', 'pm_propose_work_item_change', 'pm_propose_assignment', 'pm_propose_comment', 'pm_propose_plan', 'pm_propose_answer', 'pm_propose_schedule_change'],
} as const satisfies Readonly<Record<keyof typeof MCP_MODULE_READ_TOOL_NAMES, readonly string[]>>;

type ModuleProposeToolName = (typeof MCP_MODULE_PROPOSE_TOOL_NAMES)[keyof typeof MCP_MODULE_PROPOSE_TOOL_NAMES][number];

const MODULE_PROPOSE_TOOL_NAME_LIST: readonly string[] = Object.values(MCP_MODULE_PROPOSE_TOOL_NAMES).flat();

/**
 * Whether this is one of a module's propose tools, which queue an agent
 * proposal of kind MODULE. A leaf read, so a reader that only needs the kind
 * of a tool name (the assistant's prompt, the authority-conformance
 * procedure) does not load the tool registry.
 */
export function isModuleProposeTool(name: string): boolean {
    return MODULE_PROPOSE_TOOL_NAME_LIST.includes(name);
}

/**
 * The module whose tool this is (`CRM`, `ERP`, `PM`), read, propose or a
 * person's alone, or `null` for one of the legacy product's tools or a name
 * this build does not know.
 */
export function moduleOfMcpTool(name: string): keyof typeof MCP_MODULE_READ_TOOL_NAMES | null {
    for (const moduleId of Object.keys(MCP_MODULE_READ_TOOL_NAMES) as (keyof typeof MCP_MODULE_READ_TOOL_NAMES)[]) {
        const reads: readonly string[] = MCP_MODULE_READ_TOOL_NAMES[moduleId];
        const proposes: readonly string[] = MCP_MODULE_PROPOSE_TOOL_NAMES[moduleId];
        if (reads.includes(name) || proposes.includes(name) || MODULE_PERSON_TOOL_NAMES[moduleId]?.includes(name)) return moduleId;
    }
    return null;
}

export const MCP_TOOL_NAMES: readonly string[] = [
    ...MCP_READ_TOOL_NAMES,
    ...MODULE_READ_TOOL_NAME_LIST,
    ...MCP_PROPOSE_TOOL_NAMES,
    ...MODULE_PROPOSE_TOOL_NAME_LIST,
];

export function isKnownMcpTool(name: string): boolean {
    return MCP_TOOL_NAMES.includes(name);
}

/**
 * TOOLS AN ENGINE BINDS TO A RUN, never served at `/api/mcp` (agent code
 * execution, Step 4). `run_code` exists only on an invocation whose engine
 * bound it (`McpInvocation.codeExecution`, appended by `allReadTools`), so it
 * is in neither registry and stays out of `MCP_TOOL_NAMES`, `isKnownMcpTool`
 * and `MCP_TOOL_KEY_SCOPE`, which mirror the registries and answer "does
 * `/api/mcp` serve this". It is still a tool the register grants, a policy
 * card permits and a profile names, so `isGrantableAgentTool` knows it.
 *
 * Its class is `read` (owner decision 2026-12-20, keeping Step 3's choice): it
 * reads only results the run already holds, has no network and writes nothing
 * of the tenant, so it needs autonomy 1, its data reach is the read class's
 * READ_TENANT_DATA (a metadata-only agent cannot be granted it), and who may
 * use it is decided by the four keys (the deployment and workspace switch,
 * the grant, the profile version). Not in `MCP_READ_TOOL_NAMES`, which is the
 * auditor agent's remit: an auditor is never granted it.
 *
 * The name is the arm's `RUN_CODE_TOOL_NAME`
 * (`src/lib/agentic/code-execution/run-code-tool.ts`), held equal by
 * `tests/unit/code-execution-keys.test.ts`.
 *
 * `recall_memory` (agent memory, Step 5) is the second: the run's own agent
 * recalls its memories (`McpInvocation.memoryRecall`). Read class too: it reads
 * only the agent's own memories, inside its run. Who may use it is the grant,
 * the profile version's memory mode (which must recall) and the workspace's
 * memory switch. Ask `namesRunCode` or compare with `RUN_CODE_TOOL`, never
 * `isRunBoundTool`, for a rule that is about code execution alone.
 */
export const RUN_CODE_TOOL = 'run_code';
export const RECALL_MEMORY_TOOL = 'recall_memory';
export const MCP_RUN_BOUND_TOOL_NAMES = [RUN_CODE_TOOL, RECALL_MEMORY_TOOL] as const;

/** Is this a tool an engine binds to a run (`run_code`, `recall_memory`), rather than one `/api/mcp` serves? */
export function isRunBoundTool(name: string): boolean {
    return (MCP_RUN_BOUND_TOOL_NAMES as readonly string[]).includes(name);
}

/**
 * Is this a tool of this build that the register may grant, a card may permit
 * and a profile may name: one `/api/mcp` serves, or one an engine binds to a
 * run. External tools are judged by their own rule (a pin, a pinned peer).
 */
export function isGrantableAgentTool(name: string): boolean {
    return isKnownMcpTool(name) || isRunBoundTool(name);
}

/**
 * Which AUTONOMY class a tool call falls in — `read` (rung 1) or `propose`
 * (rung 2).
 *
 * Derived from list membership rather than imported from the registries,
 * because that is exactly what the registries do: `runReadTool` passes
 * `capabilityClass: 'read'` and `runProposeTool` passes `'propose'`, both as
 * literals over the whole list. So the list a name is in IS its class, and
 * `tests/guards/mcp-tools-use-shared-authz.test.ts` already pins each list
 * against the registry it mirrors.
 *
 * An unknown name answers `propose` — the higher rung. Callers use this to
 * decide whether an agent's tier could ever exercise a grant, and a name this
 * build does not recognise must not be waved through as the cheaper class.
 * `authorizeToolCall` remains the enforcement on every actual call; this is a
 * pre-check at the moment a grant is written, and a tool that declares its own
 * higher `autonomy` override is caught there rather than here.
 */
export function mcpToolCapabilityClass(name: string): 'read' | 'propose' {
    return MCP_READ_TOOL_NAMES.includes(name as (typeof MCP_READ_TOOL_NAMES)[number]) ||
        MODULE_READ_TOOL_NAME_LIST.includes(name) ||
        MODULE_PERSON_TOOL_NAME_LIST.includes(name) ||
        isRunBoundTool(name)
        ? 'read'
        : 'propose';
}

/**
 * The API-key scope each tool checks at `/api/mcp`, IN ADDITION to `mcp:read`
 * or `mcp:propose` (the tool's `resourceScope`, written `<resource>:<action>`).
 *
 * Here, as a copy, for the same reason the names are: the connect wizard on an
 * agent's page (#4155) mints a key carrying exactly the scopes its agent's
 * grants need, and a client component cannot import the registries.
 * `tests/unit/mcp-tool-key-scopes.test.ts` asserts this map equals every
 * registry definition's `resourceScope`, so the copy cannot drift: a key
 * minted from a stale map would be refused the tool it was minted for.
 */
export const MCP_TOOL_KEY_SCOPE: Readonly<
    Record<
        | (typeof MCP_READ_TOOL_NAMES)[number]
        | ModuleReadToolName
        | (typeof MCP_PROPOSE_TOOL_NAMES)[number]
        | ModuleProposeToolName,
        string
    >
> = {
    get_compliance_posture: 'controls:read',
    get_tenant_context: 'controls:read',
    list_risks: 'risks:read',
    list_controls: 'controls:read',
    search_controls: 'controls:read',
    find_coverage_gaps: 'frameworks:read',
    get_framework_status: 'frameworks:read',
    list_evidence_expiring: 'evidence:read',
    list_findings: 'findings:read',
    list_tasks: 'tasks:read',
    get_discovered_agent: 'admin:agent_registry_view',
    get_harness_register: 'admin:harness_ingest',
    get_agent_recertification_evidence: 'access_reviews:read',
    list_audit_workpapers: 'audits:workpaper_view',
    search_knowledge: 'policies:read',
    crm_get_sales_metrics: 'crm:read',
    crm_list_sales_metric_records: 'crm:read',
    crm_list_deals: 'crm:read',
    pm_get_setup: 'pm:read',
    pm_list_projects: 'pm:read',
    pm_list_milestones: 'pm:read',
    pm_list_custom_fields: 'pm:read',
    pm_list_cycles: 'pm:read',
    pm_search: 'pm:read',
    pm_find_related: 'pm_work_items:read',
    pm_list_work_items: 'pm_work_items:read',
    pm_get_work_item: 'pm_work_items:read',
    pm_list_work_item_comments: 'pm_work_items:read',
    pm_list_delegated_work: 'pm_work_items:read',
    pm_get_delegated_work: 'pm_work_items:read',
    pm_report_delegated_work: 'pm_work_items:read',
    propose_risks: 'risks:read',
    propose_controls: 'controls:read',
    draft_policy: 'policies:read',
    propose_finding: 'findings:read',
    propose_process_map: 'processes:read',
    crm_propose_task: 'crm:read',
    erp_list_unmatched_bank_transactions: 'erp_accounting:read',
    erp_suggest_bank_matches: 'erp_accounting:read',
    erp_propose_bank_match: 'erp_accounting:read',
    pm_propose_work_item: 'pm_work_items:read',
    pm_propose_work_item_change: 'pm_work_items:read',
    pm_propose_assignment: 'pm_work_items:read',
    pm_propose_comment: 'pm_work_items:read',
    pm_propose_plan: 'pm_work_items:read',
    pm_propose_answer: 'pm_work_items:read',
    pm_propose_schedule_change: 'pm_work_items:read',
};

/**
 * The scope every granted external tool (`mcp__<connection>__<tool>`) checks:
 * `admin:external_tools`, which also carries the permission the call needs
 * (#4485). A copy of `EXTERNAL_TOOL_RESOURCE_SCOPE`, held equal by the same test.
 */
export const EXTERNAL_TOOL_KEY_SCOPE = 'admin:external_tools';
