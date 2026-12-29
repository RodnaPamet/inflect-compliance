/**
 * The names a reviewer reads for a proposal's KIND and for each FIELD its diff
 * lists, as message keys under the `agents` namespace.
 *
 * The queue showed both as stored codes: `RISK`, `EXTERNAL_WRITE`, and field
 * names such as `treatmentNotes` or `compensatingControlId`. A field's stored
 * name is a developer's identifier; the reviewer approving the change is being
 * asked about the record's Treatment notes.
 *
 * ── THE FIELD LIST IS CLOSED, AND A TEST HOLDS IT SO ──────────────────────────
 *
 * A stored payload is the PARSED output of the kind's schema
 * (`createAgentProposal` writes `schema.safeParse(...).data`), so its keys are
 * exactly the schemas' keys: the create and update schemas of the four record
 * kinds, the external-write payload and the proposed process map. `tests/unit/agent-proposal-labels.test.ts`
 * reads those schemas and fails when one gains a key this list does not name,
 * or when this list names one no schema has.
 *
 * A name that is not on the list — a row written before a schema lost a field —
 * is shown as stored rather than as a missing-message path, which is the honest
 * rendering of a field nobody has named.
 *
 * IMPORTS ONLY THE LEAF MODULE-PROPOSAL CATALOGUE, so the client diff panel can
 * read it.
 */
import { moduleProposalActionId } from '@/lib/agentic/module-proposal-catalogue';

/** `AgentProposalKind`, mirrored; the label test compares it with the enum. */
export const PROPOSAL_KINDS = [
    'RISK',
    'CONTROL',
    'POLICY',
    'FINDING',
    'EXTERNAL_WRITE',
    'PROCESS_MAP',
    'MODULE',
    'EVIDENCE',
] as const;

/** Every key a stored proposal payload can carry. */
export const PROPOSAL_FIELD_NAMES = [
    // Risk
    'title',
    'description',
    'category',
    'threat',
    'vulnerability',
    'impact',
    'likelihood',
    'residualLikelihood',
    'residualImpact',
    'scoreJustification',
    'treatment',
    'treatmentOwner',
    'treatmentNotes',
    'ownerUserId',
    'targetDate',
    'nextReviewAt',
    // Control
    'code',
    'annexId',
    'name',
    'status',
    'frequency',
    'evidenceSource',
    'automationKey',
    'automationType',
    'mitigationType',
    'objective',
    'successCriteria',
    'testingMethodology',
    'isCustom',
    'annualCost',
    'effectiveness',
    // Policy
    'reviewFrequencyDays',
    'language',
    'content',
    'contentType',
    'templateId',
    // Finding
    'auditId',
    'severity',
    'type',
    'rootCause',
    'correctiveAction',
    'analysis',
    'owner',
    'assigneeUserId',
    'controlId',
    'compensatingControlId',
    'riskIds',
    'dueDate',
    'sourceKind',
    'sourceRef',
    'verificationNotes',
    // External write
    'connectionId',
    'connectionName',
    'endpointUrl',
    'toolName',
    'advertisedToolName',
    'arguments',
    'priorState',
    // Process map (#5053). The diff carries only `name` and `description` as
    // fields and the graph as its preview, but a stored payload has all four.
    'nodes',
    'edges',
    // A CRM follow-up task proposal (P11.3c3): beside `title` and
    // `description`, the account and deal it is for and when it is due.
    'account',
    'deal',
    'due',
    // An ERP bank match proposal (P20.2b): the book, the transaction's id, the
    // open items it paid and the total. Nothing the bank said is a field.
    'book',
    'movementId',
    'openItems',
    'total',
    'currency',
    // A PM proposal (Islestone module 6.2b): a new work item, a change of one,
    // who it is assigned to, or a comment on it. `title`, `description`,
    // `type`, `status` and `dueDate` are above.
    'workItem',
    'project',
    'priority',
    'assignee',
    'parent',
    'labels',
    'startDate',
    'cycle',
    'milestone',
    'goal',
    'estimate',
    'waitingOn',
    'customFields',
    'comment',
    // A PM plan (7.1a): `title`, `project`, `milestones`' dates and `items`, the
    // days it was laid out on, and what the agent says beside it.
    'finishDate',
    'wishedStart',
    'wishedFinish',
    'milestones',
    'items',
    'estimateUnit',
    'assumptions',
    'openQuestions',
    'reliedOn',
    'warnings',
    // A PM answer (7.8a): beside its `workItem`, the text and what it rests on.
    'draft',
    'sources',
    // A PM schedule change (7.5b): beside its `project` and `milestones`, what was
    // asked for, what moves, what cannot be met or stays, and the project's end.
    'constraints',
    'moves',
    'unmet',
    'stays',
    'finish',
    'asOf',
    'restsOn',
    // A code run's file asked to become Evidence (code execution, Step 5):
    // beside `title` and `description`, the file, its run and its controls.
    'runId',
    'artefactId',
    'fileName',
    'byteSize',
    'sha256',
    'controlIds',
] as const;

const KINDS: ReadonlySet<string> = new Set(PROPOSAL_KINDS);
const FIELDS: ReadonlySet<string> = new Set(PROPOSAL_FIELD_NAMES);

/**
 * The `agents` message key naming a proposal kind, or null for a kind not on
 * the list. A MODULE proposal is named by its module's action
 * (`proposals.moduleAction.CRM_task`) when the row's module and action are
 * passed and known, and as a module record otherwise.
 */
export function proposalKindLabelKey(
    kind: string,
    moduleRef?: { sourceModule?: string | null; moduleAction?: string | null },
): string | null {
    if (kind === 'MODULE') {
        const id = moduleProposalActionId(moduleRef?.sourceModule, moduleRef?.moduleAction);
        if (id) return `proposals.moduleAction.${id}`;
    }
    return KINDS.has(kind) ? `proposals.kind.${kind}` : null;
}

/** The `agents` message key naming a payload field, or null for a field not on the list. */
export function proposalFieldLabelKey(field: string): string | null {
    return FIELDS.has(field) ? `proposals.field.${field}` : null;
}

/**
 * The priorities a PM proposal names, as stored. A reviewer reads the word the
 * work item's own page shows. No other proposal has a `priority`.
 */
export const PROPOSAL_PRIORITIES = ['URGENT', 'HIGH', 'MEDIUM', 'LOW'] as const;
const PRIORITIES: ReadonlySet<string | null> = new Set(PROPOSAL_PRIORITIES);

/** The `agents` message key naming a field's stored code, or null for a value shown as stored. */
export function proposalFieldValueKey(field: string, value: string | null): string | null {
    return field === 'priority' && PRIORITIES.has(value) ? `proposals.priority.${value}` : null;
}

/** The fields that hold a calendar day, stored as `2027-01-20`. */
const DAY_FIELDS: ReadonlySet<string> = new Set(['startDate', 'dueDate', 'finishDate', 'wishedStart', 'wishedFinish', 'asOf']);

/** Whether a field's stored value is a calendar day, which a reviewer reads as every other date on the page. */
export function isProposalDay(field: string, value: string | null): value is string {
    return DAY_FIELDS.has(field) && value !== null && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

/**
 * The English noun for a proposal kind, for sentences written on the server:
 * the propose tools' result message and the assistant's outcome line. A
 * `Record` over the kind list, so a kind added without a noun fails `tsc`;
 * an unknown stored kind reads as "item".
 */
const KIND_NOUN: Readonly<Record<(typeof PROPOSAL_KINDS)[number], string>> = {
    RISK: 'risk',
    CONTROL: 'control',
    POLICY: 'policy',
    FINDING: 'finding',
    EXTERNAL_WRITE: 'external write',
    PROCESS_MAP: 'process map',
    MODULE: 'module record',
    EVIDENCE: 'evidence file',
};

export function proposalKindNoun(kind: string): string {
    return KINDS.has(kind) ? KIND_NOUN[kind as (typeof PROPOSAL_KINDS)[number]] : 'item';
}
