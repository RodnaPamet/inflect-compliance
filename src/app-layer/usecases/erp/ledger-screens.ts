/**
 * What the ERP ledger screens may offer (Inflect Business P15.3b), decided
 * here on the server the way the ledger usecases decide it, so a page never
 * shows a button the API would refuse. Every write on the ledger is a
 * person's act (`assertErpPerson`): an API key, an agent or a job is offered
 * nothing. Pure: reads only the context and the rows it is given.
 *
 * The bank screens (P20.3) ask here too. Their key, `erp.bank_view`, is held
 * by a person and by no role, and it comes BESIDE the accounting keys: seeing
 * a bank account takes both, and so does every act on one.
 *
 * @module usecases/erp/ledger-screens
 */
import type { RequestContext } from '@/app-layer/types';
import { ERP_POSTING_ACTIVE } from '@/lib/erp/posting-brake';
import { holdsErpKey, isErpPerson } from './policy';

/** Why a draft is not offered for posting to this reader. */
export type ErpPostBlock = 'POSTING_PAUSED' | 'PERIOD_CLOSED' | 'SECOND_PERSON' | 'OPENING_UNMATCHED' | 'NOT_ACCOUNTANT';

export interface ErpLedgerAffordances {
    /** Draft a manual journal in the book. */
    draft: boolean;
    /** Posting is not paused (`ERP_POSTING_ACTIVE`). */
    postingActive: boolean;
}

/** What the reader may do with a book's ledger. */
export function erpLedgerAffordances(ctx: RequestContext, book: { status: string } | null): ErpLedgerAffordances {
    return {
        draft: book !== null && book.status === 'OPEN' && isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage'),
        postingActive: ERP_POSTING_ACTIVE,
    };
}

export interface ErpJournalAffordanceInput {
    status: string;
    kind: string;
    restricted: boolean;
    draftedByUserId: string | null;
    reversal: { id: string } | null;
    openingReview: { matched: boolean } | null;
    source: { documentType: string } | null;
}

export interface ErpJournalAffordances {
    post: boolean;
    discard: boolean;
    reverse: boolean;
    /** Why a draft is not offered for posting, when it is not. */
    postBlock: ErpPostBlock | null;
}

/**
 * What the reader may do with one journal: post or discard a draft, reverse
 * a posted journal that is not itself a reversal and has none. A restricted
 * journal (a reversal, an opening, a restricted account) is posted by a
 * person holding `accounting_approve` who did not draft it.
 */
export function erpJournalAffordances(
    ctx: RequestContext,
    journal: ErpJournalAffordanceInput,
    book: { status: string; periodOpen: boolean },
): ErpJournalAffordances {
    const manage = isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage');
    const isDraft = journal.status === 'DRAFT';
    let postBlock: ErpPostBlock | null = null;
    if (isDraft) {
        const selfDrafted = journal.draftedByUserId !== null && journal.draftedByUserId === ctx.userId;
        if (!manage) postBlock = 'NOT_ACCOUNTANT';
        else if (!ERP_POSTING_ACTIVE) postBlock = 'POSTING_PAUSED';
        else if (!book.periodOpen) postBlock = 'PERIOD_CLOSED';
        else if (journal.restricted && (selfDrafted || !holdsErpKey(ctx, 'accounting_approve'))) postBlock = 'SECOND_PERSON';
        else if (journal.openingReview !== null && !journal.openingReview.matched) postBlock = 'OPENING_UNMATCHED';
    }
    return {
        post: isDraft && postBlock === null,
        discard: isDraft && manage,
        reverse: journal.status === 'POSTED' && journal.kind !== 'REVERSAL' && journal.reversal === null && manage && book.status === 'OPEN'
            // A pay run's journal goes back only by a correction of the pay run.
            && journal.source?.documentType !== 'PAY_RUN',
        postBlock: isDraft ? postBlock : null,
    };
}

/** Whether the reader may open a bank screen: `assertErpBank(ctx, 'view')` without its denial row. */
export function mayReadErpBank(ctx: RequestContext): boolean {
    return holdsErpKey(ctx, 'view') && ctx.appPermissions?.erp?.bank_view === true;
}

export interface ErpBankAffordances {
    /** Connect an account, import and decide its lines, keep mapping profiles, read, pause or revoke a feed. */
    manage: boolean;
    /** Connect a feed under a consent, accept a gap, and correct what was taken for one transaction. */
    approve: boolean;
    /** Take a closed account back into use. */
    reopen: boolean;
}

/**
 * What the reader may do with a bank account, or with the accounts of a book.
 * A person's acts only, on a book that is open or an account that is in use.
 */
export function erpBankAffordances(ctx: RequestContext, subject: { status: string } | null): ErpBankAffordances {
    const person = isErpPerson(ctx) && mayReadErpBank(ctx);
    const live = person && (subject?.status === 'OPEN' || subject?.status === 'ACTIVE');
    return {
        manage: live && holdsErpKey(ctx, 'accounting_manage'), approve: live && holdsErpKey(ctx, 'accounting_approve'),
        reopen: person && subject?.status === 'CLOSED' && holdsErpKey(ctx, 'accounting_manage'),
    };
}
