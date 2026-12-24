/**
 * The ERP module's proposal actions (Inflect Business P20.2b; U25).
 *
 * In a workspace that holds ERP, an agent may propose which open items one
 * bank transaction paid through `erp_propose_bank_match`. The proposal joins
 * the ONE review queue, and nothing in the books changes when a person
 * approves it: approving STAGES a bank match in that person's name, marked as
 * an agent's, and a DIFFERENT person who may approve in the books decides the
 * match itself. Only that second decision posts or allocates anything.
 *
 * Bank data is a restricted key (`erp.bank_view`, owner decision U20) that
 * only a person holds. The proposer must hold it on the run's own authority,
 * so `prepare` asks the context and not only the run's principal: an API key
 * whose creator holds it is still refused. The approver must hold it too.
 *
 * The queue is read by everybody who may read the books, so a proposal stores
 * no bank data (`ErpBankMatchProposal`). The read tools return none either,
 * and the agent's rationale is not kept, so free text cannot carry any in.
 *
 * The registry (`src/lib/modules/agent-proposals.ts`) imports this list
 * through a seam; the tool's name is copied into the leaf catalogue
 * (`MCP_MODULE_PROPOSE_TOOL_NAMES`), and a unit test holds the copies equal.
 * Nothing here may load a model SDK or any runtime code of the engine. The
 * bank usecases are loaded only when a proposal is made or approved.
 */
import { z } from 'zod';

import type { ModuleProposalAction } from '../agent-proposal-types';

const id = z.string().min(1).max(64);
/** Signed decimal text; the usecase checks the precision and the range. */
const amount = z.string().min(1).max(20);

/** A match as the agent proposes it: one transaction and what it paid. */
const ErpBankMatchProposalItem = z
    .object({
        bookId: id,
        bankTransactionId: id,
        openItems: z.array(z.object({ openItemId: id, amount }).strict()).min(1).max(20),
    })
    .strict();
type ErpBankMatchProposalItem = z.infer<typeof ErpBankMatchProposalItem>;

/** A match as the queue stores it. Strict, so nothing the bank said can join it. */
const ErpBankMatchProposalStored = z
    .object({
        book: z.object({ id, name: z.string().min(1).max(300) }).strict(),
        movementId: id,
        total: amount,
        currency: z.string().length(3),
        openItems: z
            .array(
                z
                    .object({ openItemId: id, documentRef: z.string().max(200).nullable(), counterparty: z.string().max(300), amount })
                    .strict(),
            )
            .min(1)
            .max(20),
    })
    .strict();
type ErpBankMatchProposalStored = z.infer<typeof ErpBankMatchProposalStored>;

const bankMatchProposal: ModuleProposalAction<ErpBankMatchProposalItem, ErpBankMatchProposalStored> = {
    action: 'bank_match',
    toolName: 'erp_propose_bank_match',
    description:
        'Propose which open items one or more bank transactions paid, for human review. Each item: bookId, ' +
        'bankTransactionId, and openItems: 1 to 20 of { openItemId, amount }, the amount as decimal text signed ' +
        'as cash (money in is positive, money out is negative). The amounts must add up to exactly what the ' +
        'transaction still holds unmatched. Find transactions with erp_list_unmatched_bank_transactions and ' +
        'open items with erp_suggest_bank_matches. Leave out a transaction that already has pendingMatchIds. ' +
        'Nothing is posted and no invoice is settled: a person who approves the proposal only stages a match, ' +
        'and a different person then decides that match in the books. No rationale is kept, because the ' +
        'reviewers may not all see bank data. Returns pending proposal ids.',
    itemNoun: 'bank match',
    permissionKey: 'erp_accounting.accounting_manage',
    alsoRequires: ['erp.bank_view'],
    withholdsRationale: true,
    explainsApproval: true,
    resourceScope: { resource: 'erp_accounting', action: 'read' },
    mirrors: 'POST /api/t/:slug/erp/books/:bookId/bank-matches',
    itemSchema: ErpBankMatchProposalItem,
    storedSchema: ErpBankMatchProposalStored,

    async prepare(ctx, item) {
        const { readErpBankMatchProposalTarget } = await import('@/app-layer/usecases/erp/bank-matches');
        return readErpBankMatchProposalTarget(ctx, {
            bookId: item.bookId,
            movementId: item.bankTransactionId,
            openItems: item.openItems,
        });
    },

    reviewFields(stored) {
        return [
            { field: 'book', value: stored.book.name },
            {
                field: 'openItems',
                value: stored.openItems
                    .map((i) => [i.documentRef, i.counterparty, `${i.amount} ${stored.currency}`].filter(Boolean).join(' · '))
                    .join('\n'),
            },
            { field: 'total', value: `${stored.total} ${stored.currency}` },
            { field: 'movementId', value: stored.movementId },
        ];
    },

    async beforeApprove(ctx, stored) {
        const { assertErpBankMatchProposalHolds } = await import('@/app-layer/usecases/erp/bank-matches');
        await assertErpBankMatchProposalHolds(ctx, stored);
    },

    async apply(ctx, stored, at) {
        const { proposeErpBankMatch } = await import('@/app-layer/usecases/erp/bank-matches');
        const { match } = await proposeErpBankMatch(
            ctx,
            stored.book.id,
            {
                // One proposal stages one match, however often its approval is retried.
                commandId: `agent-proposal-${at.proposalId}`,
                movements: [{ movementId: stored.movementId, amount: stored.total }],
                targets: stored.openItems.map((i) => ({ kind: 'OPEN_ITEM' as const, openItemId: i.openItemId, amount: i.amount })),
            },
            { source: 'AGENT' },
        );
        return { entityId: match.id };
    },
};

/** Every proposal action ERP declares, in the order a catalogue lists them. */
export const ERP_AGENT_PROPOSALS: readonly ModuleProposalAction[] = [
    bankMatchProposal as unknown as ModuleProposalAction,
];
