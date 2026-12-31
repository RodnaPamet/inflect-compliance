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
import type { PrismaTx } from '@/lib/db-context';
import type { McpToolCaller } from '@/lib/mcp/tools/types';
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

/** What a module is told of an agent's proposal as it is queued (`ModuleProposalAction.queued`). */
export interface ProposalQueued {
    readonly proposalId: string;
    readonly by: ModuleProposer;
    /** What that run is about, as the module named it in its request (`ModuleRunRequest.subjectId`); null in no run. */
    readonly runSubjectId: string | null;
    /**
     * The agent's reason, where the module may show it to whoever sees the
     * record; null where the agent gave none, and where the text may not leave the
     * review: the content guard refused the proposal, the run read what is a
     * person's own elsewhere, or the agent worked through a key of its own, whose
     * other reads nothing here knows.
     */
    readonly rationale: string | null;
}

/**
 * What became of a record that a proposal would change: it reads as proposed already
 * (`CARRIED_OUT`); it holds something else than the proposal was made against (`moved`, with
 * the names its audit entries give the change: a field in `changedFields`, or an action); or
 * nothing of the kind, and `check` says whether the proposal still stands.
 */
export type ProposalOvertaken = 'CARRIED_OUT' | { moved: string; named: readonly string[] } | null;

export interface ModuleProposalAction<Item = unknown, Stored extends Record<string, unknown> = Record<string, unknown>, Shown extends Record<string, unknown> = Stored> {
    /**
     * Unique within its module, lower case (`task`); stored as
     * `AgentProposal.moduleAction` and held to `^[a-z][a-z_]{0,39}$` by a CHECK.
     */
    readonly action: string;
    /** The agent tool that proposes it, named for the module (`crm_propose_task`). */
    readonly toolName: string;
    /**
     * `false` while this release only READS such proposals: every screen, the
     * decision and the write know the action, and nothing offers its tool to a
     * model, in no catalogue, grant, template or engine. A proposal is written by
     * whichever container answers and read by any, so a new action's readers
     * ship one release before its writer; the release after takes this out and
     * adds the tool's name to the leaf catalogue (`MCP_MODULE_PROPOSE_TOOL_NAMES`).
     * Absent: offered.
     */
    readonly offered?: false;
    /**
     * A skill of the module's own (`skills/<m>-<name>`) this tool stands behind:
     * it is offered only while the skill's evaluation record passes the mount
     * gate for the skill's exact text (Islestone module 6.6e;
     * `src/lib/mcp/mount-gated-tools.ts`). Until then nobody is offered it,
     * granted it or can call it, and committing the record opens it, with no
     * change here. Of the two marks each closes the tool by itself: `offered`
     * waits for a release, this for evidence. A proposal already queued is read
     * and decided whatever the record says.
     */
    readonly behindSkill?: string;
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
    /**
     * Set where a flat list of fields is a poor way to read the proposal: the
     * review hands the payload, as it is shown, to the module's own drawing of it
     * (`src/components/agentic/module-proposal-previews.tsx`). `reviewFields`
     * still holds every text of it, since they stand in while the drawing loads
     * or when it cannot, and are what the queue scans before it shows anything.
     */
    readonly drawsReview?: true;
    /**
     * One fixed sentence the tool adds to its answer when it queued something:
     * what the caller has to know about a proposal of this kind that waits. The
     * answer is not scanned for injection, since it holds nothing but the
     * product's own words (`PROPOSE_RESULT_FIELDS`), so this names no record and
     * repeats nothing of the item.
     */
    readonly whileItWaits?: string;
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
     *
     * `by`: whether the product's assistant asks, for a person in their own
     * session, as a tool of the module is told when it reads. Without it the
     * caller is not the assistant.
     */
    prepare(ctx: RequestContext, item: Item, by?: McpToolCaller): Promise<Stored>;
    /**
     * Set where the module keeps a record of an agent's work and this belongs in
     * it: write it down, in the transaction that queues the proposal, so that
     * neither stands without the other. A failure is that transaction's. Asked for
     * an agent's own work alone, in a run the module asked for or through a key of
     * the agent's own. Answers what is left for after the commit, which never throws.
     */
    queued?(db: PrismaTx, ctx: RequestContext, stored: Stored, at: ProposalQueued): Promise<() => Promise<void>>;
    /**
     * Refuse, as the approver, what `apply` would refuse now: a record since
     * deleted or changed. Runs before the approval is recorded, so a refusal
     * leaves the proposal waiting; one from `apply` comes after it is spent.
     */
    check(ctx: RequestContext, stored: Stored): Promise<void>;
    /**
     * Whether the record overtook this, asked as whoever refuses it, where `check` alone
     * cannot say whether refusing it is a word on what was proposed.
     */
    overtaken?(ctx: RequestContext, stored: Stored): Promise<ProposalOvertaken>;
    /**
     * Set where two reviewers may not be shown the same: what each of these
     * payloads is to the caller, by the module's own rules as they are now, in
     * the caller's transaction and in the order given. Every review asks it, and
     * a row it was not asked for is unreadable rather than shown as stored.
     */
    shownTo?(db: PrismaTx, ctx: RequestContext, stored: readonly Stored[]): Promise<readonly Shown[]>;
    /** What the reviewer is shown, in order: from what {@link shownTo} answered where the action has it, else from the payload. Pure. */
    reviewFields(shown: Shown): readonly ModuleProposalReviewField[];
    /**
     * Make what was proposed as the approver, through the module's own usecase,
     * idempotent on the proposal id. Returns the id of the record it made or
     * changed.
     */
    apply(ctx: RequestContext, stored: Stored, at: ProposalCarriedOut): Promise<{ entityId: string }>;
    /** Absent on an action whose every proposal waits for a person. */
    readonly automatic?: ModuleAutomaticWrites<Stored>;
}
