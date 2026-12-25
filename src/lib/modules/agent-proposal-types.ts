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
    /**
     * For a proposal that changes an existing record: what the record held when
     * it was made (`null` for empty). The review then shows the two side by
     * side; a line that reads the same on both says what the change is about.
     */
    readonly before?: string | null;
}

/** Which agent made a proposal, and in which work (Islestone module 6.3e). */
export interface ModuleProposer {
    readonly agentId: string;
    /**
     * The run it was made in, by the id the module gave its request
     * (`ModuleRunRequest.id`); null where the agent worked through its own key,
     * in no run. A proposal of any other run never reaches the module's answer.
     */
    readonly runRequestId: string | null;
}

/**
 * A record an agent may be let make by itself, with nobody deciding (Islestone
 * module 6.3e). The Platform keeps the rest of the rule: the workspace's Owner
 * turned it on for this agent and this tool, the approval ladder asks nobody,
 * the guard found nothing, the agent is not stopped, and the person holds the
 * action's own key (`usecases/agent-proposal-automatic.ts`).
 */
export interface ModuleAutomaticWrites<Stored> {
    /**
     * For whom the agent may make this now, and since when it has worked for
     * them; null where a person has to decide. Asked before the write, and by
     * `apply` again inside it.
     */
    standing(ctx: RequestContext, stored: Stored, by: ModuleProposer): Promise<{ readonly userId: string; readonly since: Date } | null>;
    /**
     * Whether these two would leave the same thing twice. An agent that asks
     * for that again in the same work asks a person. Pure.
     */
    repeats(stored: Stored, earlier: Stored): boolean;
}

/** What `apply` is told of the decision it carries out. */
export interface ProposalCarriedOut {
    readonly proposalId: string;
    /** Set where nobody decided: the agent that makes it, as `ctx`'s person, and refuses where that no longer stands. */
    readonly automatic?: ModuleProposer;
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
     * The key the module's own usecase asks when a person makes this write.
     * The proposing agent's principal must hold it (the tool asks), and so must
     * the approver (the queue asks).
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
     *
     * `ctx` is the credential's own, narrowed to its scopes: a propose key
     * carries `resourceScope` and no scope that writes. So this asks only keys
     * that read; `permissionKey` was asked of the principal by the tool.
     */
    prepare(ctx: RequestContext, item: Item): Promise<Stored>;
    /**
     * Refuse, as the approver, what `apply` would refuse now: a record since
     * deleted or changed. Runs before the approval is recorded, so a refusal
     * leaves the proposal waiting; one from `apply` comes after it is spent.
     */
    check(ctx: RequestContext, stored: Stored): Promise<void>;
    /** What the reviewer is shown, in order. Pure. */
    reviewFields(stored: Stored): readonly ModuleProposalReviewField[];
    /**
     * Make what was proposed as the approver, through the module's own usecase,
     * idempotent on the proposal id. Returns the id of the record it made or
     * changed.
     */
    apply(ctx: RequestContext, stored: Stored, at: ProposalCarriedOut): Promise<{ entityId: string }>;
    /** Absent on an action whose every proposal waits for a person. */
    readonly automatic?: ModuleAutomaticWrites<Stored>;
}
