/**
 * The shape of a module's proposal actions (Inflect Business P11.3c3; U25).
 *
 * An agent in a workspace that holds a module may propose the module's
 * records, and a person decides. A proposal action is the module's own
 * declaration of one such record: the agent tool that proposes it, what an
 * item looks like, what the queue stores and shows the reviewer, and what
 * approving it does. Approving runs the module's own usecase AS THE APPROVER,
 * so an approved proposal passes exactly the checks the person's own action
 * would (Architecture.md, U25).
 *
 * The proposal queue (`src/app-layer/usecases/agent-proposals.ts`) is the
 * only caller. It stores each proposal as kind `MODULE`, naming the module and
 * the action on the row, and never reads a module's tables itself.
 */
import type { z } from 'zod';
import type { RequestContext } from '@/app-layer/types';
import type { PermissionKey } from '@/lib/security/permission-key';

/** One line of what the reviewer is shown: a field name and its value. */
export interface ModuleProposalReviewField {
    /**
     * A field label key under `agents.proposals.field` (`PROPOSAL_FIELD_NAMES`
     * in `src/lib/agentic/proposal-labels.ts`), and a key of the stored payload.
     */
    readonly field: string;
    /** As shown, or `null` when the proposal leaves it empty. */
    readonly value: string | null;
}

export interface ModuleProposalAction<Item = unknown, Stored extends Record<string, unknown> = Record<string, unknown>> {
    /**
     * Unique within its module, lower case (`task`); stored as
     * `AgentProposal.moduleAction` and held to `^[a-z][a-z_]{0,39}$` by a CHECK.
     */
    readonly action: string;
    /** The agent tool that proposes it, named for the module (`crm_propose_task`). */
    readonly toolName: string;
    /** What the model is told the tool does, and the shape of an item. */
    readonly description: string;
    /** The record, as the tool's input and result name it ("CRM follow-up task"). */
    readonly itemNoun: string;
    /**
     * The key the module's own usecase asks when a person creates the record.
     * The proposing agent's principal must hold it, and so must the approver.
     */
    readonly permissionKey: PermissionKey;
    /**
     * Further keys the usecase asks beside `permissionKey` (ERP's restricted
     * bank key), asked of the proposer and the approver in the same places.
     */
    readonly alsoRequires?: readonly PermissionKey[];
    /**
     * Set where the agent reads data the queue's readers may not: its
     * rationale is free text written from that data, so it is dropped before
     * anything is stored, and the tool does not offer the argument.
     */
    readonly withholdsRationale?: true;
    /**
     * Set where approving does less than a reviewer may expect: the review
     * shows `agents.proposals.approvalNote.<MODULE>_<action>` above Approve.
     */
    readonly explainsApproval?: true;
    /** The module's READ scope an API key needs beside `mcp:propose`. */
    readonly resourceScope: { readonly resource: string; readonly action: 'read' };
    /** The human route the permission mirrors, for the audit trail. */
    readonly mirrors: string;
    /** An item as the agent sends it, strict. */
    readonly itemSchema: z.ZodType<Item>;
    /**
     * The payload the queue stores and approval reads back, strict. Its keys
     * are field names (`PROPOSAL_FIELD_NAMES`), so the review shows each one.
     */
    readonly storedSchema: z.ZodType<Stored>;
    /**
     * Read what the item names, as the proposer may see it, and return what is
     * stored. Throws when the proposer may not propose it. Runs before the
     * queue's content guards, which then scan and sanitise what it returns.
     */
    prepare(ctx: RequestContext, item: Item): Promise<Stored>;
    /** What the reviewer is shown, in order. Pure. */
    reviewFields(stored: Stored): readonly ModuleProposalReviewField[];
    /**
     * Asked as the approver before the signature and the claim, so a proposal
     * that no longer holds is refused while it is still pending. The claim is
     * never handed back, so a refusal from `apply` would leave an approved
     * proposal with no record behind it. Reads only.
     */
    beforeApprove?(ctx: RequestContext, stored: Stored): Promise<void>;
    /**
     * Create the record as the approver, through the module's own usecase,
     * idempotent on the proposal id. Returns the created record's id.
     */
    apply(ctx: RequestContext, stored: Stored, at: { readonly proposalId: string }): Promise<{ entityId: string }>;
}
