/**
 * Structured tool results: the `outputSchema` each of our tools declares, and
 * the `structuredContent` it returns (#6116).
 *
 * A client that reads `structuredContent` validates it against the tool's
 * `outputSchema` instead of parsing prose. The text block stays, unchanged, for
 * clients that predate structured results.
 *
 * Four rules:
 *
 *   - **The structured result is the text result.** `structuredResultOf` builds
 *     it from the same redacted value, through the same JSON serialisation, so
 *     it can never carry something the text did not (a `Date` becomes the same
 *     ISO string in both). The engines read only the text, which is what their
 *     scans see; `structuredContent` goes only to a direct `/api/mcp` caller,
 *     who already receives the text.
 *   - **It is always an object.** MCP's `structuredContent` is a JSON object,
 *     and five tools return a list, so a list is sent as `{ items: [...] }`.
 *   - **A schema describes the top level, and requires only what is always
 *     there.** Redaction deletes whole sections a principal may not see
 *     (`dashboard-redaction.ts`), and a section that can be deleted is never
 *     required. Nested shapes stay open: they follow the usecases, and a
 *     schema that pinned them would drift silently with every usecase change.
 *   - **A result that does not match its schema is not sent as structured.**
 *     `conformsToOutputSchema` checks it first. A mismatch is a bug in this
 *     file or a usecase, so it is logged as an error; the call still answers
 *     with its text. The specification asks for a conforming result whenever a
 *     schema is declared, and never one that does not conform.
 *
 * External tools declare nothing here: their results are their server's, and
 * this build does not describe them.
 */

/** A JSON Schema object, as far as this module writes or reads one. */
export type OutputSchema = {
    readonly type: 'object';
    readonly properties: Readonly<Record<string, PropertySchema>>;
    readonly required?: readonly string[];
    readonly description?: string;
};

type PropertySchema = {
    readonly type?: JsonType | readonly JsonType[];
    readonly items?: { readonly type: JsonType };
    readonly description?: string;
};

type JsonType = 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'null';

/** A tool that returns a list: sent as `{ items: [...] }`. */
function listOf(what: string): OutputSchema {
    return {
        type: 'object',
        properties: { items: { type: 'array', items: { type: 'object' }, description: what } },
        required: ['items'],
    };
}

const DASHBOARD_SECTION: PropertySchema = {
    type: 'object',
    description: 'Absent when the caller may not see this domain.',
};

/**
 * Every read tool this build defines, by name. A read tool with no entry here
 * fails `tests/unit/mcp-structured-content.test.ts`.
 */
export const READ_TOOL_OUTPUT_SCHEMAS: Readonly<Record<string, OutputSchema>> = {
    get_compliance_posture: {
        type: 'object',
        properties: {
            stats: { type: 'object', description: 'Headline counts; a domain the caller may not see is left out.' },
            controlCoverage: { type: 'object' },
            riskBySeverity: DASHBOARD_SECTION,
            riskByStatus: DASHBOARD_SECTION,
            evidenceExpiry: DASHBOARD_SECTION,
            policySummary: DASHBOARD_SECTION,
            taskSummary: DASHBOARD_SECTION,
            vendorSummary: DASHBOARD_SECTION,
            computedAt: { type: 'string', description: 'ISO 8601 time the figures were computed.' },
        },
        required: ['computedAt'],
    },
    get_tenant_context: {
        type: 'object',
        properties: {
            stats: { type: 'object', description: 'Headline counts; a domain the caller may not see is left out.' },
            recentActivity: { type: 'array', items: { type: 'object' } },
        },
        required: ['recentActivity'],
    },
    list_risks: listOf('Risks, newest first.'),
    list_controls: listOf('Controls.'),
    search_controls: {
        type: 'object',
        properties: {
            query: { type: 'string' },
            controls: { type: 'array', items: { type: 'object' } },
        },
        required: ['query', 'controls'],
    },
    find_coverage_gaps: {
        type: 'object',
        properties: {
            framework: { type: 'object' },
            summary: { type: 'object', description: 'total, mapped, unmapped and coveragePercent.' },
            unmappedRequirements: { type: 'array', items: { type: 'object' } },
            unmappedTruncated: { type: 'boolean' },
        },
        required: ['framework', 'summary', 'unmappedRequirements', 'unmappedTruncated'],
    },
    get_framework_status: {
        type: 'object',
        description: 'With no frameworkKey, the installable frameworks; with one, its coverage by section.',
        properties: {
            frameworks: { type: 'array', items: { type: 'object' } },
            framework: { type: 'object' },
            summary: { type: 'object' },
            bySection: { type: 'array', items: { type: 'object' } },
        },
    },
    list_evidence_expiring: listOf('Evidence expiring within the window.'),
    list_findings: listOf('Open findings.'),
    list_tasks: listOf('Tasks.'),
    get_discovered_agent: {
        type: 'object',
        properties: {
            discoveredAgentId: { type: 'string' },
            discoveredId: { type: 'string' },
            discoveredVia: { type: 'array', items: { type: 'string' } },
            registeredAgentId: { type: ['string', 'null'] },
            firstSeenAt: { type: 'string' },
            lastSeenAt: { type: 'string' },
        },
        required: ['discoveredAgentId', 'discoveredId'],
    },
    get_harness_register: {
        type: 'object',
        properties: {
            asOf: { type: 'string' },
            agents: { type: 'array', items: { type: 'object' } },
            truncated: { type: 'boolean' },
        },
        required: ['asOf', 'agents', 'truncated'],
    },
    get_agent_recertification_evidence: {
        type: 'object',
        properties: {
            accessReviewId: { type: 'string' },
            page: { type: 'integer' },
            pageSize: { type: 'integer' },
            total: { type: 'integer' },
            window: { type: 'object' },
            subjects: { type: 'array', items: { type: 'object' } },
        },
        required: ['accessReviewId', 'page', 'pageSize', 'total', 'subjects'],
    },
    list_audit_workpapers: {
        type: 'object',
        properties: {
            periodLabel: { type: 'string' },
            workpapers: { type: 'array', items: { type: 'object' } },
            truncated: { type: 'boolean' },
        },
        required: ['periodLabel', 'workpapers', 'truncated'],
    },
    search_knowledge: {
        type: 'object',
        description: 'available: false, with a reason, when the knowledge store cannot be searched.',
        properties: {
            available: { type: 'boolean' },
            embeddingModel: { type: 'string' },
            hits: { type: 'array', items: { type: 'object' } },
            droppedStale: { type: 'integer' },
            reason: { type: 'string' },
            detail: { type: 'string' },
        },
        required: ['available'],
    },
};

/** What a propose call answers, for every propose tool (`PROPOSE_RESULT_FIELDS`). */
export const PROPOSE_OUTPUT_SCHEMA: OutputSchema = {
    type: 'object',
    properties: {
        proposed: { type: 'integer', description: 'Items queued for a person to decide.' },
        quarantined: { type: 'integer', description: 'Items the content guard held back.' },
        kind: { type: 'string' },
        proposalIds: { type: 'array', items: { type: 'string' } },
        quarantinedProposalIds: { type: 'array', items: { type: 'string' } },
        message: { type: 'string' },
    },
    required: ['proposed', 'quarantined', 'kind', 'proposalIds', 'quarantinedProposalIds', 'message'],
};

/** The same for a tool whose items an agent may be let make at once (Islestone module 6.3e, `PROPOSE_MADE_FIELDS`). */
export const PROPOSE_OR_MAKE_OUTPUT_SCHEMA: OutputSchema = {
    ...PROPOSE_OUTPUT_SCHEMA,
    properties: {
        ...PROPOSE_OUTPUT_SCHEMA.properties,
        made: { type: 'integer', description: 'Items made at once, without an approval. Absent when there are none.' },
        madeProposalIds: { type: 'array', items: { type: 'string' } },
    },
};

/** The structured form of a tool's result: the text's own JSON, a list as `{ items }`. */
export function structuredResultOf(value: unknown): Record<string, unknown> | null {
    const json: unknown = JSON.parse(JSON.stringify(value ?? null));
    if (Array.isArray(json)) return { items: json };
    if (json && typeof json === 'object') return json as Record<string, unknown>;
    return null;
}

function typeOfJson(value: unknown): JsonType {
    if (value === null) return 'null';
    if (Array.isArray(value)) return 'array';
    if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
    return typeof value as JsonType;
}

function hasType(value: unknown, type: JsonType): boolean {
    const actual = typeOfJson(value);
    return actual === type || (type === 'number' && actual === 'integer');
}

/** Does `value` satisfy `schema`, at the depth this module's schemas describe? */
export function conformsToOutputSchema(value: Record<string, unknown>, schema: OutputSchema): boolean {
    for (const key of schema.required ?? []) {
        if (!(key in value)) return false;
    }
    for (const [key, prop] of Object.entries(schema.properties)) {
        if (!(key in value) || prop.type === undefined) continue;
        const types = typeof prop.type === 'string' ? [prop.type] : prop.type;
        if (!types.some((t) => hasType(value[key], t))) return false;
        const items = prop.items;
        if (items && Array.isArray(value[key])) {
            if (!(value[key] as unknown[]).every((v) => hasType(v, items.type))) return false;
        }
    }
    return true;
}
