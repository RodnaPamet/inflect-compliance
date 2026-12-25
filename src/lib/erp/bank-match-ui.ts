/**
 * What the ERP bank transaction and match screens share (Inflect Business
 * P20.3): the paths they read, how they show an amount, and how a match is
 * built before it is sent. Every balance on screen is the server's decimal
 * text. The running difference of a match made by hand is worked out here in
 * whole minor units, so the person sees what is left to explain before
 * proposing; the server checks the match again and its refusal is what
 * counts.
 *
 * Client-safe: type imports only from the server.
 */
import type { listErpBankMatches, ErpBankMatchView, ErpBankSuggestionView, listErpBankMovements } from '@/app-layer/usecases/erp/bank-matches';
import type { BankTargetKind } from './bank-match-codes';
import { convertMinor, isRateText, minorAsText, parseAmountMinor, parseSignedMinor } from './ledger';
import { ERP_LEDGER_PAGE_SIZE, type Wire } from './ledger-ui';

export type BankMovementsPage = Wire<Awaited<ReturnType<typeof listErpBankMovements>>>;
export type BankMovementRow = BankMovementsPage['items'][number];
/** A transaction as the suggestions answer it: no match state beside it. */
export type BankMovementCore = Omit<BankMovementRow, 'matched' | 'pendingMatchIds' | 'suggestion'>;
export type BankSuggestionWire = Wire<ErpBankSuggestionView>;
export interface BankSuggestionsAnswer {
    movement: BankMovementCore;
    bookCurrency: string | null;
    itemsTruncated: boolean;
    suggestions: BankSuggestionWire[];
    /** Transactions of the account it may repeat, told by other statements. */
    mayRepeat: Array<Omit<BankMovementCore, 'remaining'>>;
}
export type BankMatchesPage = Wire<Awaited<ReturnType<typeof listErpBankMatches>>>;
export type BankMatchRow = BankMatchesPage['items'][number];
export type BankMatchWire = Wire<ErpBankMatchView>;
export interface BankMatchAnswer {
    match: BankMatchWire;
    replayed: boolean;
}
export interface BankAccountChoice {
    id: string;
    label: string;
    identifierTail: string;
    currency: string;
}

export const BANK_WORK_STATES = ['OPEN', 'ALL'] as const;
export type BankWorkState = (typeof BANK_WORK_STATES)[number];

export const BANK_MATCH_STATUSES = ['PROPOSED', 'APPROVED', 'REJECTED', 'UNMATCH_REQUESTED', 'UNMATCHED', 'RETURNED'] as const;
export type BankMatchStatusValue = (typeof BANK_MATCH_STATUSES)[number];
/** The match list's filter: one status, or every match. */
export const BANK_MATCH_FILTERS = [...BANK_MATCH_STATUSES, 'ALL'] as const;
export type BankMatchFilter = (typeof BANK_MATCH_FILTERS)[number];

export const BANK_MATCH_STATUS_VARIANT: Record<BankMatchStatusValue, 'neutral' | 'info' | 'success' | 'warning' | 'error'> = {
    PROPOSED: 'warning',
    APPROVED: 'success',
    REJECTED: 'neutral',
    UNMATCH_REQUESTED: 'warning',
    UNMATCHED: 'neutral',
    RETURNED: 'info',
};

/** The badge tone of a suggestion's certainty. */
export const BANK_CERTAINTY_VARIANT: Record<BankSuggestionWire['certainty'], 'neutral' | 'success' | 'warning'> = {
    STRONG: 'success',
    UNSURE: 'neutral',
    TIED: 'warning',
};

/** The filter value asked for, or the default: transactions with something unmatched. */
export function bankWorkStateOf(value: unknown): BankWorkState {
    return (BANK_WORK_STATES as readonly unknown[]).includes(value) ? (value as BankWorkState) : 'OPEN';
}

/** The filter value asked for, or the default: matches waiting for approval. */
export function bankMatchFilterOf(value: unknown): BankMatchFilter {
    return (BANK_MATCH_FILTERS as readonly unknown[]).includes(value) ? (value as BankMatchFilter) : 'PROPOSED';
}

function query(params: Record<string, string | null | undefined>): string {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
    return `?${q.toString()}`;
}

/** A book's bank transactions, newest first, a page at a time (relative to the tenant API). */
export function bankMovementsPath(bookId: string, filter: { bankAccountId?: string | null; state?: unknown }, cursor?: string | null): string {
    return `/erp/books/${bookId}/bank-movements${query({
        bankAccountId: filter.bankAccountId,
        state: bankWorkStateOf(filter.state),
        limit: String(ERP_LEDGER_PAGE_SIZE),
        cursor,
    })}`;
}

/** What one transaction may have paid. */
export function bankSuggestionsPath(movementId: string): string {
    return `/erp/bank-movements/${movementId}/suggestions`;
}

/** A book's matches, newest first, a page at a time. */
export function bankMatchesPath(bookId: string, filter: { status?: unknown }, cursor?: string | null): string {
    const status = bankMatchFilterOf(filter.status);
    return `/erp/books/${bookId}/bank-matches${query({ status: status === 'ALL' ? null : status, limit: String(ERP_LEDGER_PAGE_SIZE), cursor })}`;
}

/**
 * Keep the open record in the address (`?transaction=` or `?match=`), so a
 * reload or a shared link opens the same sheet, without leaving the list.
 */
export function writeOpenBankRecord(param: 'transaction' | 'match', id: string | null): void {
    const url = new URL(window.location.href);
    if (id) url.searchParams.set(param, id);
    else url.searchParams.delete(param);
    window.history.replaceState(window.history.state, '', url.toString());
}

/** An amount the server returned, in its currency and the reader's locale. Zero is shown as zero. */
export function bankAmountText(text: string, currency: string, locale: string): string {
    const n = Number(text);
    if (!Number.isFinite(n)) return `${text} ${currency}`;
    try {
        return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(n);
    } catch {
        return `${text} ${currency}`;
    }
}

/** Whether decimal text the server returned is zero. */
export function isZeroAmount(text: string | null): boolean {
    return text !== null && parseSignedMinor(text) === 0;
}

/** Signed decimal text without its sign. */
export function unsignedText(text: string): string {
    return text.startsWith('-') ? text.slice(1) : text;
}

/** The other sign of decimal text (`12.30` and `-12.30`). */
export function negatedText(text: string): string {
    if (isZeroAmount(text)) return text;
    return text.startsWith('-') ? text.slice(1) : `-${text}`;
}

/** A bank account as it is named everywhere on these pages. */
export function bankAccountName(account: { label: string; identifierTail: string }): string {
    return `${account.label} •••• ${account.identifierTail}`;
}

// ─── What is sent ─────────────────────────────────────────────────────────

export interface BankMatchTargetBody {
    kind: BankTargetKind;
    amount?: string;
    openItemId?: string;
    customerId?: string;
    supplierId?: string;
    accountCode?: string;
    documentRef?: string;
    returnsMatchId?: string;
}
export interface BankMatchBody {
    commandId: string;
    movements: Array<{ movementId: string; amount?: string; rate?: string }>;
    targets: BankMatchTargetBody[];
    entryDay?: string;
    fiscalReceiptRef?: string;
    note?: string;
}

/** A control account money kept on account may be written to. */
export interface PartyAccountChoice {
    code: string;
    controlKind: string;
}

/**
 * The match a suggestion proposes, ready to send as it stands, or null when
 * a person has to complete it first: open items paid in a foreign currency
 * need a rate and an exchange difference, and money kept on account needs an
 * account when the book keeps more than one for that party. A transfer in a
 * foreign currency needs one rate, the same for both of its transactions.
 */
export function suggestionBody(
    suggestion: BankSuggestionWire,
    movement: { id: string; currency: string },
    bookCurrency: string | null,
    partyAccounts: readonly PartyAccountChoice[],
    rate = '',
): Omit<BankMatchBody, 'commandId'> | null {
    if (bookCurrency === null) return null;
    const foreign = movement.currency !== bookCurrency;
    if (suggestion.kind === 'TRANSFER') {
        if (!suggestion.transferMovementId || (foreign && !isRateText(rate.trim()))) return null;
        const at = foreign ? { rate: rate.trim() } : {};
        return { movements: [{ movementId: movement.id, ...at }, { movementId: suggestion.transferMovementId, ...at }], targets: [] };
    }
    if (foreign) return null;
    if (suggestion.kind === 'RETURN') {
        return suggestion.returnsMatchId ? { movements: [{ movementId: movement.id }], targets: [{ kind: 'RETURN', returnsMatchId: suggestion.returnsMatchId }] } : null;
    }
    const targets: BankMatchTargetBody[] = suggestion.items.map((i) => ({ kind: 'OPEN_ITEM', openItemId: i.openItemId, amount: i.amount }));
    if (suggestion.onAccount) {
        const customer = suggestion.items[0]?.counterpartyKind !== 'SUPPLIER';
        const accounts = partyAccounts.filter((a) => a.controlKind === (customer ? 'RECEIVABLE' : 'PAYABLE'));
        if (accounts.length !== 1) return null;
        targets.push({
            kind: 'ON_ACCOUNT',
            amount: suggestion.onAccount.amount,
            accountCode: accounts[0].code,
            ...(customer ? { customerId: suggestion.onAccount.counterpartyId } : { supplierId: suggestion.onAccount.counterpartyId }),
        });
    }
    return { movements: [{ movementId: movement.id }], targets };
}

// ─── Matching by hand ─────────────────────────────────────────────────────

/** The lines beside open items a person may add to a match. */
export const HAND_LINE_KINDS = ['ON_ACCOUNT', 'FEE', 'DISCOUNT', 'TRANSFER', 'FX_DIFFERENCE', 'OTHER'] as const;
export type HandLineKind = (typeof HAND_LINE_KINDS)[number];

/** An open item as the picker offers it: `open` is signed as cash. */
export interface HandOpenItem {
    id: string;
    counterparty: 'CUSTOMER' | 'SUPPLIER';
    counterpartyId: string;
    documentRef: string | null;
    entryDay: string;
    dueDay: string | null;
    currency: string;
    open: string;
}
export interface HandItemLine {
    openItemId: string;
    /** Without a sign: an item is paid in its own direction. */
    amount: string;
}
export interface HandOtherLine {
    kind: HandLineKind;
    accountCode: string;
    /** `CUSTOMER:<id>` or `SUPPLIER:<id>`, for money kept on account. */
    party: string;
    direction: 'IN' | 'OUT';
    amount: string;
}
export interface HandForm {
    /** How much of the transaction is matched, without a sign; empty is all of it. */
    amount: string;
    rate: string;
    entryDay: string;
    fiscalReceiptRef: string;
    note: string;
    items: readonly HandItemLine[];
    others: readonly HandOtherLine[];
}

export const EMPTY_HAND_FORM: HandForm = { amount: '', rate: '', entryDay: '', fiscalReceiptRef: '', note: '', items: [], others: [] };

export type HandMissing = 'amount' | 'tooMuch' | 'rate' | 'lines' | 'itemAmount' | 'itemTooMuch' | 'lineAccount' | 'lineParty' | 'lineAmount' | 'balance';

export interface HandMatchContext {
    movement: { id: string; currency: string; remaining: string };
    /** The book's currency on the entry day. */
    bookCurrency: string;
    items: ReadonlyMap<string, HandOpenItem>;
}

/** Whether the transaction needs a rate to be written in the book. */
export function needsRate(ctx: Pick<HandMatchContext, 'movement' | 'bookCurrency'>): boolean {
    return ctx.movement.currency !== ctx.bookCurrency;
}

/** What the transaction brings into the books, signed, in the book's currency. */
export function handCashMinor(form: Pick<HandForm, 'amount' | 'rate'>, ctx: HandMatchContext): number | null {
    const remaining = parseSignedMinor(ctx.movement.remaining);
    if (remaining === null) return null;
    const typed = form.amount.trim();
    const taken = typed === '' ? Math.abs(remaining) : parseAmountMinor(typed);
    if (!taken) return null;
    const sign = remaining < 0 ? -1 : 1;
    if (!needsRate(ctx)) return sign * taken;
    const rate = form.rate.trim();
    return isRateText(rate) ? sign * convertMinor(taken, rate) : null;
}

/** The lines so far, signed; amounts still empty count as nothing, null when one does not read. */
export function handPaidMinor(form: Pick<HandForm, 'items' | 'others'>, ctx: HandMatchContext): number | null {
    let paid = 0;
    for (const line of form.items) {
        if (line.amount.trim() === '') continue;
        const minor = parseAmountMinor(line.amount.trim());
        if (minor === null) return null;
        paid += ctx.items.get(line.openItemId)?.open.startsWith('-') ? -minor : minor;
    }
    for (const line of form.others) {
        if (line.amount.trim() === '') continue;
        const minor = parseAmountMinor(line.amount.trim());
        if (minor === null) return null;
        paid += line.direction === 'OUT' ? -minor : minor;
    }
    return paid;
}

export interface HandTotals {
    cash: string;
    paid: string;
    /** What no line explains yet: a match is proposed only at zero. */
    difference: string;
    balanced: boolean;
}

export function handTotals(form: HandForm, ctx: HandMatchContext): HandTotals | null {
    const cash = handCashMinor(form, ctx);
    const paid = handPaidMinor(form, ctx);
    if (cash === null || paid === null) return null;
    return { cash: minorAsText(cash), paid: minorAsText(paid), difference: minorAsText(cash - paid), balanced: cash === paid };
}

/** What an item keeps open after a line pays part of it; null when the amount does not read. */
export function leftOpenAfter(item: Pick<HandOpenItem, 'open'>, amount: string): string | null {
    const open = parseSignedMinor(item.open);
    const paid = parseAmountMinor(amount.trim());
    if (open === null || paid === null || paid > Math.abs(open)) return null;
    return minorAsText(open < 0 ? open + paid : open - paid);
}

/** The amount a new item line starts with: what is still unexplained, never more than the item has open. */
export function startingItemAmount(item: Pick<HandOpenItem, 'open'>, form: HandForm, ctx: HandMatchContext): string {
    const open = parseSignedMinor(item.open) ?? 0;
    const cash = handCashMinor(form, ctx);
    const paid = handPaidMinor(form, ctx);
    const left = cash === null || paid === null ? 0 : cash - paid;
    const same = left !== 0 && left < 0 === open < 0;
    return minorAsText(same ? Math.min(Math.abs(open), Math.abs(left)) : Math.abs(open));
}

/** The amount and direction a new line starts with: the difference still to explain. */
export function startingLine(kind: HandLineKind, form: HandForm, ctx: HandMatchContext): HandOtherLine {
    const totals = handTotals(form, ctx);
    const left = totals && !totals.balanced ? totals.difference : null;
    return {
        kind,
        accountCode: '',
        party: '',
        direction: (left ?? ctx.movement.remaining).startsWith('-') ? 'OUT' : 'IN',
        amount: left ? unsignedText(left) : '',
    };
}

/** The body the route takes, or the first thing missing. */
export function handMatchBody(form: HandForm, ctx: HandMatchContext, commandId: string): { ok: true; body: BankMatchBody } | { ok: false; missing: HandMissing } {
    const remaining = parseSignedMinor(ctx.movement.remaining) ?? 0;
    const typed = form.amount.trim();
    if (typed !== '') {
        const taken = parseAmountMinor(typed);
        if (taken === null) return { ok: false, missing: 'amount' };
        if (taken > Math.abs(remaining)) return { ok: false, missing: 'tooMuch' };
    }
    const foreign = needsRate(ctx);
    if (foreign && !isRateText(form.rate.trim())) return { ok: false, missing: 'rate' };
    if (form.items.length + form.others.length === 0) return { ok: false, missing: 'lines' };
    const targets: BankMatchTargetBody[] = [];
    for (const line of form.items) {
        const item = ctx.items.get(line.openItemId);
        const minor = parseAmountMinor(line.amount.trim());
        if (!item || minor === null) return { ok: false, missing: 'itemAmount' };
        if (minor > Math.abs(parseSignedMinor(item.open) ?? 0)) return { ok: false, missing: 'itemTooMuch' };
        targets.push({ kind: 'OPEN_ITEM', openItemId: line.openItemId, amount: minorAsText(item.open.startsWith('-') ? -minor : minor) });
    }
    for (const line of form.others) {
        const minor = parseAmountMinor(line.amount.trim());
        if (line.kind === 'ON_ACCOUNT' && line.party === '') return { ok: false, missing: 'lineParty' };
        if (line.accountCode === '') return { ok: false, missing: 'lineAccount' };
        if (minor === null) return { ok: false, missing: 'lineAmount' };
        const [party, partyId] = line.party.split(':');
        targets.push({
            kind: line.kind,
            accountCode: line.accountCode,
            amount: minorAsText(line.direction === 'OUT' ? -minor : minor),
            ...(line.kind === 'ON_ACCOUNT' ? (party === 'SUPPLIER' ? { supplierId: partyId } : { customerId: partyId }) : {}),
        });
    }
    if (!handTotals(form, ctx)?.balanced) return { ok: false, missing: 'balance' };
    const receipt = form.fiscalReceiptRef.trim();
    const note = form.note.trim();
    return {
        ok: true,
        body: {
            commandId,
            movements: [
                {
                    movementId: ctx.movement.id,
                    ...(typed === '' ? {} : { amount: minorAsText(remaining < 0 ? -(parseAmountMinor(typed) as number) : (parseAmountMinor(typed) as number)) }),
                    ...(foreign ? { rate: form.rate.trim() } : {}),
                },
            ],
            targets,
            ...(form.entryDay ? { entryDay: form.entryDay } : {}),
            ...(receipt ? { fiscalReceiptRef: receipt } : {}),
            ...(note ? { note } : {}),
        },
    };
}

/** The day a match is posted on: the day asked for, else the latest day it touches. */
export function handEntryDay(form: Pick<HandForm, 'entryDay' | 'items'>, bookingDay: string, items: ReadonlyMap<string, HandOpenItem>): string {
    if (form.entryDay) return form.entryDay;
    return form.items.reduce((day, line) => {
        const entry = items.get(line.openItemId)?.entryDay ?? '';
        return entry > day ? entry : day;
    }, bookingDay);
}

/** A match made by hand that starts from a suggestion a person has to complete. */
export function handFormFromSuggestion(suggestion: BankSuggestionWire): HandForm {
    const supplier = suggestion.items[0]?.counterpartyKind === 'SUPPLIER';
    return {
        ...EMPTY_HAND_FORM,
        items: suggestion.items.map((i) => ({ openItemId: i.openItemId, amount: unsignedText(i.amount) })),
        others: suggestion.onAccount
            ? [
                  {
                      kind: 'ON_ACCOUNT',
                      accountCode: '',
                      party: `${supplier ? 'SUPPLIER' : 'CUSTOMER'}:${suggestion.onAccount.counterpartyId}`,
                      direction: suggestion.onAccount.amount.startsWith('-') ? 'OUT' : 'IN',
                      amount: unsignedText(suggestion.onAccount.amount),
                  },
              ]
            : [],
    };
}
