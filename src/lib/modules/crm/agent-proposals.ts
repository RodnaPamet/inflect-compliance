/**
 * The CRM module's proposal actions (Inflect Business P11.3c3; U25).
 *
 * In a workspace that holds CRM, an agent may propose a follow-up task on an
 * account (and, optionally, one of its deals) through `crm_propose_task`. The
 * proposal joins the ONE review queue; nothing is created until a person
 * approves it, and approving runs `createCrmTask` as the approver, the same
 * usecase and the same checks as their own "Add task", with the approver as
 * the task's assignee. Approving twice, or retrying an approval, opens one
 * task: the create is keyed by the proposal.
 *
 * What a proposal may name is read when it is made, as the proposer may see
 * it: a private account is refused, because every reviewer of the queue reads
 * the proposal and a private record is its owner's alone. The account and deal
 * names are stored for the reviewer; ids decide.
 *
 * The registry (`src/lib/modules/agent-proposals.ts`) imports this list
 * through a seam; the tool's name is copied into the leaf catalogue
 * (`MCP_MODULE_PROPOSE_TOOL_NAMES`), and a unit test holds the copies equal.
 * Nothing here may load a model SDK or any runtime code of the engine. The
 * review surfaces read this list for its schemas and fields, so the task
 * usecases are loaded only when a proposal is made or approved, as CRM's jobs
 * load theirs.
 */
import { z } from 'zod';

import { CrmTaskDeadlineBody } from '@/app-layer/schemas/crm/task.schemas';
import type { ModuleProposalAction } from '../agent-proposal-types';

const id = z.string().min(1).max(64);
const name = z.string().min(1).max(300);

/** A follow-up as the agent proposes it. */
const CrmTaskProposalItem = z
    .object({
        accountId: id,
        dealId: id.nullable().optional(),
        title: z.string().min(1).max(300),
        description: z.string().max(10_000).nullable().optional(),
        due: CrmTaskDeadlineBody.nullable().optional(),
    })
    .strict();
type CrmTaskProposalItem = z.infer<typeof CrmTaskProposalItem>;

/** A follow-up as the queue stores it: the item checked, with the names the reviewer reads. */
const CrmTaskProposalStored = z
    .object({
        account: z.object({ id, name }).strict(),
        deal: z.object({ id, name }).strict().nullable(),
        title: z.string().min(1).max(300),
        description: z.string().max(10_000).nullable(),
        due: z
            .discriminatedUnion('kind', [
                z.object({ kind: z.literal('DATE'), on: z.string().max(10), timeZone: z.string().min(1).max(64) }).strict(),
                z
                    .object({ kind: z.literal('TIME'), at: z.string().datetime({ offset: true }), timeZone: z.string().min(1).max(64) })
                    .strict(),
            ])
            .nullable(),
    })
    .strict();
type CrmTaskProposalStored = z.infer<typeof CrmTaskProposalStored>;

const taskProposal: ModuleProposalAction<CrmTaskProposalItem, CrmTaskProposalStored> = {
    action: 'task',
    toolName: 'crm_propose_task',
    description:
        'Propose one or more CRM follow-up TASKS for human approval (NOT created). ' +
        'Each item: accountId (required, a team account, never a private one), dealId ' +
        '(optional, a deal at that account), title (required, max 300 characters), ' +
        'description (optional), due (optional: { kind: "DATE", on: "YYYY-MM-DD" } or ' +
        '{ kind: "TIME", at: an ISO 8601 time with offset }, each with an optional IANA ' +
        'timeZone). Find accounts and deals with crm_list_deals. The task is created ' +
        'only when a person approves it, and is theirs to do. Returns pending proposal ids.',
    itemNoun: 'CRM follow-up task',
    permissionKey: 'crm.accounts_manage',
    resourceScope: { resource: 'crm', action: 'read' },
    mirrors: 'POST /api/t/:slug/crm/tasks',
    itemSchema: CrmTaskProposalItem,
    storedSchema: CrmTaskProposalStored,

    async prepare(ctx, item) {
        const { readCrmTaskProposalTarget } = await import('@/app-layer/usecases/crm/tasks');
        return readCrmTaskProposalTarget(ctx, {
            accountId: item.accountId,
            dealId: item.dealId ?? null,
            title: item.title,
            description: item.description ?? null,
            deadline: item.due ?? null,
        });
    },

    async check(ctx, stored) {
        const { readCrmTaskProposalTarget } = await import('@/app-layer/usecases/crm/tasks');
        const { account, deal, title, description, due } = stored;
        await readCrmTaskProposalTarget(ctx, { accountId: account.id, dealId: deal?.id ?? null, title, description, deadline: due }, { approving: true });
    },

    reviewFields(stored) {
        const due = stored.due === null
            ? null
            : stored.due.kind === 'DATE'
                ? `${stored.due.on} (${stored.due.timeZone})`
                : `${stored.due.at} (${stored.due.timeZone})`;
        return [
            { field: 'title', value: stored.title },
            { field: 'account', value: stored.account.name },
            { field: 'deal', value: stored.deal?.name ?? null },
            { field: 'due', value: due },
            { field: 'description', value: stored.description },
        ];
    },

    async apply(ctx, stored, at) {
        const { createCrmTask } = await import('@/app-layer/usecases/crm/tasks');
        const { task } = await createCrmTask(ctx, {
            accountId: stored.account.id,
            dealId: stored.deal?.id ?? null,
            title: stored.title,
            description: stored.description,
            deadline: stored.due,
            // One proposal opens one task, however often its approval is retried.
            createKey: `agent-proposal-${at.proposalId}`,
        });
        return { entityId: task.id };
    },
};

/** Every proposal action CRM declares, in the order a catalogue lists them. */
export const CRM_AGENT_PROPOSALS: readonly ModuleProposalAction[] = [
    taskProposal as unknown as ModuleProposalAction,
];
