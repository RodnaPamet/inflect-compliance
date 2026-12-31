/**
 * Agent proposal queue — the propose-not-commit core (Epic MCP Phase 3).
 *
 * An external agent (via the MCP server, `mcp:propose` scope) can PROPOSE a
 * risk/control/policy/finding. The proposal lands here as PENDING; a human
 * reviews it and, on approval, THE REAL create-usecase runs — never the agent.
 * This is the load-bearing safety property of the MCP effort: a hallucinating
 * or prompt-injected agent cannot create a live compliance record. What an
 * agent may make by itself, for a module that allows it, is asked and written in
 * `agent-proposal-automatic.ts`, never here.
 *
 * Boundary controls (AISVS C9/C10):
 *   - propose: validate the content against the SAME Zod create-schema the REST
 *     route uses (reject malformed at the boundary, never queue it) + sanitise
 *     all proposed free text (Epic D) before it enters the queue;
 *   - approve: a privileged HUMAN action (requires write permission) that runs
 *     the real `createRisk`/`createControl`/`createPolicy`/`createFinding`
 *     usecase — inheriting its own validation, sanitisation, cache
 *     invalidation, and creation audit event — then records the human+agent
 *     dual attribution.
 */
import { z } from 'zod';
import { SuggestionItemStatus, type Prisma } from '@prisma/client';

import { parseEnumListFilter } from '@/app-layer/domain/list-filter';

import { runInTenantContext, type PrismaTx } from '@/lib/db/rls-middleware';
import { assertCanRead, assertCanWrite } from '@/app-layer/policies/common';
import { AppError, badRequest, forbidden, notFound, staleData } from '@/lib/errors/types';
import { appendAuditEntry } from '@/lib/audit';
import { assertMayReadOversightSurface, readAgentOversightSettings } from './agent-oversight-settings';
import { logger } from '@/lib/observability/logger';
import {
    createAgenticNotification,
    resolveAgenticRecipients,
} from '../notifications/agentic';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { guardUntrustedInput, guardEgress, assertGuardAllowed } from '@/app-layer/ai/guard';
import { joinTexts, stringEdges } from '@/app-layer/ai/guard/own-texts';
import {
    guardAgentProposal,
    type AgentProposalGuardResult,
} from '@/app-layer/ai/guard/proposal-guard';
import {
    logAiDecision,
    recordDecisionOutcome,
    recordDecisionOutcomeForProposal,
} from '@/app-layer/ai/decision-log';
import { latchOnGuardBlock } from '@/lib/agentic/circuit-breaker-store';
import { NO_POLICY_CARD, narrowApprovalRung, type ApprovalRung } from '@/lib/agentic/policy-card';
import {
    resolveApprovalRequirement,
    type ApprovalPinState,
    type ApprovalRequirement,
    type ApprovalTierInputs,
} from '@/lib/agentic/approval-tiering';
import { isProposalExpired, proposalExpiresAt } from '@/lib/agentic/proposal-expiry';
import { reviewIdFromDissentOriginRef } from '@/lib/agentic/workpaper-review-sampling';
import { isAgentRetiredDbRefusal } from '@/lib/agentic/agent-retirement';
import {
    CreateRiskSchema,
    CreateControlSchema,
    CreatePolicySchema,
    ProposedFindingSchema,
    UpdateRiskSchema,
    UpdateControlSchema,
    UpdateFindingSchema,
} from '@/lib/schemas';
import { createRisk, updateRisk } from '@/app-layer/usecases/risk';
import { createControl, updateControl } from '@/app-layer/usecases/control/mutations';
import { createPolicy } from '@/app-layer/usecases/policy';
import { createFinding, updateFinding } from '@/app-layer/usecases/finding';
import { buildProposalDiff, moduleProposalsShown } from '@/app-layer/usecases/agent-proposal-diff';
import { ExternalWriteProposalPayloadSchema } from '@/lib/agentic/external-write-proposal';
import { openApprovedExternalWrite } from '@/app-layer/usecases/external-write-approval';
import { isDiffReviewable } from '@/lib/agentic/proposal-diff';
import { MODULE_PROPOSALS_IMPLEMENTED, PROCESS_MAP_PROPOSALS_IMPLEMENTED } from '@/lib/agentic/proposal-kind-rollout';
import { ProposedEvidenceSchema } from '@/lib/agentic/code-execution/proposed-evidence';
import {
    applyApprovedEvidence,
    assertEvidenceProposalComposedByAPerson,
    assertEvidenceProposalsAvailable,
    assertMayApproveEvidenceProposal,
    prepareEvidenceApproval,
    type PreparedEvidence,
} from '@/app-layer/usecases/evidence-proposal';
import { moduleProposalKeys } from '@/lib/agentic/module-proposal-catalogue';
import { isOfferedProposal, MODULE_PROPOSALS_KEY, moduleProposalAction, type RegisteredProposalAction } from '@/lib/modules/agent-proposals';
import { modulesReadableBy, type GrantedModuleId } from '@/lib/modules/gate';
import { recordScopesOf } from '@/lib/modules/record-scopes';
import { assertHoldsRecordKind } from '@/lib/server/module-policy-surface.server';
import {
    ProposedProcessMapSchema,
    canonicaliseProposedProcessMap,
} from '@/lib/agentic/process-map-proposal';
import {
    prepareProcessMapApproval,
    type PreparedProcessMap,
} from '@/lib/processes/proposed-map-read';
import {
    applyApprovedProcessMap,
    assertMayApproveProcessMap,
} from '@/app-layer/usecases/process-map-proposal';
import {
    assertMayApproveModuleProposal,
    assertMayApproveRecordProposal,
} from '@/app-layer/usecases/proposal-kind-approval';
import { isPersonContext } from '@/app-layer/request-context-kind';
import type { RequestContext } from '@/app-layer/types';
import { isAboutClosed, withoutClosedProposals } from '@/app-layer/usecases/module-record-visibility';
import { runsWithPersonalDataBeyond } from '@/app-layer/services/personal-run-text';
import { overtakenProposals } from '@/app-layer/usecases/module-proposal-overtaken';
import { settleDeferralForProposal } from '@/app-layer/usecases/workflow-run-deferrals';
import { AGENTIC_SUBJECT } from '@/lib/notifications/agentic-bodies';
import { hasPermission } from '@/lib/security/permission-key';

/**
 * The reason both PROCESS_MAP refusals carry in `details.reason` (#5053), so the
 * review queue words the refusal rather than showing the server's sentence.
 */
export const PROCESS_MAP_PROPOSALS_NOT_AVAILABLE = 'PROCESS_MAP_PROPOSALS_NOT_AVAILABLE';

/**
 * The reasons a MODULE proposal is refused with (Inflect Business P11.3c3), so
 * the review queue words each one.
 */
export const MODULE_PROPOSALS_NOT_AVAILABLE = 'MODULE_PROPOSALS_NOT_AVAILABLE';
export const MODULE_PROPOSAL_NOT_HELD = 'MODULE_PROPOSAL_NOT_HELD';
export const MODULE_PROPOSAL_NOT_EDITABLE = 'MODULE_PROPOSAL_NOT_EDITABLE';
export const MODULE_PROPOSAL_UNREADABLE = 'MODULE_PROPOSAL_UNREADABLE';
export { MODULE_PROPOSAL_APPROVER_NEEDS_KEY } from '@/app-layer/usecases/proposal-kind-approval';

/**
 * The modules whose proposals a context may read, and propose for: the ones the
 * workspace holds and the person may read (`modulesReadableBy`), less any whose
 * proposals take a key the person lacks (`MODULE_PROPOSALS_KEY`). PM names
 * one: holding the module says nothing about a person's role in it.
 */
function modulesProposableBy(held: RequestContext['heldModules'], permissions: RequestContext['appPermissions']): GrantedModuleId[] {
    return modulesReadableBy(held, permissions).filter((id) => {
        const key = MODULE_PROPOSALS_KEY[id];
        return key === null || hasPermission(permissions, key);
    });
}

/**
 * Which proposal rows a context may read: every legacy row (no module), and a
 * module's rows only where the workspace holds the module and the person may
 * read it (`modulesProposableBy`). The review surfaces add it to every query of
 * the queue, so a person without CRM never sees, counts, approves or rejects a
 * CRM proposal, however they ask, nor a person with no role in PM a PM one. It
 * is a filter and not a row policy on purpose: the platform's own passes over
 * the table (expiry, the retirement cascade, the breaker counts) act on every
 * row whatever the acting person reads.
 *
 * Of a module's rows, those about records it has closed to this person are left
 * out too, and whatever a run about such records proposed (Islestone module 8.4c;
 * `./module-record-visibility.ts`). While nothing is closed that adds nothing.
 */
export async function visibleProposalWhere(ctx: RequestContext, db: PrismaTx): Promise<Prisma.AgentProposalWhereInput> {
    return {
        OR: [
            { sourceModule: null },
            { sourceModule: { in: modulesProposableBy(ctx.heldModules, ctx.appPermissions) } },
        ],
        ...(await withoutClosedProposals(db, ctx)),
    };
}

/** The module action a stored MODULE row names, or a refusal naming why it cannot be acted on. */
function moduleActionOfRow(row: { sourceModule: string | null; moduleAction: string | null }): RegisteredProposalAction {
    const action = moduleProposalAction(row.sourceModule, row.moduleAction);
    if (!action) {
        throw badRequest('This release cannot read that module proposal.', { reason: MODULE_PROPOSAL_UNREADABLE });
    }
    return action;
}

/**
 * A stored MODULE row as its action reads it: the action, and the payload
 * through the module's own schema. A row this release cannot read is refused
 * before anything is decided about it.
 */
export function readModuleProposal(row: { sourceModule: string | null; moduleAction: string | null; payloadJson: string }): {
    action: RegisteredProposalAction;
    stored: Record<string, unknown>;
} {
    const action = moduleActionOfRow(row);
    let storedJson: unknown;
    try {
        storedJson = JSON.parse(row.payloadJson);
    } catch {
        storedJson = undefined;
    }
    const stored = action.storedSchema.safeParse(storedJson);
    if (!stored.success) {
        throw badRequest('This release cannot read that module proposal.', { reason: MODULE_PROPOSAL_UNREADABLE });
    }
    return { action, stored: stored.data };
}

/**
 * Mirrors the `AgentProposalKind` Prisma enum.
 *
 * `EXTERNAL_WRITE` names no entity of ours. It is a write to somebody else's
 * system, queued by the external-write ladder's `PROPOSE_ONLY` rung (#2861), and
 * approving one dispatches an MCP call rather than creating a row. It therefore
 * has no entry in `SCHEMA_BY_KIND`, no internal record for the diff builder to
 * resolve, and no `createdEntityId` at approval time.
 *
 * Widening this union is deliberate rather than incidental: it makes the
 * COMPILER perform the audit. Every lookup keyed on this type — `SCHEMA_BY_KIND`
 * first — stops type-checking until the new member is handled, which is the
 * mechanism the identity ladder's "a rung inherits nothing by falling through"
 * rule asks for, enforced rather than remembered.
 *
 * `PROCESS_MAP` (#5053) is CREATE-only and names no target: approving one
 * creates a new DRAFT map in Document mode. Its payload is validated against
 * `ProposedProcessMapSchema` and stored in canonical form, and approval
 * re-reads it through `prepareProcessMapApproval`. The kind reached the
 * database in two deploys; while `PROCESS_MAP_PROPOSALS_IMPLEMENTED` is false,
 * `createAgentProposal` and `approveAgentProposal` both refuse it, with
 * `details.reason` = `PROCESS_MAP_PROPOSALS_NOT_AVAILABLE`.
 *
 * `MODULE` (Inflect Business P11.3c3; U25) is a record of an Inflect Business
 * module, proposed through the module's own propose tool. The row names the
 * module and its action (`sourceModule`, `moduleAction`); the payload is the
 * action's own (`src/lib/modules/agent-proposals.ts`), read when proposed as
 * the proposer may see it, and approving runs the module's usecase as the
 * approver. CREATE-only, no target, never edited at approval. It too reached
 * the database in two deploys, behind `MODULE_PROPOSALS_IMPLEMENTED`.
 *
 * `EVIDENCE` (agent code execution, Step 5) is one of a code run's files,
 * asked by a PERSON on the run page to become Evidence. No propose tool queues
 * it. The payload names the file by artefact id and SHA-256
 * (`ProposedEvidenceSchema`); approving re-reads the bytes and uploads them as
 * Evidence in the approver's name (`evidence-proposal.ts`). CREATE-only, never
 * edited at approval, and reaching the database in two deploys behind
 * `EVIDENCE_PROPOSALS_IMPLEMENTED`.
 */
export type AgentProposalKind =
    | 'RISK'
    | 'CONTROL'
    | 'POLICY'
    | 'FINDING'
    | 'EXTERNAL_WRITE'
    | 'PROCESS_MAP'
    | 'MODULE'
    | 'EVIDENCE';

/**
 * WHAT a proposal would do. Mirrors the `AgentProposalOperation` enum.
 *
 * Stored on the row rather than inferred from the payload, because the review
 * UI's whole job depends on this answer: a CREATE is rendered as full content,
 * an UPDATE as a field-level before/after against a base read at review time.
 * Guessing it from payload shape ("it has an id, so probably an update") would
 * put a guess in front of the human-oversight gate.
 */
export type AgentProposalOperation = 'CREATE' | 'UPDATE';

/** The create-schema each proposal kind validates against at the boundary. */
const SCHEMA_BY_KIND = {
    RISK: CreateRiskSchema,
    CONTROL: CreateControlSchema,
    POLICY: CreatePolicySchema,
    FINDING: ProposedFindingSchema,
} as const;

/**
 * The PARTIAL-update schema each kind validates an UPDATE proposal against.
 *
 * POLICY is deliberately ABSENT, and the omission is the feature. There is no
 * `UpdatePolicySchema` in the contract: policy content moves through versions
 * and approvals (`createPolicyVersion`, `updatePolicyMetadata`), which is a
 * different shape from "merge these fields", and a policy edit approved as a
 * flat field merge would bypass the version chain that makes policy history
 * auditable. So `propose an update to a policy` is refused at the boundary
 * rather than approximated - see `assertUpdateProposalIsWellFormed`.
 *
 * A kind added here without a matching arm in `applyProposedUpdate` fails to
 * compile, because that switch is exhaustive over this table's keys.
 */
const UPDATE_SCHEMA_BY_KIND = {
    RISK: UpdateRiskSchema,
    CONTROL: UpdateControlSchema,
    FINDING: UpdateFindingSchema,
} as const;

export type UpdatableProposalKind = keyof typeof UPDATE_SCHEMA_BY_KIND;

/** Kinds an UPDATE proposal may name. Exported so the UI and tests read the same list. */
export const UPDATABLE_PROPOSAL_KINDS = Object.keys(
    UPDATE_SCHEMA_BY_KIND,
) as UpdatableProposalKind[];

/** Recursively sanitise every string in a validated payload (Epic D boundary). */
function sanitizeDeep(value: unknown): unknown {
    if (typeof value === 'string') return sanitizePlainText(value);
    if (Array.isArray(value)) return value.map(sanitizeDeep);
    if (value && typeof value === 'object') {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value)) out[k] = sanitizeDeep(v);
        return out;
    }
    return value;
}

export interface ProposeInput {
    kind: AgentProposalKind;
    /**
     * CREATE (default) or UPDATE. An UPDATE additionally requires
     * `targetEntityId`, and the pair is checked here AND by a database CHECK
     * (`AgentProposal_update_requires_target`) - an update naming no target
     * cannot be diffed, so it must not be storable.
     */
    operation?: AgentProposalOperation;
    /** The id of the record an UPDATE would change. Must be null for a CREATE. */
    targetEntityId?: string | null;
    payload: unknown;
    rationale?: string | null;
    proposedBySessionRef?: string | null;
    /**
     * The PERSON who composed this request on `/agents/compose`, when that is
     * where it came from. Only `external-write-compose.ts` passes it, and it is
     * what `approveAgentProposal` refuses while the tenant requires a second
     * approver for composed requests (`agent-oversight-settings.ts`).
     */
    composedByUserId?: string | null;
    /**
     * WHICH VERSION of the proposing agent's policy card was in force.
     * `NO_POLICY_CARD` (0, from `@/lib/agentic/policy-card-pin`) when none
     * was — a human-started assistant proposal, or an agent with no card.
     *
     * REQUIRED, and deliberately not optional-with-a-fallback. A caller that
     * may omit it is a caller that will, and the row it omits from is
     * indistinguishable from one written before the column existed. Every
     * caller has the answer cheaply: the MCP propose path holds the invocation
     * the boundary already authorized (`pinFromCard`), and the assistant path
     * has no agent at all (`resolvePolicyCardPin` returns the sentinel without
     * a query). Making it required puts the decision at the call site, where a
     * reader can see which of the two it is.
     */
    policyCardVersion: number;
    /**
     * WHICH STEP OF WHICH RUN produced this, when one did.
     *
     * ONE OBJECT rather than two optional fields, because the database refuses
     * the half-state: `AgentProposal_step_requires_run` CHECKs that a step
     * ordinal naming no run is unstorable. Two independent optionals make that
     * combination expressible in TypeScript and rejected only at the insert;
     * a single object makes it unrepresentable.
     *
     * OPTIONAL — and this is the opposite of `policyCardVersion` directly
     * above, which argues at length against optional-with-a-fallback. The two
     * differ on whether absence is an ANSWER.
     *
     * A card version always has one: `NO_POLICY_CARD` (0) is the real, storable
     * statement "there was no card", so a caller omitting the field is a caller
     * withholding an answer it had. A run has no such sentinel. The propose
     * tools are callable directly by an agent that is not executing a workflow,
     * and such a proposal genuinely has no step — the column's own schema
     * comment says so: "NULL IS A REAL ANSWER… reading NULL as 'unknown run'
     * would invent a run that never existed."
     *
     * So `undefined` here means "made outside a run", which is a fact, not an
     * omission — and the one caller that HAS a run passes it.
     */
    origin?: { runId: string; stepSeq: number };
    /**
     * For kind `MODULE` only, and required there: the module and the action
     * the payload is (`src/lib/modules/agent-proposals.ts`). Stored on the row,
     * where a CHECK holds it to the kind.
     */
    moduleAction?: { module: GrantedModuleId; action: string };
    /**
     * The product's assistant queues this. The row then names the person whose
     * own session it is (`askedByUserId`, Islestone module 6.4c). It takes no
     * id: a caller cannot say that somebody else asked, and for a context that
     * is a key's, an agent's or a job's the row names nobody.
     */
    askedInAssistant?: true;
}

export interface ProposalResult {
    id: string;
    kind: AgentProposalKind;
    /** CREATE or UPDATE - see `AgentProposalOperation`. */
    operation: AgentProposalOperation;
    /** `PENDING` when queued for review, `QUARANTINED` when the guard refused it. */
    status: string;
    /** The agentic output-guard verdict written on the row. */
    guardVerdict: AgentProposalGuardResult['verdict'];
}

/**
 * The refusal every review path shares. A QUARANTINED proposal is TERMINAL: the
 * queue does not list it, approval refuses it, and rejection has nothing left to
 * do. The refusal lives HERE, at the usecase, and not only in the list filter —
 * a filter hides a row from one surface, and every other caller (a direct
 * approve by id, a future bulk action, a script) walks straight past it.
 *
 * Writes exactly one hash-chained `AUTHZ_DENIED` row, then throws a 403 whose
 * body names the CONDITION and nothing else — no permission key, no rule ids,
 * no fragment of the payload.
 */
async function refuseQuarantined(
    ctx: RequestContext,
    proposal: { id: string; status: string; guardVerdict: string; guardRuleIds: string[] },
    attemptedAction: 'approve' | 'reject',
): Promise<never> {
    await appendAuditEntry({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        actorType: ctx.apiKeyId ? 'API_KEY' : 'USER',
        entity: 'AgentProposal',
        entityId: proposal.id,
        action: 'AUTHZ_DENIED',
        requestId: ctx.requestId,
        detailsJson: {
            // `access` is the canonical security-event category, matching
            // `auditPermissionDenied` in the permission middleware.
            category: 'access',
            event: 'authz_denied',
            reason: 'agent_proposal_quarantined',
            attemptedAction,
            guardVerdict: proposal.guardVerdict,
            // Rule IDS only — they carry no user content, and they are the
            // thing a responder needs. They go in the TRAIL, never the 403.
            ruleIds: proposal.guardRuleIds,
        },
        metadataJson: {
            role: ctx.role,
            apiKeyId: ctx.apiKeyId ?? null,
            guardVerdict: proposal.guardVerdict,
        },
    }).catch(() => undefined);

    throw forbidden('agent_proposal_quarantined');
}

/**
 * HOW MANY DISTINCT HUMANS must sign this proposal — the same answer for the
 * seam that writes the row and the seam that reads it back.
 *
 * ONE function, called from both, because the composition lives in
 * `approval-tiering.ts` and a second copy of it would be the four-verbatim-copies
 * failure the identity write-ladder already cost this repo. The DATABASE holds a
 * third reading of the same number (the four-eyes trigger reads
 * `AgentProposal.requiredApprovals`), and it reads the PINNED integer rather
 * than re-deriving the ladder in plpgsql for exactly that reason.
 *
 * The card version read here is the PINNED one, never the one in force today.
 * That distinction is the whole point of the pin: "what was this agent allowed
 * to do when it proposed" and "what is it allowed to do now" differ precisely
 * when somebody has edited the card, which is the case a review exists to find.
 */
export async function resolveRequirementForRow(
    ctx: RequestContext,
    row: ApprovalPinnedRow,
): Promise<ApprovalRequirement> {
    return resolveApprovalRequirement(await runInTenantContext(ctx, (db) => approvalInputsOf(db, ctx, row)));
}

/** What a proposal's row says of the rules it was made under. */
export interface ApprovalPinnedRow {
    agentId: string | null;
    policyCardVersion: number | null;
    proposedViaKeyId: string | null;
}

/** What the approval ladder is composed from, for a row or for what an agent would propose under a card's version. */
export async function approvalInputsOf(db: PrismaTx, ctx: RequestContext, row: ApprovalPinnedRow): Promise<ApprovalTierInputs> {
    const agent = row.agentId
        ? await db.registeredAgent.findFirst({
              where: { id: row.agentId, tenantId: ctx.tenantId },
              select: { riskTier: true, autonomyLevel: true },
          })
        : null;

    // The three states of `policyCardVersion`, kept apart. See
    // `policy-card-pin.ts`: NULL is "we do not know", 0 is "asked, and the
    // answer was none", >= 1 is a real version. Collapsing them is how a
    // governance gap becomes a bypass.
    const pinState: ApprovalPinState =
        row.policyCardVersion === null
            ? 'UNPINNED'
            : row.policyCardVersion === NO_POLICY_CARD
              ? 'NO_CARD'
              : 'PINNED';

    let pinnedRung: ApprovalRung | null = null;
    if (pinState === 'PINNED' && row.agentId) {
        const card = await db.agentPolicyCard.findFirst({
            where: { tenantId: ctx.tenantId, agentId: row.agentId },
            select: { id: true },
        });
        const version = card
            ? await db.agentPolicyCardVersion.findFirst({
                  where: {
                      tenantId: ctx.tenantId,
                      cardId: card.id,
                      version: row.policyCardVersion ?? NO_POLICY_CARD,
                  },
                  select: { approvalRung: true },
              })
            : null;
        // A pin naming a version that cannot be read is a BROKEN policy, not
        // an absent one — `null` here, which the resolver reads as the
        // strictest rung. Same call `loadPolicyCardInForce` makes when a
        // card's head points at a version row that is not there.
        pinnedRung = version ? narrowApprovalRung(version.approvalRung) : null;
    }

    return {
        agent,
        agentNamed: row.agentId !== null,
        pinState,
        pinnedRung,
        viaApiKey: row.proposedViaKeyId !== null,
    };
}

/**
 * What a reviewer is told when a proposal's window has closed. Exported so the
 * tests pin the sentence the route sends rather than a copy of it.
 */
export const EXPIRED_REFUSAL_MESSAGE =
    'This proposal\'s review window has closed, so it can no longer be approved ' +
    'or rejected. It is kept as the record that nobody decided it in time.';

/**
 * The refusal every review path shares for a CLOSED WINDOW.
 *
 * A 403 + `AUTHZ_DENIED` rather than a 400, and that is a claim about what kind
 * of thing an expired proposal is. `Proposal is already REJECTED` is a 400
 * about sequencing — the caller asked for a transition that does not exist from
 * here. This is about AUTHORITY: the interval in which a human's consent could
 * bind has closed, so there is no authority left to exercise, and an attempt to
 * exercise it anyway is exactly the automation-bias signal worth keeping. It
 * writes a row for the same reason the quarantine refusal does.
 *
 * The 403 body names the CONDITION and nothing else — no permission key, no
 * deadline, no fragment of the payload. It names it in a SENTENCE the reviewer
 * can act on, with the code in `details.reason`: the page shows the message,
 * and showing a bare `agent_proposal_expired` told a reviewer nothing about why
 * the click failed or that no click would ever succeed.
 *
 * REJECTION IS REFUSED TOO, not only approval. An expired proposal is the
 * record of something nobody agreed to; letting a reviewer move it to REJECTED
 * would overwrite "nobody decided" with "somebody decided no", which is a
 * different and false fact, and it would do so in the one direction that makes
 * the queue look better than it was. "Dispose of it" and "improve the record"
 * must not be the same click.
 */
async function refuseExpired(
    ctx: RequestContext,
    proposal: { id: string; status: string; expiresAt: Date | null },
    attemptedAction: 'approve' | 'reject',
): Promise<never> {
    await appendAuditEntry({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        actorType: ctx.apiKeyId ? 'API_KEY' : 'USER',
        entity: 'AgentProposal',
        entityId: proposal.id,
        action: 'AUTHZ_DENIED',
        requestId: ctx.requestId,
        detailsJson: {
            category: 'access',
            event: 'authz_denied',
            reason: 'agent_proposal_expired',
            attemptedAction,
            // The deadline and the status the row was in — both structural
            // facts about the queue, neither of them content.
            storedStatus: proposal.status,
            expiredAt: proposal.expiresAt ? proposal.expiresAt.toISOString() : null,
        },
        metadataJson: {
            role: ctx.role,
            apiKeyId: ctx.apiKeyId ?? null,
            storedStatus: proposal.status,
        },
    }).catch(() => undefined);

    throw forbidden(EXPIRED_REFUSAL_MESSAGE, { reason: 'agent_proposal_expired' });
}

/**
 * WHOSE DISSENT RAISED THIS PROPOSAL, when one did (#3677, owner decision
 * 2026-10-19): internal audit's dissent from a sampled workpaper queues a
 * finding proposal, and the person who dissented never decides it — approve,
 * approve with edits, or reject. Somebody else does, through this same queue.
 *
 * Keyed off the origin ref the raise writes (`proposedBySessionRef`, a plain
 * column) and the review it names, never off who CREATED the proposal: a
 * dissent's proposal is raised under the reviewer's session on the answer path
 * and under a system context when the sweep heals a failed raise, and the bar
 * must hold for both. The review row is the authority on who dissented — it is
 * write-once and never deleted.
 *
 * `null` means the proposal is not a dissent's. `reviewerUserId: null` means the
 * ref names a review this tenant does not hold (only a forged ref or a lost row
 * can do that): nobody can be shown not to be its author, so nobody decides it.
 */
type DissentAuthor = { reviewId: string; reviewerUserId: string | null };

function dissentAuthorRefusal(
    ctx: RequestContext,
    author: DissentAuthor | null,
): 'DISSENT_AUTHOR_MAY_NOT_DECIDE' | 'DISSENT_AUTHOR_UNKNOWN' | null {
    if (!author) return null;
    if (author.reviewerUserId === null) return 'DISSENT_AUTHOR_UNKNOWN';
    return author.reviewerUserId === ctx.userId ? 'DISSENT_AUTHOR_MAY_NOT_DECIDE' : null;
}

/** The dissent authors of many proposals, in one read. Keyed by proposal id. */
async function dissentAuthorsOf(
    ctx: RequestContext,
    proposals: ReadonlyArray<{ id: string; proposedBySessionRef: string | null }>,
): Promise<Map<string, DissentAuthor>> {
    const reviewIdOf = new Map<string, string>();
    for (const p of proposals) {
        const reviewId = reviewIdFromDissentOriginRef(p.proposedBySessionRef);
        if (reviewId) reviewIdOf.set(p.id, reviewId);
    }
    if (reviewIdOf.size === 0) return new Map();
    const reviewIds = [...new Set(reviewIdOf.values())];
    const reviews = await runInTenantContext(ctx, (db) =>
        db.auditWorkpaperSampleReview.findMany({
            where: { tenantId: ctx.tenantId, id: { in: reviewIds } },
            select: { id: true, reviewedByUserId: true },
            take: reviewIds.length,
        }),
    );
    const reviewerOf = new Map(reviews.map((r) => [r.id, r.reviewedByUserId]));
    return new Map(
        [...reviewIdOf].map(([proposalId, reviewId]) => [
            proposalId,
            { reviewId, reviewerUserId: reviewerOf.get(reviewId) ?? null },
        ]),
    );
}

/**
 * The refusal every DECIDING path shares for a dissent's own author. Same shape
 * as `refuseQuarantined`: one hash-chained `AUTHZ_DENIED` row, then a 403 whose
 * `details.reason` names the condition.
 */
interface DissentAuthorDenial {
    refusal: 'DISSENT_AUTHOR_MAY_NOT_DECIDE' | 'DISSENT_AUTHOR_UNKNOWN';
    attemptedAction: 'approve' | 'reject';
}

async function refuseDissentAuthor(
    ctx: RequestContext,
    proposal: { id: string; kind: string },
    author: DissentAuthor,
    denial: DissentAuthorDenial,
): Promise<never> {
    await appendAuditEntry({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        actorType: ctx.apiKeyId ? 'API_KEY' : 'USER',
        entity: 'AgentProposal',
        entityId: proposal.id,
        action: 'AUTHZ_DENIED',
        requestId: ctx.requestId,
        // Codes and ids only: both values of `denial` are closed unions.
        detailsJson: {
            category: 'access',
            event: 'authz_denied',
            reason: 'agent_proposal_dissent_author',
            refusal: denial.refusal,
            attemptedAction: denial.attemptedAction,
            kind: proposal.kind,
            workpaperReviewId: author.reviewId,
        },
        metadataJson: { role: ctx.role, apiKeyId: ctx.apiKeyId ?? null, refusal: denial.refusal },
    }).catch(() => undefined);

    throw forbidden(
        denial.refusal === 'DISSENT_AUTHOR_MAY_NOT_DECIDE'
            ? 'You raised this finding proposal by dissenting from a sampled workpaper. Somebody else decides it.'
            : 'This proposal names a workpaper review this workspace does not hold, so nobody can be shown not to have raised it.',
        { reason: denial.refusal },
    );
}

/**
 * Refuse the person who composed this request, while the tenant requires a
 * second approver for composed requests (#4895). A proposal with no recorded
 * composer — every agent's, and every composed one written before the column
 * existed — is never refused here.
 */
async function assertNotComposer(
    ctx: RequestContext,
    proposal: { id: string; kind: string; composedByUserId: string | null },
): Promise<void> {
    if (!proposal.composedByUserId || proposal.composedByUserId !== ctx.userId) return;
    const settings = await readAgentOversightSettings(ctx);
    if (!settings.composeNeedsSecondApprover) return;
    await appendAuditEntry({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        actorType: ctx.apiKeyId ? 'API_KEY' : 'USER',
        entity: 'AgentProposal',
        entityId: proposal.id,
        action: 'AUTHZ_DENIED',
        requestId: ctx.requestId,
        detailsJson: {
            category: 'access',
            event: 'authz_denied',
            reason: 'agent_proposal_composer',
            refusal: 'COMPOSER_MAY_NOT_APPROVE',
            attemptedAction: 'approve',
            kind: proposal.kind,
        },
        metadataJson: { role: ctx.role, apiKeyId: ctx.apiKeyId ?? null, refusal: 'COMPOSER_MAY_NOT_APPROVE' },
    }).catch(() => undefined);
    throw forbidden('You composed this request, so somebody else approves it.', {
        reason: 'COMPOSER_MAY_NOT_APPROVE',
    });
}

/**
 * ═══ A DECISION IS A PERSON'S. A CREDENTIAL IS NOT A PERSON. ═══
 *
 * Every deciding path asks this: an approval, an approval with edits, a
 * rejection and a bulk rejection, for every kind of proposal.
 *
 * `ctx.userId` on an API-key request is the key's CREATOR, not somebody who
 * looked at this proposal — `api-key-auth.ts` mints the context with `userId:
 * apiKey.createdById` — and an agent or a job carries somebody's id the same
 * way. An approval counted from one would let a machine supply one of the two
 * people a four-eyes proposal requires. A rejection taken from one is final,
 * settles the run waiting on it, and reads in the trail as that person's own
 * act.
 *
 * Refused rather than recorded-and-not-counted, because a review queue that
 * accepts machine decisions at all is a queue where the automation is doing
 * the overseeing. If a machine-approval path is ever wanted for single-
 * approver proposals, persist `viaApiKeyId` on the row and count only the
 * NULLs — do not relax this into "count it but flag it".
 *
 * The jobs that settle a proposal nobody decided (the expiry sweep, an agent's
 * retirement) write EXPIRED themselves and come through none of these paths.
 */
async function assertPersonDecides(
    ctx: RequestContext,
    refused: {
        entityId: string;
        attemptedAction: 'approve' | 'reject' | 'bulk_reject';
        /** How many proposals the call named, for a bulk one. */
        proposalCount?: number;
        approvalsRequired?: number;
    },
): Promise<void> {
    if (isPersonContext(ctx) && ctx.actorType !== 'SYSTEM') return;
    await appendAuditEntry({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        actorType: ctx.apiKeyId ? 'API_KEY' : (ctx.actorType ?? 'USER'),
        entity: 'AgentProposal',
        entityId: refused.entityId,
        action: 'AUTHZ_DENIED',
        requestId: ctx.requestId,
        detailsJson: {
            category: 'access',
            event: 'authz_denied',
            reason: 'agent_proposal_human_review_required',
            attemptedAction: refused.attemptedAction,
            proposalCount: refused.proposalCount ?? null,
            approvalsRequired: refused.approvalsRequired ?? null,
        },
        metadataJson: { role: ctx.role, apiKeyId: ctx.apiKeyId ?? null, agentId: ctx.agentId ?? null },
    }).catch(() => undefined);
    throw forbidden('agent_proposal_human_review_required');
}

/** Refuse the dissent's own author, for a single-proposal decision. */
async function assertNotDissentAuthor(
    ctx: RequestContext,
    proposal: { id: string; kind: string; proposedBySessionRef: string | null },
    attemptedAction: 'approve' | 'reject',
): Promise<void> {
    const author = (await dissentAuthorsOf(ctx, [proposal])).get(proposal.id) ?? null;
    const refusal = dissentAuthorRefusal(ctx, author);
    if (author && refusal) await refuseDissentAuthor(ctx, proposal, author, { refusal, attemptedAction });
}

/**
 * The approval rung the PINNED policy-card version declared, or `null` when no
 * card governed this proposal.
 *
 * Reads the version the caller pinned, NOT the version in force right now.
 * `policy-card-pin.ts` states the distinction and it applies here for the same
 * reason: the window's length is part of the terms the proposal was made under,
 * so it must come from the same row every other pinned fact comes from. Reading
 * the CURRENT card would make the deadline depend on a card edit that happened
 * after the proposal was written.
 *
 * A version this build cannot find — a card deleted between authorization and
 * this line, or a pin of `NO_POLICY_CARD` — resolves to `null`, which
 * `proposalWindowDays` maps to the SHORTEST window. Fail-closed here means less
 * time, never more.
 */
async function pinnedApprovalRung(
    db: PrismaTx,
    ctx: RequestContext,
    policyCardVersion: number,
): Promise<ApprovalRung | null> {
    if (!ctx.agentId || policyCardVersion < 1) return null;
    const row = await db.agentPolicyCardVersion.findFirst({
        where: {
            tenantId: ctx.tenantId,
            version: policyCardVersion,
            card: { agentId: ctx.agentId, tenantId: ctx.tenantId },
        },
        select: { approvalRung: true },
    });
    return row ? narrowApprovalRung(row.approvalRung) : null;
}

/**
 * The STRUCTURAL half of an UPDATE proposal's well-formedness - the two checks
 * that must hold even for a row the guard is about to quarantine, because a
 * quarantined row is still a row and the database CHECK
 * (`AgentProposal_update_requires_target`) applies to it too.
 *
 *   1. the kind must be updatable at all (POLICY is not - see
 *      `UPDATE_SCHEMA_BY_KIND`);
 *   2. a target id must be present.
 */
function requireStorableUpdateTarget(
    kind: AgentProposalKind,
    targetEntityId: string | null | undefined,
): string {
    if (!(kind in UPDATE_SCHEMA_BY_KIND)) {
        throw badRequest(
            `Cannot propose an update to a ${kind}: only ${UPDATABLE_PROPOSAL_KINDS.join(', ')} support partial updates`,
        );
    }
    if (!targetEntityId) {
        throw badRequest('An UPDATE proposal must name the record it would change (targetEntityId)');
    }
    // RETURNED rather than asserted, so every caller holds a `string` the
    // compiler can see. An `asserts` signature would narrow only at the call
    // site and widen again at the next branch, which is how the later
    // `as string` casts this replaces got there.
    return targetEntityId;
}

/**
 * The SEMANTIC half: the target must EXIST right now, in this tenant.
 *
 * Enforced at PROPOSE time, not only at approve time, because a proposal that
 * can never be reviewed is worse than a rejected one - it sits in the queue
 * looking actionable and consumes the reviewer attention this whole gate
 * depends on. Checked by asking the diff builder for a diff and requiring it to
 * be REVIEWABLE, the same predicate the approve control is gated on, so nothing
 * can be queued in a state the review UI would have to refuse.
 *
 * It is a point-in-time check and makes no promise about approve time - the
 * target can still be deleted afterwards. That is handled where it has to be:
 * the diff resolves to TARGET_MISSING at review, and `approveAgentProposal`
 * refuses. This check exists to keep the queue clean, not to be that guarantee.
 */
async function assertUpdateTargetIsDiffable(
    ctx: RequestContext,
    input: { kind: AgentProposalKind; targetEntityId: string; payloadJson: string },
): Promise<void> {
    const diff = await buildProposalDiff(ctx, {
        id: 'unsaved',
        kind: input.kind,
        operation: 'UPDATE',
        payloadJson: input.payloadJson,
        targetEntityId: input.targetEntityId,
    });
    if (!isDiffReviewable(diff)) {
        // The status names WHY, and it carries no proposal content - it is one
        // of five fixed tokens. Safe to return to the proposing agent.
        throw badRequest(`Cannot propose an update that cannot be diffed: ${diff.status}`);
    }
}

/**
 * Step 1 of `createAgentProposal`: the payload parsed against the schema its
 * kind and operation take, or a `badRequest` naming the kind. Exported so a
 * caller queueing a BATCH can check every item before it queues any (#5304):
 * `runProposeTool` used to find a malformed third item only after the first two
 * were PENDING, and the agent, seeing a failed call with no ids, resent all
 * three. `createAgentProposal` still runs this itself for every item; the
 * batch's early pass refuses nothing this would not.
 */
export function parseProposalPayload(
    kind: AgentProposalKind,
    operation: AgentProposalOperation,
    payload: unknown,
    /** For kind `MODULE`: the module action whose item schema the payload is checked against. */
    moduleAction?: { module: string; action: string } | null,
): unknown {
    if (kind === 'MODULE') {
        const action = moduleProposalAction(moduleAction?.module, moduleAction?.action);
        if (!action) throw badRequest(`Unknown proposal kind: ${kind}`);
        const item = action.itemSchema.safeParse(payload);
        if (!item.success) throw badRequest(`Proposed ${action.itemNoun} is invalid: ${item.error.message}`);
        return item.data;
    }
    const schema =
        kind === 'EXTERNAL_WRITE'
            ? ExternalWriteProposalPayloadSchema
            : kind === 'PROCESS_MAP'
              ? ProposedProcessMapSchema
              : kind === 'EVIDENCE'
                ? ProposedEvidenceSchema
              : operation === 'UPDATE'
                ? UPDATE_SCHEMA_BY_KIND[kind as UpdatableProposalKind]
                : SCHEMA_BY_KIND[kind as keyof typeof SCHEMA_BY_KIND];
    if (!schema) throw badRequest(`Unknown proposal kind: ${kind}`);

    const parsed = schema.safeParse(payload);
    if (!parsed.success) {
        throw badRequest(`Proposed ${kind} is invalid: ${parsed.error.message}`);
    }
    return parsed.data;
}

/**
 * Everything `createAgentProposal` decides about one item BEFORE it writes:
 * the payload parsed and sanitised, both content guards run (their audit rows
 * written as ever) and their verdicts applied. Held by `PreparedAgentProposal`.
 */
interface PreparedProposalState {
    readonly tenantId: string;
    readonly input: ProposeInput;
    readonly operation: AgentProposalOperation;
    readonly targetEntityId: string | null;
    readonly sanitized: unknown;
    readonly rationale: string | null;
    readonly guard: AgentProposalGuardResult;
    /** The module action of a MODULE proposal, written on its row; `null` for every other kind. */
    readonly moduleAction: { readonly module: GrantedModuleId; readonly action: string } | null;
}

/**
 * One item checked and guarded, not yet written (#5304).
 *
 * A BATCH prepares every item before it queues any, so a content-guard refusal
 * on its third item no longer leaves the first two PENDING: the agent saw a
 * failed call with no ids, resent all three, and reviewers got the first two
 * twice. Each item is still guarded exactly once, here, so no guard audit row
 * is written twice.
 *
 * Opaque, and issued only by `prepareAgentProposal`: `createAgentProposal`
 * accepts one only if this module issued it (the `ISSUED` map, not the shape),
 * and only once. An object that merely looks prepared is not a way around the
 * guards.
 */
export interface PreparedAgentProposal {
    readonly kind: AgentProposalKind;
    /** The agentic output guard quarantined it: it will be written QUARANTINED. */
    readonly quarantined: boolean;
}

const ISSUED = new WeakMap<object, { readonly state: PreparedProposalState; written: boolean }>();

function isPreparedAgentProposal(
    value: ProposeInput | PreparedAgentProposal,
): value is PreparedAgentProposal {
    return ISSUED.has(value);
}

/**
 * Validate, sanitise and guard one proposal without writing it (#5304). Throws
 * exactly what `createAgentProposal` would throw for the same input, before any
 * row is written. Pass the result to `createAgentProposal` to write it.
 */
export async function prepareAgentProposal(
    ctx: RequestContext,
    input: ProposeInput,
): Promise<PreparedAgentProposal> {
    const state = await prepareProposalState(ctx, input);
    const handle: PreparedAgentProposal = {
        kind: state.input.kind,
        quarantined: state.guard.quarantined,
    };
    ISSUED.set(handle, { state, written: false });
    return handle;
}

async function prepareProposalState(
    ctx: RequestContext,
    input: ProposeInput,
): Promise<PreparedProposalState> {
    // The queue is every workspace's; a GRC record is not. A workspace that
    // reaches no GRC page is proposed none (Inflect Business P02.1b).
    await assertHoldsRecordKind(ctx, input.kind);
    // ═══ PROCESS_MAP: THE BRAKE, THEN CREATE-ONLY (#5053) ═══
    //
    // At the VERY TOP, before the operation is resolved: an UPDATE-shaped
    // PROCESS_MAP would otherwise be refused by `requireStorableUpdateTarget`
    // with a different sentence. While `PROCESS_MAP_PROPOSALS_IMPLEMENTED` is
    // false every shape gets the brake's refusal; this usecase is the only
    // `agentProposal.create` site, so the brake is what makes a release write
    // nothing of the kind.
    if (input.kind === 'PROCESS_MAP' && !PROCESS_MAP_PROPOSALS_IMPLEMENTED) {
        throw badRequest(
            'PROCESS_MAP_PROPOSALS_NOT_AVAILABLE: this release reads process-map proposals but does not accept them',
            { reason: PROCESS_MAP_PROPOSALS_NOT_AVAILABLE },
        );
    }
    if (input.kind === 'PROCESS_MAP' && (input.operation ?? 'CREATE') !== 'CREATE') {
        // A proposed map is always a NEW draft map. An edit to an existing map
        // is a canvas change somebody makes, with its version and snapshots.
        throw badRequest(
            'A PROCESS_MAP proposal is CREATE-shaped: it proposes a new draft map and names no existing one.',
        );
    }
    // ═══ EVIDENCE: THE BRAKE, THEN CREATE-ONLY, THEN A PERSON (Step 5) ═══
    //
    // Same placement and reasoning as PROCESS_MAP's above. A code run's file
    // is asked for by a person on the run page; no propose tool reaches this,
    // and a context on a key or as an agent is refused whatever path it took.
    if (input.kind === 'EVIDENCE') {
        assertEvidenceProposalsAvailable('propose');
        if ((input.operation ?? 'CREATE') !== 'CREATE' || input.targetEntityId) {
            throw badRequest('An EVIDENCE proposal is CREATE-shaped: it asks for new evidence and names no existing record.');
        }
        assertEvidenceProposalComposedByAPerson(ctx, input.composedByUserId);
    }
    // ═══ MODULE: THE BRAKE, THEN CREATE-ONLY, THEN THE MODULE (P11.3c3) ═══
    //
    // Same placement and reasoning as PROCESS_MAP's above. A module proposal is
    // a new record of the module, proposed only in a workspace that holds the
    // module and by a context that may read it; the module's own `prepare`
    // then reads what the item names, as the proposer may see it.
    let moduleAction: RegisteredProposalAction | null = null;
    if (input.kind === 'MODULE') {
        if (!MODULE_PROPOSALS_IMPLEMENTED) {
            throw badRequest(
                'MODULE_PROPOSALS_NOT_AVAILABLE: this release reads module proposals but does not accept them',
                { reason: MODULE_PROPOSALS_NOT_AVAILABLE },
            );
        }
        if ((input.operation ?? 'CREATE') !== 'CREATE' || input.targetEntityId) {
            throw badRequest('A MODULE proposal is CREATE-shaped: it proposes a new record and names no existing one.');
        }
        moduleAction = moduleProposalAction(input.moduleAction?.module, input.moduleAction?.action);
        if (!moduleAction) throw badRequest(`Unknown proposal kind: ${input.kind}`);
        // An action this release only reads is proposed by nobody, whatever path the call took.
        if (!isOfferedProposal(moduleAction)) {
            throw badRequest(
                'MODULE_PROPOSALS_NOT_AVAILABLE: this release reads module proposals but does not accept them',
                { reason: MODULE_PROPOSALS_NOT_AVAILABLE },
            );
        }
        if (!modulesProposableBy(ctx.heldModules, ctx.appPermissions).includes(moduleAction.module)) {
            throw forbidden('This workspace does not offer that module to you.', { reason: MODULE_PROPOSAL_NOT_HELD });
        }
    } else if (input.moduleAction) {
        throw badRequest('Only a MODULE proposal names a module action.');
    }
    const operation: AgentProposalOperation = input.operation ?? 'CREATE';
    if (input.kind === 'EXTERNAL_WRITE' && operation !== 'CREATE') {
        // MEASURED, not stylistic. `buildProposalDiff` resolves an UPDATE's
        // `targetEntityId` against one of OUR tables; an external write names a
        // record in somebody else's, so an UPDATE-shaped row answers
        // TARGET_MISSING and can never be approved at all. `CREATE` here means
        // "there is no internal record to diff against", which is exactly true —
        // the before and after are both in the payload.
        throw badRequest(
            'An EXTERNAL_WRITE proposal is CREATE-shaped: its prior state travels in the '
                + 'payload, because there is no record of ours to diff it against.',
        );
    }
    // Resolves to a `string` for an UPDATE (refusing POLICY and a missing id
    // first) and to `null` for a CREATE. Runs before anything else so the two
    // errors a proposing agent can actually act on come back first.
    const targetEntityId =
        operation === 'UPDATE'
            ? requireStorableUpdateTarget(input.kind, input.targetEntityId)
            : null;
    if (operation !== 'UPDATE' && input.targetEntityId) {
        // A CREATE that names a target is not a harmless extra field: it is a
        // caller that believes it is proposing an edit. Approving it would
        // silently create a SECOND record beside the one it meant to change.
        throw badRequest('A CREATE proposal must not name a targetEntityId');
    }

    // 1. Validate against the SAME schema the equivalent REST route uses - the
    // create-schema for a create, the PARTIAL update-schema for an update. The
    // two differ in more than optionality: the update schemas accept explicit
    // `null` on nullable columns ("clear this"), which a create schema rejects,
    // and a proposal is exactly the place that distinction has to survive.
    //
    // EXTERNAL_WRITE validates against its own payload shape rather than one of
    // our entity schemas, because its subject is a record in a system we do not
    // hold. Everything BELOW this line is shared unchanged — the sanitiser, both
    // guards, the policy-card pin, the approval tiering, the expiry window and
    // the audit — which is the whole reason this kind reuses this usecase
    // instead of growing a second one beside it.
    //
    // PROCESS_MAP validates against its own strict shape, for the same reason:
    // a whole map is not one of our create bodies (#5053).
    let payload = parseProposalPayload(input.kind, operation, input.payload, input.moduleAction);
    if (moduleAction) {
        // What the item names, read and checked as the proposer may see it,
        // with the names the reviewer is shown (never a row the proposer
        // cannot read). Throws the module's own refusal.
        payload = await moduleAction.prepare(ctx, payload, input.askedInAssistant ? { askedInAssistant: true } : {});
    }

    // 2. Sanitise ALL proposed free text at the boundary (Epic D).
    let sanitized = sanitizeDeep(payload);
    if (moduleAction) {
        // Re-parsed after sanitising, as a map is: sanitising can empty a title.
        const stored = moduleAction.storedSchema.safeParse(sanitized);
        if (!stored.success) {
            throw badRequest(`Proposed ${moduleAction.itemNoun} is invalid: ${stored.error.message}`);
        }
        sanitized = stored.data;
    }
    if (input.kind === 'EVIDENCE') {
        // Re-parsed after sanitising, as a map is: sanitising can empty a title.
        const reparsed = ProposedEvidenceSchema.safeParse(sanitized);
        if (!reparsed.success) {
            throw badRequest(`Proposed EVIDENCE is invalid: ${reparsed.error.message}`);
        }
        sanitized = reparsed.data;
    }
    if (input.kind === 'PROCESS_MAP') {
        // Re-parsed AFTER sanitising, because sanitising can empty a label
        // (`<b></b>`), and then stored in CANONICAL form: step keys re-minted
        // `n1..nN`, so no key the agent chose is ever stored (#5053).
        const reparsed = ProposedProcessMapSchema.safeParse(sanitized);
        if (!reparsed.success) {
            throw badRequest(`Proposed PROCESS_MAP is invalid: ${reparsed.error.message}`);
        }
        sanitized = canonicaliseProposedProcessMap(reparsed.data);
    }
    // A module action whose agent reads data the queue's readers may not keeps
    // no rationale: it is free text written from that data.
    const rationale = input.rationale && !moduleAction?.withholdsRationale ? sanitizePlainText(input.rationale) : null;

    // 2b. AI Guard — external-agent output is the highest-risk untrusted
    // content entering IC. Scan the proposed content for prompt-injection and
    // for secret / exfil material. A strict-mode malicious verdict or a secret
    // leak is blocked; a flag forces the (already-required) human review. The
    // proposal is propose-not-commit regardless, so nothing is ever committed
    // straight from the agent.
    const proposed = joinTexts([rationale ?? '', JSON.stringify(sanitized)], stringEdges);
    const inputOutcome = await guardUntrustedInput(ctx, proposed.text, {
        edges: proposed.edges,
        source: `agent-proposal:${input.kind}`,
    });
    const egressOutcome = await guardEgress(ctx, { payload: sanitized, rationale }, {
        source: `agent-proposal:${input.kind}:egress`,
    });

    // 2c. The AGENTIC OUTPUT GUARD — the decision the two calls above could not
    // make. `guardUntrustedInput` resolves enforcement through the tenant's
    // `aiGuardMode`, whose DEFAULT is `balanced`, where a MALICIOUS input
    // verdict resolves to `flag` — and `flag` does not throw. So before this,
    // a proposal whose own text tripped a high-severity injection rule was
    // written as an ordinary PENDING row and reached the reviewer looking
    // exactly like a clean one.
    //
    // `guardAgentProposal` is pure and reads the SCAN instead of the tenant's
    // appetite: an external agent's output is third-party content by
    // construction, and third-party content that reads as an instruction is an
    // injection whatever the tenant has configured for its model calls. The
    // content's provenance comes back on the result and is recorded below; it
    // is not a term in the verdict, because a proposal has no way to be
    // anything but third-party. See `ai/guard/proposal-guard.ts`.
    const guard = guardAgentProposal({ kind: input.kind, payload: sanitized, rationale });

    // A quarantine is strictly stronger than either outcome above (both fire on
    // the same malicious verdicts), so the throwing assertions apply only to the
    // rows that are about to be QUEUED. A quarantined proposal is written
    // instead of thrown, deliberately: the row is the only durable evidence that
    // the attempt happened, and an operator triaging an injection needs to see
    // what was tried, not an error somebody's agent swallowed.
    if (!guard.quarantined) {
        assertGuardAllowed(inputOutcome);
        assertGuardAllowed(egressOutcome);
        // Only for a row that is about to JOIN THE QUEUE. A quarantined
        // proposal is written as evidence of the attempt and is never
        // reviewable, so refusing it for naming a deleted record would delete
        // the evidence instead of the proposal.
        if (targetEntityId) {
            await assertUpdateTargetIsDiffable(ctx, {
                kind: input.kind,
                targetEntityId,
                payloadJson: JSON.stringify(sanitized),
            });
        }
    }

    return {
        tenantId: ctx.tenantId,
        input,
        operation,
        targetEntityId,
        sanitized,
        rationale,
        guard,
        moduleAction: moduleAction ? { module: moduleAction.module, action: moduleAction.action } : null,
    };
}

/**
 * Let the module write down, with the proposal, which work of the agent it belongs
 * to (`ModuleProposalAction.queued`). Not asked for a person's own proposal, for an
 * agent's in the assistant, nor for one made in a run the module did not ask for:
 * the module has no record of those.
 */
async function toldAsQueued(
    db: PrismaTx,
    ctx: RequestContext,
    { moduleAction, input, sanitized, rationale, guard }: PreparedProposalState,
    proposalId: string,
): Promise<(() => Promise<void>) | undefined> {
    const action = moduleAction && moduleProposalAction(moduleAction.module, moduleAction.action);
    const { agentId } = ctx;
    if (!action?.queued || !agentId) return undefined;
    const stored = sanitized as Record<string, unknown>;
    const runId = input.origin?.runId ?? null;
    if (runId === null) {
        if (!ctx.apiKeyId) return undefined;
        return action.queued(db, ctx, stored, { proposalId, by: { agentId, runRequestId: null }, runSubjectId: null, rationale: null });
    }
    const request = await db.moduleAgentRun.findFirst({
        where: { tenantId: ctx.tenantId, runId, agentId, module: action.module },
        select: { id: true, subjectId: true },
    });
    if (!request) return undefined;
    const mayShow = rationale !== null && !guard.quarantined && !(await runsWithPersonalDataBeyond(db, ctx.tenantId, [runId], action.module)).has(runId);
    return action.queued(db, ctx, stored, { proposalId, by: { agentId, runRequestId: request.id }, runSubjectId: request.subjectId, rationale: mayShow ? rationale : null });
}

/**
 * Create a PENDING proposal from an agent. Validates the payload against the
 * kind's create-schema, sanitises all free text, and writes ONE AgentProposal
 * row. Does NOT create the real entity. Attributed to the API key.
 *
 * Takes either the input, or an item `prepareAgentProposal` already checked
 * and guarded (a batch prepares every item before it queues any, #5304). A
 * prepared item is written once: a second write of the same one is refused.
 */
export async function createAgentProposal(
    ctx: RequestContext,
    request: ProposeInput | PreparedAgentProposal,
): Promise<ProposalResult> {
    let state: PreparedProposalState;
    if (isPreparedAgentProposal(request)) {
        const issued = ISSUED.get(request);
        if (!issued || issued.written || issued.state.tenantId !== ctx.tenantId) {
            throw badRequest('A prepared proposal is written once, in the tenant that prepared it.');
        }
        issued.written = true;
        state = issued.state;
    } else {
        state = await prepareProposalState(ctx, request);
    }
    const { input, operation, targetEntityId, sanitized, rationale, guard } = state;

    // 2d. HOW MANY HUMANS WILL HAVE TO SIGN THIS — resolved once, here, and
    // PINNED onto the row. The composition (strictest of the pinned card rung,
    // the scored risk tier and the registered autonomy) lives in
    // `approval-tiering.ts`; nothing downstream recomputes it, because the card
    // and the tier can both move between the proposal and the review, and the
    // question a reviewer is answering is what was required when the work was
    // proposed.
    const requirement = await resolveRequirementForRow(ctx, {
        agentId: ctx.agentId ?? null,
        policyCardVersion: input.policyCardVersion,
        proposedViaKeyId: ctx.apiKeyId ?? null,
    });

    // 3. Persist the proposal (RLS-scoped). NOT the real entity — and, when the
    // guard quarantined it, not a queued one either.
    const { row: proposal, told } = await runInTenantContext(ctx, async (db) => {
        // The REVIEW WINDOW, pinned now. Its LENGTH comes from the approval
        // rung of the card version this call was authorized under — two humans
        // to find is a longer window than one — and its START is this instant
        // and nothing else. See `proposal-expiry.ts` for why the clock never
        // restarts on partial progress: a window that can be extended by a
        // first approver can be held open forever by one person, which turns
        // the rung demanding the MOST scrutiny into the one with no deadline.
        const expiresAt = proposalExpiresAt(
            new Date(),
            await pinnedApprovalRung(db, ctx, input.policyCardVersion),
        );

        const place = state.moduleAction && (await (await recordScopesOf(state.moduleAction.module))?.placeOf(db, ctx, sanitized as Record<string, unknown>));

        const row = await db.agentProposal.create({
            data: {
                tenantId: ctx.tenantId,
                kind: input.kind,
                // WHAT this would do, and to WHICH row. Stored, never inferred:
                // the review UI decides between "full proposed content" and
                // "field-level before/after against a base" on this column, and
                // a reviewer shown the wrong one of those is being asked to
                // consent to something nobody rendered.
                operation,
                targetEntityId,
                // WHICH module record a MODULE proposal is (P11.3c3). Both
                // NULL for every other kind; a CHECK holds the pair to the
                // kind and a trigger keeps it once written.
                sourceModule: state.moduleAction?.module ?? null,
                moduleAction: state.moduleAction?.action ?? null,
                // WHERE the module keeps what it is about, asked of the module
                // here and kept by it when the record moves (Islestone 8.4c).
                moduleRecordId: place?.recordId ?? null,
                moduleScopeId: place?.moduleScopeId ?? null,
                status: guard.quarantined ? 'QUARANTINED' : 'PENDING',
                payloadJson: JSON.stringify(sanitized),
                rationale,
                // Written on a QUARANTINED row too. That row is already
                // terminal and can never be approved, so the deadline changes
                // nothing about it — but a column that is populated only on the
                // rows that reached the queue would make "no window recorded"
                // mean two things again, which is the ambiguity the nullable
                // column's own doc comment exists to remove.
                expiresAt,
                // The verdict is a fact about the ROW, not a re-derivable
                // opinion: the rule table moves, and a refusal that has to be
                // recomputed at review time is a refusal that can evaporate
                // under a later pattern edit.
                guardVerdict: guard.verdict,
                guardRuleIds: guard.ruleIds,
                guardInputDigest: guard.inputDigest,
                guardProvenance: guard.provenance,
                proposedViaKeyId: ctx.apiKeyId ?? null,
                proposedBySessionRef: input.proposedBySessionRef ?? null,
                composedByUserId: input.composedByUserId ?? null,
                askedByUserId: input.askedInAssistant && isPersonContext(ctx) ? ctx.userId : null,
                // WHICH registered agent proposed this. Resolved at the MCP
                // entry gate from the credential's binding; `null` means the
                // credential names no agent, which only a tenant with the
                // registration gate OFF can still produce. Written explicitly
                // rather than omitted so the row's attribution is a decision
                // this seam made, not a column nobody thought about — the
                // `local/require-agent-attribution` lint rule enforces that.
                agentId: ctx.agentId ?? null,
                // …and under WHICH VERSION of that agent's declared policy the
                // call that produced this proposal was authorized. Write-once
                // at the database: a trigger refuses any UPDATE that changes a
                // pin already set, so approving or rejecting this proposal
                // later cannot rewrite what the rules were when it was made.
                policyCardVersion: input.policyCardVersion,
                // …and WHICH STEP OF WHICH RUN produced it, when one did.
                //
                // Both written from the same object or both NULL — never one
                // of the two. `AgentProposal_step_requires_run` CHECKs exactly
                // that at the database, and `origin` is one object so the
                // half-state is not expressible here either.
                //
                // NULL is the real answer for a propose tool called outside a
                // workflow, which is a supported path rather than a gap.
                runId: input.origin?.runId ?? null,
                stepSeq: input.origin?.stepSeq ?? null,
                // …and HOW MANY HUMANS have to sign it. Written here rather
                // than derived at review time so a card edit or a re-score
                // between now and then cannot change what this proposal was
                // queued under. The four-eyes database trigger reads this
                // column, so it is also the reason the rule needs no second
                // implementation in plpgsql.
                requiredApprovals: requirement.requiredApprovals,
            },
            select: { id: true, kind: true, status: true, operation: true },
        }).catch((err: unknown) => {
            // The agent was RETIRED while this call was in flight (#3698). The
            // trigger `agent_proposal_agent_not_retired` refuses a PENDING row
            // for a retired agent, and it waits on retirement's row lock, so
            // the race resolves one way or the other: committed before the
            // retirement (and then expired by its cascade) or refused here. A
            // QUARANTINED row is not refused — it is evidence of an attempt.
            // Anything that is not that refusal is rethrown untouched.
            if (isAgentRetiredDbRefusal(err)) {
                throw forbidden('This agent was retired; it can no longer queue proposals.');
            }
            throw err;
        });

        // The AI-FEATURE record, for the agentic path. Same three properties
        // `AiDecisionLog` has carried for the AI features since the Art 12
        // work — an input DIGEST (never the prompt or the payload), a BOUNDED
        // summary, and the guard verdict — written in the same transaction as
        // the row it describes.
        //
        // `sanitizedInput` is the exact object `guardAgentProposal` hashed, so
        // `AiDecisionLog.inputDigest` and `AgentProposal.guardInputDigest` are
        // the same string and the two records join. `logAiDecision` hashes it
        // and discards it; nothing of the content is persisted here.
        //
        // The digest joins CONTENT, though, not decisions: two proposals with
        // identical content share it (#5191). So the row also names THIS
        // proposal, and that id — never the digest — is what the Art 14 stamp
        // keys on when a person decides it.
        await logAiDecision(db, ctx, {
            // `AGENT_PROPOSAL_DECISION_FEATURE` in the decision-log module, which
            // the legacy arm of the proposal stamp filters on. Spelled out here
            // because unit suites replace that module wholesale.
            feature: 'agent-proposal',
            provider: 'mcp-agent',
            sanitizedInput: { kind: input.kind, payload: sanitized, rationale },
            // Structural facts only — field names and lengths, never an
            // excerpt. See `summarizeWithoutContent`.
            outputSummary: guard.outputSummary,
            guardVerdict: `${guard.verdict} provenance=${guard.provenance} rules=${guard.ruleIds.join('|') || 'none'}`,
            guardBlocked: guard.quarantined,
            sessionRef: input.proposedBySessionRef ?? null,
            agentProposalId: row.id,
        }).catch(() => undefined);

        // Last, so that what the module holds for it is held for the shortest time.
        return { row, told: await toldAsQueued(db, ctx, state, row.id) };
    });
    await told?.();

    await appendAuditEntry({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        // JOB when a scheduled pass proposed it (#3671: the owner-orphan pass
        // proposing a service-principal disable), so the trail does not claim an
        // API key that never existed. USER when a person's session proposed it
        // with neither a credential nor an agent (#3677: internal audit's
        // dissent on a sampled workpaper; the assistant and the conformity
        // draft too) — for the same reason. Every caller holding a key or
        // speaking for an agent keeps the label it had.
        actorType:
            ctx.actorType === 'JOB'
                ? 'JOB'
                : ctx.apiKeyId === undefined && ctx.agentId === undefined
                  ? 'USER'
                  : 'API_KEY',
        entity: 'AgentProposal',
        entityId: proposal.id,
        action: guard.quarantined ? 'AGENT_PROPOSAL_QUARANTINED' : 'AGENT_PROPOSAL_CREATED',
        requestId: ctx.requestId,
        detailsJson: {
            category: 'access',
            kind: input.kind,
            // Named fields, never a spread, and spelled as MEMBER READS of the
            // input rather than as the locals holding the same values: a bare
            // identifier at a sink is a name `local/no-raw-prompt-logging`
            // cannot resolve, so it is counted as a hole in that rule's
            // denominator. Both are a fixed token and an opaque id; nothing of
            // the payload joins them.
            operation: input.operation ?? 'CREATE',
            targetEntityId: input.targetEntityId ?? null,
            agentId: ctx.agentId ?? null,
            policyCardVersion: input.policyCardVersion,
            // The review requirement AND the term that set it. The basis is a
            // propose-time fact and is recorded only here: by review time the
            // tier may have moved, so re-deriving it would answer a different
            // question than the one this row is evidence of.
            requiredApprovals: requirement.requiredApprovals,
            approvalBasis: requirement.decidedBy,
            guardVerdict: guard.verdict,
            // Rule ids carry no user content — that is the contract the whole
            // guard is built on (`patterns.ts`: "Rules never capture or return
            // the raw matched substring").
            ruleIds: guard.ruleIds,
            provenance: guard.provenance,
        },
        metadataJson: {
            apiKeyId: ctx.apiKeyId ?? null,
            agentId: ctx.agentId ?? null,
            guardVerdict: guard.verdict,
            inputDigest: guard.inputDigest,
        },
    }).catch(() => undefined);

    // ─── The bell, ON QUARANTINE ONLY (#2441) ───────────────────────────────
    //
    // Quarantine is TERMINAL: the row never reaches the review queue, no
    // override exists, and nobody encounters it in the course of ordinary
    // work. Without this, an agent producing injected content goes on
    // producing it while the evidence accumulates on a triage page with no
    // inbound traffic.
    //
    // A CLEAN or FLAGGED proposal fires nothing, deliberately — see the note
    // beside `AGENT_PROPOSAL_QUARANTINED` in enums.prisma for why there is no
    // `AGENT_PROPOSAL_CREATED` companion.
    //
    // `actorUserId` is `ctx.userId`, which on this path is the credential's
    // creator rather than a person who clicked anything — so the emitter's
    // "never notify the actor" rule can suppress a bell here. That is the
    // right trade: the alternative is a distinguished sentinel actor, and a
    // sentinel that matches nobody would also match a real owner's id if the
    // two ever collided.
    //
    // Nothing of the refused CONTENT reaches the notification: the message
    // names the agent and points at the triage page, which is the only surface
    // that renders attacker-supplied text, and renders it inert.
    if (guard.quarantined) {
        try {
            await runInTenantContext(ctx, async (db) => {
                const { recipientUserIds, agentName } = await resolveAgenticRecipients(
                    db,
                    ctx.tenantId,
                    ctx.agentId ?? null,
                );
                await createAgenticNotification(db, 'AGENT_PROPOSAL_QUARANTINED', {
                    tenantId: ctx.tenantId,
                    tenantSlug: ctx.tenantSlug ?? null,
                    // The AGENT, not the proposal, is the dedupe subject: an
                    // injection attempt is a burst, and one bell per refused
                    // proposal would bury the first one.
                    entityId: ctx.agentId ?? 'unattributed-credential',
                    subject: agentName ?? AGENTIC_SUBJECT.UNATTRIBUTED_CREDENTIAL,
                    recipientUserIds,
                    actorUserId: ctx.userId,
                });
            });
        } catch (err) {
            logger.warn('notification: failed to record quarantined-proposal bell', {
                requestId: ctx.requestId,
                tenantId: ctx.tenantId,
                proposalId: proposal.id,
                // `err.message`, and a LITERAL on the other arm — NOT
                // `String(err)`. `String` is a TRANSPARENT_CALL to
                // `local/no-raw-prompt-logging`, so the rule walks into it,
                // finds a bare local, and records a HOLE in its own
                // denominator: a position on the agentic path where it cannot
                // say whether content reached a log. A member read is
                // analysable; the bare identifier is not. Same shape at the
                // kill-switch bell.
                error: err instanceof Error ? err.message : 'non-Error thrown',
            });
        }

        // ═══ REPEATED BLOCKS LATCH THE BREAKER ═══
        //
        // The bell above tells a human. This stops the agent.
        //
        // A single quarantine is the guard working and must not stop anything —
        // making every successful defence an outage would be a control nobody
        // keeps switched on. Three inside one window is a pattern, and the
        // agent is better read as the vector than as the victim.
        //
        // The EXISTING breaker, not a new counter: `latchOnGuardBlock` counts
        // the `AgentProposal` rows that are already there and writes the same
        // conditional latch `evaluateWindow` writes, so an OPEN breaker refuses
        // the agent's next tool call through `assertCircuitBreakerClosed` —
        // the mechanism that already exists — rather than through a second stop
        // control the register does not know about.
        //
        // Best-effort and never throwing, for the same reason as the bell: this
        // runs after the row is written, so a failure here must not turn a
        // successful quarantine into a 500. `ctx.agentId` is required because
        // an unattributed credential has no breaker to latch.
        if (ctx.agentId) {
            await latchOnGuardBlock(ctx.tenantId, ctx.agentId, new Date());
        }
    }

    return {
        id: proposal.id,
        kind: proposal.kind as AgentProposalKind,
        operation: proposal.operation as AgentProposalOperation,
        status: proposal.status,
        guardVerdict: guard.verdict,
    };
}

/**
 * The statuses the NORMAL review queue can ever show. `QUARANTINED` is absent
 * and that is the point: the guard's whole value is that a reviewer is never
 * handed an injected proposal to rubber-stamp, and a queue that lists it —
 * even greyed out, even behind a filter chip — is a queue that can approve it.
 *
 * Derived by subtraction from the live enum rather than written out, so a
 * status added to `SuggestionItemStatus` later appears in the queue by default.
 * That direction is deliberate: a new REVIEW state that nobody remembers to
 * list is an invisible backlog, whereas a new REFUSAL state that nobody
 * remembers to hide is caught by `REVIEWABLE_STATUSES` being wrong in a way the
 * quarantine tests notice.
 */
export const NON_REVIEWABLE_STATUSES: readonly SuggestionItemStatus[] = [
    'QUARANTINED',
    // EXPIRED joins it for a different reason, and the difference is worth
    // keeping straight. A quarantined row is hidden because a reviewer must
    // never be handed an injected proposal; an expired row is hidden because
    // its window has CLOSED, so listing it would add depth to the very queue
    // whose depth is the thing being bounded. Same exclusion, opposite
    // motivation — and both are terminal, so neither is an invisible backlog.
    'EXPIRED',
];

const REVIEWABLE_STATUSES: SuggestionItemStatus[] = Object.values(SuggestionItemStatus).filter(
    (s) => !NON_REVIEWABLE_STATUSES.includes(s),
);

/**
 * List proposals for the review queue (bounded).
 *
 * QUARANTINED rows are excluded UNCONDITIONALLY — including when a caller asks
 * for them by name through `?status=QUARANTINED`. The filter narrows what a
 * reviewer sees; it never widens it. Triage lives in
 * `listQuarantinedAgentProposals`, a separate call that cannot be reached by
 * mistyping a query string.
 */
export async function listAgentProposals(
    ctx: RequestContext,
    opts: {
        status?: string;
        take?: number;
        /**
         * Narrow to specific proposals — #5738.
         *
         * For the retrospective reviewer: a sample audit names the proposal it
         * drew, and that proposal is ACCEPTED or EDITED while this page's own
         * read asks for PENDING, so without this the one row they have to read
         * is the one row they cannot reach. ANDed with the status vocabulary
         * below and never instead of it, so `QUARANTINED` and `EXPIRED` stay
         * unreachable however a caller asks.
         */
        ids?: readonly string[];
    } = {},
) {
    assertCanRead(ctx);
    // `opts.status` is a raw `?status=` query-string value — the `as never`
    // this replaces silenced the compiler but not Prisma, which 500'd on a
    // comma-joined multi-select or a status from another entity's enum.
    //
    // Parsed against the REVIEWABLE vocabulary, so `?status=QUARANTINED` is a
    // 400 ("unknown status") rather than a way in.
    const requested = parseEnumListFilter<SuggestionItemStatus>(
        opts.status,
        REVIEWABLE_STATUSES,
        'proposal status',
    );
    // Belt and braces: even with no filter at all, the query names the
    // reviewable set. A quarantined row cannot reach this surface through an
    // absent parameter either.
    const status = requested ?? { in: REVIEWABLE_STATUSES };
    return runInTenantContext(ctx, async (db) =>
        db.agentProposal.findMany({
            where: {
                tenantId: ctx.tenantId,
                status,
                ...(opts.ids ? { id: { in: [...opts.ids] } } : {}),
                ...(await visibleProposalWhere(ctx, db)),
            },
            orderBy: { createdAt: 'desc' },
            take: opts.take ?? 100,
        }),
    );
}

/**
 * How many proposals are WAITING FOR A HUMAN right now.
 *
 * A count, not a listing, and that is the whole point: the agents register's
 * ViewsMenu puts this number on its "Proposals" entry so an operator sees there
 * is a queue without opening it (#2439). Fetching the rows to take `.length`
 * would pull every payload, every rationale and every guard verdict into an SSR
 * render that displays one integer — and would be capped at `take`, so a real
 * backlog would report the cap.
 *
 * PENDING only, which is narrower than `REVIEWABLE_STATUSES`. The badge claims
 * "awaiting review", and the queue page it links to lists `status: 'PENDING'`;
 * counting the whole reviewable vocabulary would put a number on a menu entry
 * that the destination does not produce — the same class of lie as a KPI card
 * that does not predict its own click.
 */
export async function countAgentProposalsAwaitingReview(ctx: RequestContext): Promise<number> {
    assertCanRead(ctx);
    return runInTenantContext(ctx, async (db) =>
        db.agentProposal.count({
            where: { tenantId: ctx.tenantId, status: SuggestionItemStatus.PENDING, ...(await visibleProposalWhere(ctx, db)) },
        }),
    );
}

/**
 * The QUARANTINE TRIAGE listing — what the output guard refused, for an
 * operator investigating an injection attempt.
 *
 * A separate function rather than a flag on the queue listing, because the two
 * answer different questions and only one of them ends in an approval. Nothing
 * here is actionable: `approveAgentProposal` refuses every row this returns.
 */
export async function listQuarantinedAgentProposals(
    ctx: RequestContext,
    opts: { take?: number } = {},
) {
    assertCanRead(ctx);
    // The register key, or the inventory view key while an owner lets Auditors
    // read the quarantine (`agent-oversight-settings.ts`, #4898).
    await assertMayReadOversightSurface(ctx, 'quarantine');
    return runInTenantContext(ctx, async (db) => {
        const visible = await visibleProposalWhere(ctx, db);
        const rows = await db.agentProposal.findMany({
            where: { tenantId: ctx.tenantId, status: 'QUARANTINED', ...visible },
            orderBy: { createdAt: 'desc' },
            take: opts.take ?? 100,
        });
        // The triage page prints a payload whole. One that quotes other records (a plan,
        // what its agent had read) is, once a module has closed some to this reader, what
        // the review would show them of it (Islestone module 8.4c).
        if (!visible.AND) return rows;
        const shown = await moduleProposalsShown(db, ctx, rows);
        return rows.map((row) => (moduleProposalAction(row.sourceModule, row.moduleAction)?.shownTo ? { ...row, payloadJson: JSON.stringify(shown.get(row.id) ?? null) } : row));
    });
}

/**
 * The names a quarantine row points at (#4898): the registered agent, the API
 * key it came through, and — for a request a person composed on
 * `/agents/compose` — that person. Read after `listQuarantinedAgentProposals`,
 * which holds the surface's rule; this reads names only, for rows the caller
 * was already allowed to see.
 */
export interface QuarantineNames {
    agents: Record<string, string>;
    keys: Record<string, string>;
    people: Record<string, string>;
}

export async function readQuarantineNames(
    ctx: RequestContext,
    rows: ReadonlyArray<{ agentId: string | null; proposedViaKeyId: string | null; composedByUserId?: string | null }>,
): Promise<QuarantineNames> {
    assertCanRead(ctx);
    const unique = (xs: (string | null | undefined)[]) => [...new Set(xs.filter((x): x is string => Boolean(x)))];
    const agentIds = unique(rows.map((r) => r.agentId));
    const keyIds = unique(rows.map((r) => r.proposedViaKeyId));
    const userIds = unique(rows.map((r) => r.composedByUserId));
    const [agents, keys, members] = await runInTenantContext(ctx, (db) =>
        Promise.all([
            agentIds.length
                ? db.registeredAgent.findMany({
                      where: { tenantId: ctx.tenantId, id: { in: agentIds } },
                      select: { id: true, name: true },
                      take: agentIds.length,
                  })
                : Promise.resolve([] as { id: string; name: string }[]),
            keyIds.length
                ? db.tenantApiKey.findMany({
                      where: { tenantId: ctx.tenantId, id: { in: keyIds } },
                      select: { id: true, name: true },
                      take: keyIds.length,
                  })
                : Promise.resolve([] as { id: string; name: string }[]),
            userIds.length
                ? db.tenantMembership.findMany({
                      where: { tenantId: ctx.tenantId, userId: { in: userIds } },
                      select: { userId: true, user: { select: { name: true, email: true } } },
                      take: userIds.length,
                  })
                : Promise.resolve([] as { userId: string; user: { name: string | null; email: string } }[]),
        ]),
    );
    return {
        agents: Object.fromEntries(agents.map((a) => [a.id, a.name])),
        keys: Object.fromEntries(keys.map((k) => [k.id, k.name])),
        people: Object.fromEntries(members.map((m) => [m.userId, m.user.name || m.user.email])),
    };
}

export async function getAgentProposal(ctx: RequestContext, id: string) {
    assertCanRead(ctx);
    const proposal = await runInTenantContext(ctx, async (db) =>
        db.agentProposal.findFirst({ where: { id, tenantId: ctx.tenantId, ...(await visibleProposalWhere(ctx, db)) } }),
    );
    if (!proposal) throw notFound('Proposal not found');
    return proposal;
}

const editsSchema = z.record(z.string(), z.unknown());

export interface ApproveResult {
    proposalId: string;
    kind: AgentProposalKind;
    operation: AgentProposalOperation;
    /**
     * The record this proposal resolved to: the row it CREATED, or - for an
     * UPDATE - the row it changed. The column behind it is still named
     * `createdEntityId` for the same reason the `@@map("WorkItem*")` pins
     * survive: renaming it would be a migration for a word.
     */
    createdEntityId: string;
    status: 'ACCEPTED' | 'EDITED';
}

/** Options a REVIEWER supplies with an approval. */
export interface ApproveOptions {
    /** Field-level edits merged over the proposed payload before it is applied. */
    edits?: Record<string, unknown>;
    /**
     * The `baseDigest` of the diff the reviewer actually read.
     *
     * REQUIRED for an UPDATE proposal and meaningless for a CREATE. This is the
     * whole anti-automation-bias contract expressed at the write seam: a
     * reviewer consents to a specific delta from a specific base, so an
     * approval that cannot name the base it read is not consent to this change,
     * it is consent to whatever the row happens to say at the moment the button
     * is pressed. A mismatch is a 409 telling the reviewer to look again.
     */
    baseDigest?: string | null;
    /**
     * The approver's own Work IQ token, as a bearer header (Agent 365 Step
     * 5b4b). Set only by `completeWorkIqWriteApproval` after the approver
     * signed in with Microsoft and the token was held to their own account;
     * the approve route never reads it from a request. It reaches only
     * `openApprovedExternalWrite`, which refuses a Work IQ write without it.
     */
    workIqAuthorization?: string;
}

/**
 * Apply an approved UPDATE through the REAL update-usecase for the kind.
 *
 * The same rule the create path follows, for the same reason: the proposal is
 * data until a human approves it, and the write that follows must be the write
 * a human doing it by hand would make - same validation, same sanitisation,
 * same cache invalidation, same audit event, same permission assertion inside
 * the usecase. Nothing here reaches a repository or Prisma directly.
 *
 * POLICY is absent from the switch and cannot reach it: `UPDATE_SCHEMA_BY_KIND`
 * has no POLICY key, so `assertUpdateShapeIsStorable` refuses a policy update
 * at the propose boundary and no such row can exist to be approved.
 */
async function applyProposedUpdate(
    ctx: RequestContext,
    kind: AgentProposalKind,
    targetEntityId: string,
    merged: Record<string, unknown>,
): Promise<string> {
    switch (kind) {
        case 'RISK':
            await updateRisk(
                ctx,
                targetEntityId,
                UpdateRiskSchema.parse(merged) as Parameters<typeof updateRisk>[2],
            );
            return targetEntityId;
        case 'CONTROL':
            await updateControl(
                ctx,
                targetEntityId,
                UpdateControlSchema.parse(merged) as Parameters<typeof updateControl>[2],
            );
            return targetEntityId;
        case 'FINDING':
            await updateFinding(ctx, targetEntityId, UpdateFindingSchema.parse(merged));
            return targetEntityId;
        default:
            throw badRequest(`Cannot apply an update to a ${kind}`);
    }
}

/**
 * What comes back when a human's approval was RECORDED but the proposal still
 * needs another one. Nothing was created.
 *
 * A distinct shape rather than `ApproveResult` with a null entity id, because
 * the two outcomes are different facts and a caller that reads them as one is
 * the automation-bias failure in miniature: a reviewer told "approved" for a
 * proposal that has not been approved learns that clicking the button is what
 * approval means.
 */
export interface ApprovalRecordedResult {
    proposalId: string;
    kind: AgentProposalKind;
    status: 'AWAITING_APPROVAL';
    createdEntityId: null;
    approvalsRecorded: number;
    approvalsRequired: number;
}

export type ApproveOutcome = ApproveResult | ApprovalRecordedResult;

/**
 * Did this approval APPLY the proposal, or only record a signature?
 *
 * The distinction is the whole tiering contract, and `status` is the
 * discriminant. A caller that reads `createdEntityId` without asking this
 * question is the automation-bias failure in miniature — it treats "your
 * signature was recorded" as "the change was made", which is exactly what a
 * reviewer must not be told.
 */
export function wasApplied(outcome: ApproveOutcome): outcome is ApproveResult {
    return outcome.status !== 'AWAITING_APPROVAL';
}

/** A four-eyes refusal: the rule that refused, its 403 reason, and its sentence. */
interface FourEyesRefusal {
    /** The constraint that refused, as a code. Recorded in the trail as `fourEyesRule`. */
    readonly rule: string;
    /**
     * The 403's `details.reason`, ONE PER RULE (#5919). The review surfaces word
     * a refusal in the reader's language by this code
     * (`src/lib/agentic/proposal-refusal-keys.ts`); one reason shared by every
     * rule left them the server's English sentence, and could not have been
     * mapped without wording "Proposal not found." as the owner refusal.
     */
    readonly reason: string;
    /** The English sentence, addressed to the person who clicked. */
    readonly message: string;
}

/**
 * Which four-eyes constraint refused, as the database reported it.
 *
 * Both are DATABASE refusals and neither is a check this usecase performs, which
 * is the point: counting approvals and then writing one is a read-then-write,
 * and two concurrent requests both read "one signature so far" and both write
 * the second. The unique index and the trigger have no window between the read
 * and the write because they do not read.
 *
 * `null` means the failure was something else and must be rethrown — swallowing
 * an unrelated error here would turn a broken database into a silent four-eyes
 * refusal, which reads to an operator as the control working.
 */
function fourEyesRefusal(err: unknown): FourEyesRefusal | null {
    const text = err instanceof Error ? err.message : '';
    if (text.includes('AGENT_PROPOSAL_APPROVAL_OWNER_SELF_REVIEW')) {
        return {
            rule: 'agent_owner_may_not_approve',
            reason: 'agent_proposal_four_eyes_owner',
            message:
                'This proposal needs two independent approvers, and you are the ' +
                'registered owner of the agent that made it. Someone else has to sign.',
        };
    }
    if (text.includes('AGENT_PROPOSAL_APPROVAL_NO_PROPOSAL')) {
        return {
            rule: 'proposal_not_visible',
            reason: 'agent_proposal_four_eyes_not_found',
            message: 'Proposal not found.',
        };
    }
    if ((err as { code?: unknown } | null)?.code === 'P2002') {
        return {
            rule: 'approver_already_signed',
            reason: 'agent_proposal_four_eyes_already_signed',
            message:
                'You have already approved this proposal. A second approval has ' +
                'to come from a different person.',
        };
    }
    return null;
}

/**
 * The four-eyes refusal, audited then thrown. Same shape as
 * `refuseQuarantined`: exactly one hash-chained `AUTHZ_DENIED` row, then a 403
 * whose body names the CONDITION and nothing else — no permission key, no
 * approver identity, no fragment of the payload.
 *
 * The body's message is `fourEyesRefusal`'s sentence, addressed to the person
 * who clicked: "you have already approved", "you are the registered owner".
 * It names nobody else. The 403 used to carry the bare `agent_proposal_four_eyes`
 * and throw the sentence away, so the reviewer saw a code and was not told that
 * somebody else has to sign. `details.reason` is the RULE's own reason
 * (`agent_proposal_four_eyes_owner` / `_already_signed` / `_not_found`, #5919),
 * so the review surfaces can word each one in the reader's language; it says no
 * more than the sentence beside it already did. The trail row is unchanged: its
 * `reason` stays the family `agent_proposal_four_eyes`, and `fourEyesRule`
 * names the constraint.
 */
async function refuseFourEyes(
    ctx: RequestContext,
    proposal: { id: string; kind: string; agentId: string | null; requiredApprovals: number | null },
    refusal: FourEyesRefusal,
): Promise<never> {
    await appendAuditEntry({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        actorType: ctx.apiKeyId ? 'API_KEY' : 'USER',
        entity: 'AgentProposal',
        entityId: proposal.id,
        action: 'AUTHZ_DENIED',
        requestId: ctx.requestId,
        detailsJson: {
            category: 'access',
            event: 'authz_denied',
            reason: 'agent_proposal_four_eyes',
            attemptedAction: 'approve',
            // WHICH constraint refused, as a code, goes in the TRAIL. The 403
            // carries the sentence addressed to the caller and the rule's own
            // reason, which says no more than that sentence.
            fourEyesRule: refusal.rule,
            kind: proposal.kind,
            approvalsRequired: proposal.requiredApprovals,
        },
        metadataJson: {
            role: ctx.role,
            agentId: proposal.agentId,
            apiKeyId: ctx.apiKeyId ?? null,
        },
    }).catch(() => undefined);

    throw forbidden(refusal.message, { reason: refusal.reason });
}

/**
 * An Art 14 stamp that THREW after an approval had committed. The approval
 * stands — undoing an applied proposal over a logging failure would be worse —
 * but the register is now missing a decision, and that must reach a log line
 * rather than a `.catch(() => undefined)`. Ids and the error's message only.
 */
function logStampFailure(
    ctx: RequestContext,
    failed: { readonly proposalId: string; readonly stamp: 'proposal' | 'run' },
    err: unknown,
): void {
    // Member reads, never bare locals — see the quarantine bell's note on
    // `local/no-raw-prompt-logging`.
    logger.warn('ai-decision-log: Art 14 stamp failed after approval', {
        component: 'agent-proposals',
        tenantId: ctx.tenantId,
        proposalId: failed.proposalId,
        stamp: failed.stamp,
        error: err instanceof Error ? err.message : 'non-Error thrown',
    });
}

// ─── The steps every commit of a proposal takes ───────────────────────────
//
// Shared by the approval below and by a write that nobody decided
// (`agent-proposal-automatic.ts`, Islestone module 6.3e), so the two cannot come
// to scan, claim or record differently.

/** The last scan of what is about to become a record: a malicious verdict in strict mode, or a secret, stops it. */
export async function assertGuardAllowedToCommit(ctx: RequestContext, kind: AgentProposalKind, payload: Record<string, unknown>): Promise<void> {
    const committed = JSON.stringify(payload);
    assertGuardAllowed(
        await guardUntrustedInput(ctx, committed, {
            edges: stringEdges(committed),
            source: `agent-proposal-approve:${kind}`,
        }),
    );
    assertGuardAllowed(
        await guardEgress(ctx, payload, { source: `agent-proposal-approve:${kind}:egress` }),
    );
}

/** Take a waiting proposal whose window is open, once: of two that race for it one is told that it did not. */
export async function claimWaitingProposal(
    db: PrismaTx,
    ctx: RequestContext,
    id: string,
    decided:
        | { status: 'ACCEPTED' | 'EDITED'; reviewedByUserId: string; reviewedAt: Date }
        | { status: 'AUTOMATIC'; automaticForUserId: string },
): Promise<boolean> {
    const claim = await db.agentProposal.updateMany({
        where: {
            id,
            tenantId: ctx.tenantId,
            status: 'PENDING',
            OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
        },
        data: decided,
    });
    return claim.count > 0;
}

/** Name the record a claimed proposal made. Predicated on the claim's own status, so it cannot revive a row somebody else has moved. */
export async function nameWhatProposalMade(
    db: PrismaTx,
    ctx: RequestContext,
    id: string,
    status: 'ACCEPTED' | 'EDITED' | 'AUTOMATIC',
    createdEntityId: string,
): Promise<void> {
    await db.agentProposal.updateMany({
        where: { id, tenantId: ctx.tenantId, status },
        data: { createdEntityId },
    });
}

/**
 * Approve a PENDING proposal — a privileged HUMAN action. Merges any edits,
 * runs the REAL create-usecase for the kind (which re-validates + re-sanitises
 * + audits its own creation), and records the human+agent dual attribution.
 * The agent never reaches this path — only a human with write permission does.
 */
export async function approveAgentProposal(
    ctx: RequestContext,
    id: string,
    // The OPTIONS shape from the diff work (it already carries `edits`, plus the
    // `baseDigest` a reviewer's consent is bound to) and the OUTCOME union from
    // the tiering work (an approval may record a signature WITHOUT accepting the
    // proposal). Neither supersedes the other: one says what a caller may ask
    // for, the other what it may be told.
    opts?: ApproveOptions,
): Promise<ApproveOutcome> {
    assertCanWrite(ctx);
    const parsedEdits = opts?.edits ? editsSchema.parse(opts.edits) : undefined;

    const proposal = await getAgentProposal(ctx, id);
    // ═══ QUARANTINE IS REFUSED BEFORE ANYTHING ELSE ═══
    //
    // Ahead of the PENDING check, and not folded into it, because the two say
    // different things. `Proposal is already REJECTED` is a 400 about
    // sequencing; this is a 403 about authority, it writes an AUTHZ_DENIED row,
    // and it must not be reachable by any ordering of the checks below.
    if (proposal.status === 'QUARANTINED' || proposal.guardVerdict === 'QUARANTINED') {
        await refuseQuarantined(ctx, proposal, 'approve');
    }
    // ═══ THE WINDOW IS CHECKED AGAINST THE CLOCK, NOT AGAINST THE STATUS ═══
    //
    // The sweep that stamps EXPIRED runs nightly, so between the instant a
    // window closes and the instant the sweep notices there is a gap of up to a
    // day in which the row still reads PENDING. A check that only looked at the
    // status would let every one of those be approved, which is to say the
    // deadline would be enforced by a cron's punctuality rather than by the
    // deadline. So the clock is read here, before the status, and the sweep is
    // bookkeeping rather than enforcement.
    //
    // Ahead of the PENDING check for the same reason quarantine is: this is a
    // 403 about authority that writes a row, not a 400 about sequencing, and it
    // must not be reachable by any ordering of the checks below.
    if (isProposalExpired(proposal.expiresAt, new Date())) {
        await refuseExpired(ctx, proposal, 'approve');
    }
    // ═══ THE DISSENTER DOES NOT DECIDE THEIR OWN DISSENT'S FINDING ═══
    //
    // Approval and approval-with-edits both arrive here. An authority refusal,
    // so it sits with the two above and ahead of the PENDING check.
    await assertNotDissentAuthor(ctx, proposal, 'approve');
    // ═══ THE COMPOSER DOES NOT APPROVE THEIR OWN REQUEST ═══
    //
    // While the tenant's Owner leaves the second-approver rule on (the
    // default). Every approve path — a plain approval, with edits, a first or a
    // second signature — arrives here, so this one check covers them all. A
    // REJECTION by the composer is a withdrawal and stays allowed.
    await assertNotComposer(ctx, proposal);
    if (proposal.status !== 'PENDING') {
        throw badRequest(`Proposal is already ${proposal.status}`);
    }
    // Approving creates the record, so it is held to the same rule as asking.
    // Before the signature and the claim, so a refusal leaves the row PENDING.
    await assertHoldsRecordKind(ctx, proposal.kind);
    // ═══ A PROCESS_MAP IS NOT APPROVED WHILE THE BRAKE IS ON (#5053) ═══
    //
    // A row written by a newer container mid-rollout reaches here. Refused
    // before the edits check, the diff, both guard re-scans, the signature
    // insert and the claim, so the row stays PENDING with no signature. It is
    // never burned ACCEPTED with no created record, which is what the dispatch
    // switch's unknown-kind throw would do once the claim had been taken.
    if (proposal.kind === 'PROCESS_MAP' && !PROCESS_MAP_PROPOSALS_IMPLEMENTED) {
        throw badRequest(
            'PROCESS_MAP_PROPOSALS_NOT_AVAILABLE: this release reads process-map proposals but cannot approve them',
            { reason: PROCESS_MAP_PROPOSALS_NOT_AVAILABLE },
        );
    }
    // ═══ A PROCESS_MAP IS APPROVED EXACTLY AS IT WAS REVIEWED (#5053) ═══
    //
    // Pure, so it sits early: edits are refused (the shallow merge below could
    // swap the steps without the arrows), and the stored map is re-read
    // through the SAME reader and layout the review diff used. A map the review
    // surfaces could not render is never approved, and the map is created at
    // the boxes the reviewer was shown. Before the guard re-scans, the
    // signature insert and the claim, so a refusal leaves the row PENDING.
    let preparedMap: PreparedProcessMap | null = null;
    if (proposal.kind === 'PROCESS_MAP') {
        preparedMap = prepareProcessMapApproval({
            payloadJson: proposal.payloadJson,
            hasEdits: parsedEdits !== undefined,
        });
    }

    // ═══ A MODULE PROPOSAL IS APPROVED EXACTLY AS IT WAS REVIEWED (P11.3c3) ═══
    //
    // Refused while the brake is on, for the reason a PROCESS_MAP is: a row a
    // newer container wrote reaches here, and must stay PENDING rather than be
    // claimed and burned. Then edits are refused (the stored payload is the
    // module's own reading of what the agent named, and a shallow merge could
    // put an account the proposer never saw beside a deal it did), and the
    // stored payload is re-read through the module's own schema, so a row this
    // release cannot read is refused before the signature and the claim.
    let preparedModule: { action: RegisteredProposalAction; stored: Record<string, unknown> } | null = null;
    if (proposal.kind === 'MODULE') {
        if (!MODULE_PROPOSALS_IMPLEMENTED) {
            throw badRequest(
                'MODULE_PROPOSALS_NOT_AVAILABLE: this release reads module proposals but cannot approve them',
                { reason: MODULE_PROPOSALS_NOT_AVAILABLE },
            );
        }
        if (parsedEdits !== undefined) {
            throw badRequest(
                'A module proposal is approved exactly as proposed. To change it, reject it and ask again.',
                { reason: MODULE_PROPOSAL_NOT_EDITABLE },
            );
        }
        preparedModule = readModuleProposal(proposal);
    }

    // ═══ AN EVIDENCE FILE IS APPROVED EXACTLY AS IT WAS ASKED FOR (Step 5) ═══
    //
    // Refused while the brake is on, for the reason a PROCESS_MAP is. Then the
    // stored payload is re-read and the file it names is read back and checked
    // against the SHA-256 the proposal names, its type and size against the
    // deployment's allowlist, and its controls against the workspace: all
    // before the signature and the claim, so a refusal leaves the row PENDING.
    let preparedEvidence: PreparedEvidence | null = null;
    if (proposal.kind === 'EVIDENCE') {
        assertEvidenceProposalsAvailable('approve');
        preparedEvidence = await prepareEvidenceApproval(ctx, {
            payloadJson: proposal.payloadJson,
            hasEdits: parsedEdits !== undefined,
        });
    }

    // ═══ AN EXTERNAL WRITE IS APPROVED EXACTLY AS PROPOSED (#5317) ═══
    //
    // Its arguments and prior state are bound to what the paired read returned,
    // and `openApprovedExternalWrite` opens the journal row from the STORED
    // payload. Edits were accepted, stamped EDITED and then dropped from the
    // write actually sent, so they are refused here, before the claim, leaving
    // the row PENDING. To send something different, reject and re-propose.
    if (proposal.kind === 'EXTERNAL_WRITE' && parsedEdits !== undefined) {
        throw badRequest(
            'EXTERNAL_WRITE_PROPOSAL_NOT_EDITABLE: an external write is approved exactly as proposed. ' +
                'To send something different, reject it and propose the corrected write.',
            { reason: 'EXTERNAL_WRITE_PROPOSAL_NOT_EDITABLE' },
        );
    }

    // ═══ HOW MANY HUMANS THIS ONE NEEDS ═══
    //
    // Read from the PIN. `??` is not a convenience: a row written before this
    // column existed had its requirement composed by nothing at all, and an
    // uncomputed requirement must fail toward the expensive answer, so those
    // rows are re-resolved from what they DO record (their pinned card version
    // and their attribution) rather than defaulted to the cheap one. The
    // re-resolution reads the PINNED version, which is immutable, so it is not
    // the "re-derive against today's card" this module refuses to do.
    const review = {
        required:
            proposal.requiredApprovals ??
            (await resolveRequirementForRow(ctx, proposal)).requiredApprovals,
    };

    // ═══ A TWO-APPROVER PROPOSAL IS SIGNED AS PROPOSED ═══
    //
    // Edits are refused outright when a second approver is required, and this is
    // the four-eyes bypass that is easiest to miss: approver one signs the
    // content they read, approver two approves WITH EDITS, and the record that
    // commits is one no two people ever agreed on. Merging the first approver's
    // edits instead has the same defect pointing the other way.
    //
    // The alternative — re-arming the queue on every edit so both signatures
    // reattach to the new content — is a real design and a larger one; refusing
    // is the honest version of it until that exists. Rejecting and re-proposing
    // costs one round trip and leaves both decisions legible.
    if (review.required > 1 && parsedEdits) {
        throw badRequest(
            'This proposal needs two independent approvers, so it must be ' +
                'approved exactly as proposed — an edit after the first signature ' +
                'would commit content nobody signed twice. Reject it and propose ' +
                'the corrected content instead.',
        );
    }

    const base = JSON.parse(proposal.payloadJson) as Record<string, unknown>;
    const merged = parsedEdits ? { ...base, ...parsedEdits } : base;
    const kind = proposal.kind as AgentProposalKind;
    const operation = (proposal.operation ?? 'CREATE') as AgentProposalOperation;

    // ═══ THE REVIEWER MUST HAVE READ THE DIFF THEY ARE APPROVING ═══
    //
    // Re-derived here rather than trusted from the client, and required to
    // MATCH what the client says it saw. Three failures are closed by the same
    // check, and each is a way for an approval to mean less than it looks:
    //
    //   * the diff was never computed (the reviewer approved an opaque blob);
    //   * the diff could not be computed - the target was deleted between
    //     proposal and review, or the payload is not readable. `isDiffReviewable`
    //     is false, and approving would apply a change nobody could render;
    //   * the diff WAS computed, and the base has moved since. A diff against a
    //     stale base is not a smaller lie than no diff - it is a worse one,
    //     because it reads as authoritative. The reviewer consented to
    //     `before -> after`; the row no longer says `before`.
    //
    // CREATE proposals are exempt because they have no base: `computeProposalDiff`
    // returns `baseDigest: null` for one, so there is nothing to bind and
    // demanding a token would be theatre.
    if (operation === 'UPDATE') {
        const diff = await buildProposalDiff(ctx, {
            id: proposal.id,
            kind: proposal.kind,
            operation,
            payloadJson: proposal.payloadJson,
            targetEntityId: proposal.targetEntityId,
        });
        if (!isDiffReviewable(diff)) {
            throw badRequest(`Cannot approve a proposal whose diff is ${diff.status}`);
        }
        if (!opts?.baseDigest) {
            throw badRequest(
                'Approving an update requires the baseDigest of the diff that was reviewed',
            );
        }
        if (opts?.baseDigest !== diff.baseDigest) {
            // 409 STALE_DATA, the same shape the rest of the product uses for
            // "somebody moved this under you" - so the client can tell this
            // apart from a malformed request and re-render the diff.
            throw staleData(
                'The record changed since this diff was reviewed - re-review before approving',
            );
        }
    }

    // AI Guard — the load-bearing auto-commit-block invariant. This is the ONE
    // path where agent-proposed content becomes a live compliance record, so
    // re-scan the merged payload (base + reviewer edits) one last time: a
    // strict-mode malicious verdict or a secret-leak egress hit blocks the
    // commit before the real create-usecase runs.
    await assertGuardAllowedToCommit(ctx, kind, merged);

    const status: 'ACCEPTED' | 'EDITED' = parsedEdits ? 'EDITED' : 'ACCEPTED';

    // A signature is a person's. Before the signature insert and the claim, so
    // a refusal leaves the row PENDING with nothing recorded on it.
    await assertPersonDecides(ctx, {
        entityId: proposal.id,
        attemptedAction: 'approve',
        approvalsRequired: review.required,
    });

    // ═══ A PROCESS MAP'S APPROVER MAY EDIT PROCESS MAPS (#5053) ═══
    //
    // Approval creates the map as the approver, so the approver needs the key
    // both human process-map routes take (owner decision, 2026-11-11). After
    // the API-key refusal, so a credential is refused as one; before the
    // signature and the claim, so the row stays PENDING. One audited
    // `AUTHZ_DENIED` row. The review surfaces read the same table
    // (`viewerMayApproveProposal`) and do not offer Approve to this viewer.
    if (preparedMap) {
        await assertMayApproveProcessMap(ctx, proposal.id);
    }
    // ═══ A FINDING'S OR A RISK'S APPROVER HOLDS ITS ROUTE'S KEY (#5369) ═══
    //
    // Same place and the same reason: approval runs `createFinding` /
    // `updateFinding` / `createRisk` / `updateRisk` as the approver, which floor
    // on the granular keys their routes take. Asked here so a refusal leaves the
    // row PENDING with no signature — the usecase's own floor would refuse
    // only after the claim, and a claim is never handed back.
    await assertMayApproveRecordProposal(ctx, proposal.id, kind, operation);
    // ═══ A MODULE PROPOSAL'S APPROVER HOLDS THE RECORD'S OWN KEY (P11.3c3) ═══
    //
    // Approval runs the module's own usecase as the approver, so the approver
    // needs the key a person creating that record needs. Same place, same
    // reason: a refusal here leaves the row PENDING with no signature.
    // Then the module says whether the proposal still stands: a record deleted
    // or changed since is refused here, where the row stays for somebody to
    // reject, rather than by the write, which would spend the approval on
    // nothing (6.2b).
    if (preparedModule) {
        await assertMayApproveModuleProposal(ctx, proposal.id, moduleProposalKeys(preparedModule.action));
        await preparedModule.action.check(ctx, preparedModule.stored);
    }
    // ═══ AN EVIDENCE FILE'S APPROVER UPLOADS IT, AND CAN OPEN IT (Step 5) ═══
    //
    // Approval uploads the file as the approver, so `evidence.upload`; and the
    // file lives on the run page, so the approver must be able to read it there.
    if (preparedEvidence) {
        await assertMayApproveEvidenceProposal(ctx, proposal.id);
    }

    // ═══ RECORD THIS HUMAN'S SIGNATURE. THE DATABASE ARBITRATES. ═══
    //
    // The insert IS the check. Two constraints on `AgentProposalApproval` do the
    // work, and neither is a read:
    //
    //   • `@@unique([tenantId, proposalId, approverUserId])` — the same person
    //     cannot be both approvers. That is the classic four-eyes bypass, and a
    //     usecase that counted first and wrote second would let two concurrent
    //     requests from one reviewer both pass the count.
    //   • the `agent_proposal_approval_four_eyes` trigger — the agent's
    //     registered owner is not among the approvers of a proposal that needs
    //     two. A CHECK cannot read `RegisteredAgent`; a trigger can.
    //
    // Written BEFORE the claim, so a signature that does not yet complete the
    // requirement is still durable evidence that this person looked. A queue
    // whose first approval leaves no trace cannot tell "one person approved" from
    // "nobody has looked yet", and those are the two states the whole control is
    // about.
    try {
        await runInTenantContext(ctx, (db) =>
            db.agentProposalApproval.create({
                data: {
                    tenantId: ctx.tenantId,
                    proposalId: proposal.id,
                    approverUserId: ctx.userId,
                    outcome: status,
                    requiredApprovals: review.required,
                },
                select: { id: true },
            }),
        );
    } catch (err) {
        const refusal = fourEyesRefusal(err);
        // Not a four-eyes refusal — a real failure. Rethrow rather than let a
        // broken database read to an operator as the control working.
        if (!refusal) throw err;
        await refuseFourEyes(ctx, proposal, refusal);
    }

    // ═══ IS THE REQUIREMENT MET? ═══
    //
    // DISTINCT approvers, and only TERMINAL APPROVING outcomes. A `PENDING` row
    // is not a signature — the column defaults to it precisely so that a writer
    // which never stated an outcome grants nothing — and a `REJECTED` one is the
    // opposite of a signature.
    const signatures = await runInTenantContext(ctx, (db) =>
        db.agentProposalApproval.findMany({
            where: {
                tenantId: ctx.tenantId,
                proposalId: proposal.id,
                outcome: { in: ['ACCEPTED', 'EDITED'] },
            },
            select: { approverUserId: true },
            take: 32,
        }),
    );
    const approvers = new Set(signatures.map((row) => row.approverUserId));

    if (approvers.size < review.required) {
        // Short of the requirement. NOTHING is created and the proposal stays
        // PENDING for the next reviewer — the claim below is never reached.
        await appendAuditEntry({
            tenantId: ctx.tenantId,
            userId: ctx.userId,
            actorType: 'USER',
            entity: 'AgentProposal',
            entityId: proposal.id,
            action: 'AGENT_PROPOSAL_APPROVAL_RECORDED',
            requestId: ctx.requestId,
            detailsJson: {
                category: 'access',
                kind: proposal.kind,
                approvalsRecorded: approvers.size,
                approvalsRequired: review.required,
            },
            metadataJson: { agentId: proposal.agentId },
        }).catch(() => undefined);

        return {
            proposalId: proposal.id,
            kind,
            status: 'AWAITING_APPROVAL',
            createdEntityId: null,
            approvalsRecorded: approvers.size,
            approvalsRequired: review.required,
        };
    }

    // ═══ CLAIM BEFORE CREATING. THE ORDER IS THE WHOLE FIX. ═══
    //
    // This used to run the create-usecase first and mark the proposal
    // afterwards. The marking `updateMany` was correctly predicated on
    // `status: 'PENDING'`, so it looked atomic — and it is, but it ran too
    // late to prevent anything. Two reviewers approving the same proposal
    // concurrently both passed the PENDING read above, both created a live
    // compliance record, and only then did one of them lose the update.
    //
    // The result was TWO risks (or controls, or policies) from one proposal,
    // one of them orphaned — and the loser's `updateMany` returned count 0
    // into a discarded value, so it reported success to its caller. A
    // duplicate that nothing errors on is a duplicate nobody goes looking for.
    //
    // Claiming first makes the database the arbiter: exactly one caller can
    // move the row out of PENDING, and only that caller proceeds to create.
    // Same shape as `redeemInvite` — claim, then act.
    // The window is in the CLAIM PREDICATE as well as in the read above, and
    // for the same reason the status is: the read is advisory, the predicate is
    // the arbiter. Between the `isProposalExpired` check and this statement the
    // deadline can pass, or the sweep can stamp EXPIRED — and a claim that only
    // named the status would take a row whose window had closed a millisecond
    // earlier and go on to create the record. Expressed as an OR because NULL
    // means NO DEADLINE RECORDED, which is not expired; `expiresAt: { gt: now }`
    // alone would drop every pre-migration row and refuse it as a lost race.
    const claimed = await runInTenantContext(ctx, (db) =>
        claimWaitingProposal(db, ctx, id, { status, reviewedByUserId: ctx.userId, reviewedAt: new Date() }),
    );
    if (!claimed) {
        // Lost the race, or the proposal moved between the read above and
        // here. Either way nothing has been created, which is the point.
        throw badRequest('Proposal is no longer pending');
    }

    // Run the REAL create-usecase — same validation/sanitisation/audit/cache
    // path a human create takes. The proposal only becomes a record HERE.
    //
    // From this point the claim is held. Anything that throws must hand it
    // back, or a transient failure would burn the proposal permanently: it
    // would read as ACCEPTED with nothing created and no way to retry.
    let createdEntityId: string;
    try {
        if (kind === 'EXTERNAL_WRITE') {
            // No record of OURS is created. Approving this opens the journal row
            // and the `external-write-dispatch` job sends it — which is also
            // where the rung is re-checked, because `beginWrite` refuses
            // `DRY_RUN` and `DISABLED`. A connection an operator narrowed after
            // the write was proposed therefore refuses HERE, in front of the
            // person approving it, rather than hours later out of their sight.
            //
            // `createdEntityId` becomes the journal id: a real record this
            // proposal resolved to, which keeps `ApproveResult.createdEntityId`
            // non-null and preserves the route's distinction between an applied
            // approval and an `AWAITING_APPROVAL` one.
            createdEntityId = await openApprovedExternalWrite(
                ctx,
                {
                    id: proposal.id,
                    payloadJson: proposal.payloadJson,
                    agentId: proposal.agentId,
                    runId: proposal.runId,
                },
                { workIqAuthorization: opts?.workIqAuthorization },
            );
        } else if (operation === 'UPDATE') {
            // `targetEntityId` is NOT NULL for an UPDATE row by database CHECK
            // (`AgentProposal_update_requires_target`); the guard below is the
            // type-level acknowledgement of that, not a second opinion about it.
            if (!proposal.targetEntityId) {
                throw badRequest('This update proposal names no target record');
            }
            createdEntityId = await applyProposedUpdate(
                ctx,
                kind,
                proposal.targetEntityId,
                merged,
            );
        } else {
            switch (kind) {
                case 'RISK': {
                    const risk = await createRisk(ctx, CreateRiskSchema.parse(merged) as Parameters<typeof createRisk>[1]);
                    createdEntityId = risk.id;
                    break;
                }
                case 'CONTROL': {
                    const control = await createControl(ctx, CreateControlSchema.parse(merged) as Parameters<typeof createControl>[1]);
                    createdEntityId = control.id;
                    break;
                }
                case 'POLICY': {
                    const policy = await createPolicy(ctx, CreatePolicySchema.parse(merged) as Parameters<typeof createPolicy>[1]);
                    createdEntityId = policy.id;
                    break;
                }
                case 'FINDING': {
                    const finding = await createFinding(ctx, ProposedFindingSchema.parse(merged));
                    createdEntityId = finding.id;
                    break;
                }
                case 'PROCESS_MAP': {
                    // Prepared before the claim; `null` only for another kind.
                    if (!preparedMap) throw badRequest('This proposal carries no process map');
                    createdEntityId = await applyApprovedProcessMap(ctx, preparedMap, proposal.id);
                    break;
                }
                case 'EVIDENCE': {
                    // Prepared before the claim; `null` only for another kind.
                    // The ordinary evidence upload, as the approver: the
                    // allowlist and the control-link rule are its own.
                    if (!preparedEvidence) throw badRequest('This proposal carries no evidence file');
                    createdEntityId = await applyApprovedEvidence(ctx, preparedEvidence);
                    break;
                }
                case 'MODULE': {
                    // Prepared before the claim; `null` only for another kind.
                    // The module's own usecase, as the approver, idempotent on
                    // the proposal id: never a write to a module table here.
                    if (!preparedModule) throw badRequest('This release cannot read that module proposal.');
                    const applied = await preparedModule.action.apply(ctx, preparedModule.stored, {
                        proposalId: proposal.id,
                    });
                    createdEntityId = applied.entityId;
                    break;
                }
                default:
                    throw badRequest(`Unknown proposal kind: ${kind}`);
            }
        }
    } catch (err) {
        // ═══ THE CLAIM IS DELIBERATELY *NOT* HANDED BACK ═══
        //
        // An earlier version of this fix reverted the row to PENDING here, on
        // the premise "the create threw, therefore nothing was committed".
        // That premise is false across a transaction boundary, and it fails in
        // exactly the direction this whole function exists to prevent.
        //
        // `runInTenantContext` is one `prisma.$transaction`, so the premise
        // holds only INSIDE the create callback. Two real paths commit the
        // entity and still reject the call:
        //
        //   1. Post-commit work. `createRisk` / `createControl` await
        //      `bumpEntityCacheVersion` AFTER their transaction closes, and
        //      `getRedis()` is called outside that helper's try/catch — so it
        //      can reject with the row already written.
        //   2. The in-doubt COMMIT. Runtime traffic goes through PgBouncer in
        //      transaction mode; a server-connection drop during COMMIT
        //      surfaces to the client as a rejected transaction while Postgres
        //      has already committed.
        //
        // Reverting in either case re-arms the create path over a record that
        // already exists, and the next approver makes a SECOND one. That is
        // the original duplicate bug, reintroduced through the rollback.
        //
        // So the row stays claimed. The cost is a proposal that reads
        // ACCEPTED/EDITED with a null `createdEntityId` and cannot be
        // re-approved — recovery is a deliberate human act, not an automatic
        // retry, precisely because we CANNOT tell "nothing was created" from
        // "something was created and we lost the id".
        //
        // That is the same trade the rest of this function makes: a visible
        // stuck row beats a silent duplicate compliance record.
        //
        // The failure is therefore recorded loudly rather than swallowed — a
        // burned row nobody can see is the one outcome worse than either.
        logger.error('agent proposal approval failed after claim', {
            component: 'agent-proposals',
            tenantId: ctx.tenantId,
            proposalId: id,
            kind,
            status,
            error: err instanceof Error ? err.message : String(err),
        });
        // A refusal of the module's own write may name the record. Where that is closed to
        // some, the entry says which refusal it was; who approved was shown the sentence.
        const unsaid = await isAboutClosed(ctx, proposal).catch(() => true);
        await appendAuditEntry({
            tenantId: ctx.tenantId,
            userId: ctx.userId,
            actorType: 'USER',
            entity: 'AgentProposal',
            entityId: id,
            action: 'AGENT_PROPOSAL_APPROVAL_FAILED',
            requestId: ctx.requestId,
            detailsJson: {
                category: 'access',
                kind,
                operation: proposal.operation ?? 'CREATE',
                claimedStatus: status,
                error: unsaid ? (err instanceof AppError ? err.code : 'withheld') : err instanceof Error ? err.message : String(err),
            },
            metadataJson: { proposedByApiKeyId: proposal.proposedViaKeyId, needsManualReview: true },
        }).catch(() => undefined);
        throw err;
    }

    // Attach the created entity to the claim we already hold.
    await runInTenantContext(ctx, (db) => nameWhatProposalMade(db, ctx, id, status, createdEntityId));

    // Human action, with agent attribution in structured metadata.
    await appendAuditEntry({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        actorType: 'USER',
        entity: 'AgentProposal',
        entityId: id,
        action: 'AGENT_PROPOSAL_APPROVED',
        requestId: ctx.requestId,
        detailsJson: {
            category: 'access',
            kind,
            operation: proposal.operation ?? 'CREATE',
            createdEntityId,
            // How many humans actually signed, and how many were required. The
            // pair is the evidence: "approved" on its own is the claim this
            // whole subsystem exists to stop taking on trust.
            approvalsRecorded: approvers.size,
            approvalsRequired: review.required,
        },
        metadataJson: {
            proposedByApiKeyId: proposal.proposedViaKeyId,
            createdEntityId,
            edited: !!parsedEdits,
            operation: proposal.operation ?? 'CREATE',
            // The fingerprint of the base the reviewer read - null for a CREATE,
            // which has no base. An id-shaped digest carrying no content: it is
            // what makes "a human reviewed THIS delta" a checkable claim rather
            // than a checkbox.
            reviewedBaseDigest: opts?.baseDigest ?? null,
        },
    }).catch(() => undefined);

    // ═══ ART 14: CLOSE THE LOOP ═══
    //
    // `createAgentProposal` writes the Art 12 record when the proposal is made;
    // until now nothing ever stamped its outcome, so every agentic decision sat
    // at `humanOutcome: PENDING` for ever and the human-oversight half of the
    // register was open.
    //
    // HERE, and not at the other return. This function has two exits: one
    // records a SIGNATURE on a proposal that still needs a second approver and
    // returns `AWAITING_APPROVAL`, the other applies the proposal. Only the
    // second is a human OUTCOME. Stamping at the first would record "a human
    // decided" the moment one of two reviewers signed — which is the
    // automation-bias failure `wasApplied` exists to prevent, written into the
    // permanent record.
    //
    // `status` is already exactly `'ACCEPTED' | 'EDITED'`, which is the
    // vocabulary `AiDecisionOutcome` uses, so the reviewer's edit is carried
    // rather than flattened to a plain accept.
    //
    // Keyed by THIS PROPOSAL's id, which its row carries — never by
    // `sessionRef` (an ordinary agent proposal has none, so a session-keyed
    // stamp would match nothing and report success) and never by the guard
    // digest alone (identical content shares it, so a digest-keyed stamp wrote
    // this decision onto every identical proposal's row too — #5191).
    //
    // Best-effort — a failed stamp must not undo an applied proposal, which has
    // already committed — but never silent: a stamp that lands on no row logs
    // why from inside the stamp, and one that throws is logged here.
    await runInTenantContext(ctx, (db) =>
        recordDecisionOutcomeForProposal(
            db,
            ctx,
            { proposalId: proposal.id, inputDigest: proposal.guardInputDigest },
            status,
        ),
    ).catch((err: unknown) => logStampFailure(ctx, { proposalId: proposal.id, stamp: 'proposal' }, err));
    // …and the model calls of the RUN that proposed it (#4896): a person has
    // now reviewed what that run produced. Keyed by the run id, which those
    // rows carry as `sessionRef`. One-way, so the first decision on a run's
    // proposals is the one its calls record.
    if (proposal.runId) {
        await runInTenantContext(ctx, (db) => recordDecisionOutcome(db, ctx, proposal.runId!, status)).catch(
            (err: unknown) => logStampFailure(ctx, { proposalId: proposal.id, stamp: 'run' }, err),
        );
    }

    // ═══ A RUN WAITING ON THIS PROPOSAL CONTINUES (Step 2f) ═══
    //
    // After the decision has committed, and only on this exit: a signature
    // short of the requirement is not a decision. A no-op for a proposal no
    // run waits on, and it never throws: the approval above stands whatever
    // the hook does.
    await settleDeferralForProposal(ctx, id);

    return { proposalId: id, kind, operation, createdEntityId, status };
}

/** Reject a PENDING proposal — nothing is created. */
export async function rejectAgentProposal(ctx: RequestContext, id: string): Promise<void> {
    assertCanWrite(ctx);
    const proposal = await getAgentProposal(ctx, id);
    // First, so a credential is refused as one whatever state the row is in.
    await assertPersonDecides(ctx, { entityId: proposal.id, attemptedAction: 'reject' });
    // Rejection is refused too, and the reason is not symmetry for its own
    // sake. QUARANTINED is TERMINAL — a row moved to REJECTED would leave the
    // triage listing, so "dispose of it" and "hide the evidence" would be the
    // same click. The refusal is audited identically, so an operator trying to
    // clear a quarantined row leaves a trail rather than a gap.
    if (proposal.status === 'QUARANTINED' || proposal.guardVerdict === 'QUARANTINED') {
        await refuseQuarantined(ctx, proposal, 'reject');
    }
    // And an EXPIRED proposal cannot be rejected either — see `refuseExpired`.
    // Not symmetry for its own sake: moving the row to REJECTED would overwrite
    // "nobody decided" with "somebody decided no", improving the record of a
    // queue that was too slow, which is the one direction the evidence must
    // never move on its own.
    if (isProposalExpired(proposal.expiresAt, new Date())) {
        await refuseExpired(ctx, proposal, 'reject');
    }
    // And the person whose dissent raised it does not reject it either: a
    // rejection is a decision, and "the finding I raised is not a finding" is
    // the dissenter overruling themselves out of the record.
    await assertNotDissentAuthor(ctx, proposal, 'reject');
    if (proposal.status !== 'PENDING') {
        throw badRequest(`Proposal is already ${proposal.status}`);
    }
    const overtaken = (await overtakenProposals(ctx, [proposal])).has(proposal.id);
    await runInTenantContext(ctx, async (db) => {
        const moved = await db.agentProposal.updateMany({
            where: { id, tenantId: ctx.tenantId, status: 'PENDING' },
            data: { status: 'REJECTED', reviewedByUserId: ctx.userId, reviewedAt: new Date(), overtaken },
        });
        // The claim decides (#5111). The status read above is a snapshot; an
        // approval landing between it and this write leaves nothing PENDING to
        // move. The rejection used to report success anyway, stamp the decision
        // log REJECTED over an approved proposal and write
        // AGENT_PROPOSAL_REJECTED — a record of a refusal that never happened.
        if (moved.count === 0) {
            throw staleData('This proposal was decided by someone else before your rejection landed.', {
                reason: 'PROPOSAL_ALREADY_DECIDED',
            });
        }
        // ART 14, the rejection half. In the SAME transaction as the status
        // write: a rejection recorded on the proposal but not on the decision
        // log is a register that says a human is still deciding something they
        // have already refused.
        await recordDecisionOutcomeForProposal(
            db,
            ctx,
            { proposalId: proposal.id, inputDigest: proposal.guardInputDigest },
            'REJECTED',
        );
        // …and the model calls of the run that proposed it (#4896).
        if (proposal.runId) {
            await recordDecisionOutcome(db, ctx, proposal.runId, 'REJECTED');
        }
    });
    await appendAuditEntry({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        actorType: 'USER',
        entity: 'AgentProposal',
        entityId: id,
        action: 'AGENT_PROPOSAL_REJECTED',
        requestId: ctx.requestId,
        detailsJson: { category: 'access' },
    }).catch(() => undefined);
    // A run waiting on this proposal continues with the rejection (Step 2f).
    await settleDeferralForProposal(ctx, id);
}

/** Why a proposal named in a bulk reject was not rejected. */
export type BulkRejectSkipReason =
    /** No row with that id in this tenant — deleted, or another tenant's. */
    | 'NOT_FOUND'
    /** Terminal, and rejection is refused for it — see `rejectAgentProposal`. */
    | 'QUARANTINED'
    /** Its review window closed — see `refuseExpired`. */
    | 'EXPIRED'
    /** Already decided (rejected, applied, awaiting a second signature, …). */
    | 'NOT_PENDING'
    /** The caller's own workpaper dissent raised it — see `assertNotDissentAuthor`. */
    | 'DISSENT_AUTHOR_MAY_NOT_DECIDE'
    /** It names a workpaper review this tenant does not hold — see `dissentAuthorsOf`. */
    | 'DISSENT_AUTHOR_UNKNOWN';

export interface BulkRejectResult {
    /** The ids that MOVED to REJECTED, all in one transaction. */
    rejected: string[];
    /** Every id that did not, with the reason it did not. */
    skipped: Array<{ id: string; reason: BulkRejectSkipReason }>;
}

/**
 * Reject MANY proposals in one transaction.
 *
 * ─── WHAT "ATOMIC" MEANS HERE, AND WHY IT IS NOT ALL-OR-NOTHING ──────
 *
 * The choice is between refusing the whole batch when any one row cannot be
 * rejected, and rejecting the rejectable rows while reporting the rest. This
 * takes the second, and the reason is the queue's own physics rather than a
 * preference for leniency.
 *
 * The un-rejectable states are not caller mistakes. A row expires on a clock,
 * a teammate decides one from their own tab, and the reviewer's browser is
 * working from a list rendered before any of that — the undo window the UI
 * puts in front of this call widens that gap by design. So a stale row is the
 * ORDINARY case, and all-or-nothing would let one of them veto a batch of
 * fifty, with the operator given a refusal and no way to learn which id to
 * deselect. Retrying would fail again. The queue would become unclearable by
 * exactly the rows that are already settled — the opposite of what the
 * operator asked for, in service of a consistency nobody needed: rejecting
 * forty-nine and leaving the fiftieth alone is not a partial write, it is
 * forty-nine complete decisions.
 *
 * Atomicity is therefore over the ACCEPTED SUBSET, and it is real: the
 * accepted ids move to REJECTED together with their decision-log outcomes
 * inside a single `runInTenantContext` transaction, so no batch can leave a
 * row rejected with its decision log still saying a human is deciding. The
 * refusals write the SAME audit rows the single-proposal path writes — a
 * quarantined row cleared in bulk must leave the same trail it leaves alone,
 * or bulk becomes the way to dispose of evidence quietly.
 *
 * The response names both halves. A count alone cannot tell an operator WHICH
 * of their fifty survived, and a caller that receives only a number has to
 * re-fetch to find out — so the ids and the per-id reasons are the shape, and
 * the UI reconciles against them.
 */
export async function bulkRejectAgentProposals(
    ctx: RequestContext,
    ids: string[],
): Promise<BulkRejectResult> {
    assertCanWrite(ctx);

    // De-duplicated, because a repeated id would otherwise be counted twice in
    // the result and audited twice for one decision.
    const requested = Array.from(new Set(ids));
    // The WHOLE request, with one row: the refusal is about the caller, so no
    // row is classified and none is reported as skipped.
    await assertPersonDecides(ctx, {
        entityId: 'bulk-reject',
        attemptedAction: 'bulk_reject',
        proposalCount: requested.length,
    });
    const rows = await runInTenantContext(ctx, async (db) =>
        db.agentProposal.findMany({
            // A module proposal the caller may not read is NOT_FOUND, as on
            // every other review path (`visibleProposalWhere`).
            where: { id: { in: requested }, tenantId: ctx.tenantId, ...(await visibleProposalWhere(ctx, db)) },
            select: {
                id: true,
                kind: true,
                status: true,
                guardVerdict: true,
                guardRuleIds: true,
                expiresAt: true,
                guardInputDigest: true,
                proposedBySessionRef: true,
                runId: true,
                sourceModule: true,
                moduleAction: true,
                payloadJson: true,
                createdAt: true,
            },
        }),
    );
    const byId = new Map(rows.map((r) => [r.id, r]));
    // One read for every dissent the batch holds, not one per row.
    const authors = await dissentAuthorsOf(ctx, rows);

    const now = new Date();
    const accepted: typeof rows = [];
    const skipped: BulkRejectResult['skipped'] = [];

    for (const id of requested) {
        const row = byId.get(id);
        if (!row) {
            // Absent and foreign-tenant collapse to one answer on purpose: the
            // tenant-scoped read above cannot see another tenant's row, and a
            // reply that told the two apart would confirm an id exists
            // elsewhere.
            skipped.push({ id, reason: 'NOT_FOUND' });
            continue;
        }
        if (row.status === 'QUARANTINED' || row.guardVerdict === 'QUARANTINED') {
            // The refusal AUDIT is the point, not the throw. `refuseQuarantined`
            // is the one place that row is written, so it is called here rather
            // than re-implemented; it ends in a throw that this path swallows,
            // because one refused row must not abort the others.
            await refuseQuarantined(ctx, row, 'reject').catch(() => undefined);
            skipped.push({ id, reason: 'QUARANTINED' });
            continue;
        }
        if (isProposalExpired(row.expiresAt, now)) {
            await refuseExpired(ctx, row, 'reject').catch(() => undefined);
            skipped.push({ id, reason: 'EXPIRED' });
            continue;
        }
        const author = authors.get(id) ?? null;
        const authorRefusal = dissentAuthorRefusal(ctx, author);
        if (author && authorRefusal) {
            // Bulk must not be the way round the bar: the same audited refusal.
            await refuseDissentAuthor(ctx, row, author, { refusal: authorRefusal, attemptedAction: 'reject' }).catch(
                () => undefined,
            );
            skipped.push({ id, reason: authorRefusal });
            continue;
        }
        if (row.status !== 'PENDING') {
            skipped.push({ id, reason: 'NOT_PENDING' });
            continue;
        }
        accepted.push(row);
    }

    if (accepted.length === 0) return { rejected: [], skipped };

    const acceptedIds = accepted.map((r) => r.id);
    const overtaken = await overtakenProposals(ctx, accepted);
    // ONE transaction for the whole accepted subset, status write and decision
    // log together — the same pairing `rejectAgentProposal` makes for one row,
    // for the same reason.
    const movedIds = await runInTenantContext(ctx, async (db) => {
        await db.agentProposal.updateMany({
            // The PENDING status is re-asserted inside the transaction: the
            // classification above ran on a read taken before it, so this is
            // what stops a row decided in between from being overwritten.
            where: { id: { in: acceptedIds }, tenantId: ctx.tenantId, status: 'PENDING' },
            data: { status: 'REJECTED', reviewedByUserId: ctx.userId, reviewedAt: now, overtaken: false },
        });
        // WHICH rows moved, read back rather than inferred from a count.
        //
        // The predicate above can match fewer rows than were accepted — a
        // teammate deciding one between the classification read and this write
        // is the whole reason the predicate is there — and a count says how
        // many survived without saying which. Returning the accepted list
        // anyway would put ids in `rejected` that this call did not write,
        // which is the one thing the response must never do. The stamp is this
        // call's own: nothing else carries that reviewer and that instant.
        const written = await db.agentProposal.findMany({
            where: {
                id: { in: acceptedIds },
                tenantId: ctx.tenantId,
                status: 'REJECTED',
                reviewedByUserId: ctx.userId,
                reviewedAt: now,
            },
            select: { id: true },
        });
        const ids = new Set(written.map((r) => r.id));
        const stale = written.flatMap((r) => (overtaken.has(r.id) ? [r.id] : []));
        if (stale.length > 0) await db.agentProposal.updateMany({ where: { id: { in: stale }, tenantId: ctx.tenantId }, data: { overtaken: true } });
        for (const row of accepted) {
            if (ids.has(row.id)) {
                await recordDecisionOutcomeForProposal(
                    db,
                    ctx,
                    { proposalId: row.id, inputDigest: row.guardInputDigest },
                    'REJECTED',
                );
            }
            // …and the model calls of the run that proposed it (#4896).
            if (ids.has(row.id) && row.runId) {
                await recordDecisionOutcome(db, ctx, row.runId, 'REJECTED');
            }
        }
        return ids;
    });

    const rejected = acceptedIds.filter((id) => movedIds.has(id));
    for (const id of acceptedIds) {
        // Accepted at classification time, gone by write time. It reads the
        // same to the caller as a row that was already decided when the batch
        // arrived, because that is what it now is.
        if (!movedIds.has(id)) skipped.push({ id, reason: 'NOT_PENDING' });
    }

    await Promise.all(
        rejected.map((id) =>
            appendAuditEntry({
                tenantId: ctx.tenantId,
                userId: ctx.userId,
                actorType: 'USER',
                entity: 'AgentProposal',
                entityId: id,
                action: 'AGENT_PROPOSAL_REJECTED',
                requestId: ctx.requestId,
                detailsJson: { category: 'access' },
            }).catch(() => undefined),
        ),
    );

    // Each run waiting on one of them continues with the rejection (Step 2f),
    // one hook per moved row, as the single-row path calls it.
    for (const id of rejected) await settleDeferralForProposal(ctx, id);

    return { rejected, skipped };
}
