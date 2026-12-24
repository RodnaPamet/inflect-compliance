/**
 * What a bank transaction probably paid (Inflect Business P20.2), pure.
 *
 * Each proposal carries the EVIDENCE it rests on as closed codes, a score
 * that only orders proposals, and how sure it is:
 *
 * - `STRONG`: the payment names the document and its amount or payer agrees,
 *   and no other proposal for the transaction is as good;
 * - `UNSURE`: something points there, not enough to say so;
 * - `TIED`: another proposal is exactly as good. Two invoices of one amount
 *   from one customer are told apart by a person, never by their order.
 *
 * Nothing here decides or posts. The caller shows every proposal with its
 * reasons and what would be left open; a person proposes a match and another
 * approves it.
 *
 * Amounts are in minor units, signed as CASH: money in is positive. An open
 * receivable is therefore positive (it is paid by money in) and an open
 * payable negative.
 *
 * @module lib/erp/bank-matching
 */
import { daysBetween } from './open-items';
import { referenceKey } from './bank-identity';

export const BANK_MATCH_REASONS = [
    'REFERENCE', 'AMOUNT_EXACT', 'AMOUNT_PARTIAL', 'AMOUNT_OVER', 'AMOUNT_COMBINED', 'COUNTERPARTY_ACCOUNT', 'COUNTERPARTY_NAME',
    'DATE_NEAR', 'CURRENCY_DIFFERS', 'OWN_ACCOUNTS', 'REVERSES_PAYMENT', 'CHOSEN_BY_HAND',
] as const;
export type BankMatchReason = (typeof BANK_MATCH_REASONS)[number];

export const BANK_TARGET_KINDS = ['OPEN_ITEM', 'ON_ACCOUNT', 'FEE', 'DISCOUNT', 'FX_DIFFERENCE', 'TRANSFER', 'OTHER', 'RETURN'] as const;
export type BankTargetKind = (typeof BANK_TARGET_KINDS)[number];

export const BANK_REJECTION_CODES = ['WRONG_ITEM', 'WRONG_AMOUNT', 'DUPLICATE', 'NOT_ENOUGH_EVIDENCE', 'OTHER'] as const;
export type BankRejectionCode = (typeof BANK_REJECTION_CODES)[number];

export const BANK_UNMATCH_CODES = ['WRONG_ITEM', 'WRONG_AMOUNT', 'DUPLICATE', 'WRONG_ACCOUNT', 'OTHER'] as const;
export type BankUnmatchCode = (typeof BANK_UNMATCH_CODES)[number];

/** Points per reason. Order only: a score is never a probability. */
const POINTS: Record<BankMatchReason, number> = {
    REFERENCE: 45, AMOUNT_EXACT: 25, AMOUNT_COMBINED: 20, COUNTERPARTY_ACCOUNT: 15, COUNTERPARTY_NAME: 10, DATE_NEAR: 5,
    AMOUNT_PARTIAL: 3, AMOUNT_OVER: 2, OWN_ACCOUNTS: 40, REVERSES_PAYMENT: 40, CURRENCY_DIFFERS: 0, CHOSEN_BY_HAND: 0,
};

/** The score of a set of reasons, 0 to 100. */
export function matchScore(reasons: readonly BankMatchReason[]): number {
    return Math.min(100, [...new Set(reasons)].reduce((n, r) => n + POINTS[r], 0));
}

export interface MatchMovement {
    readonly id: string;
    readonly bankAccountId: string;
    readonly bookingDay: string;
    readonly currency: string;
    /** What no match in the books has taken yet, signed. */
    readonly remainingMinor: number;
    readonly signedMinor: number;
    readonly reference: string | null;
    readonly narrative: string | null;
    readonly payer: string | null;
    readonly payerAccountHash: string | null;
}

export interface MatchItem {
    readonly id: string;
    readonly counterpartyId: string;
    readonly counterpartyName: string;
    /** Signed as cash: a receivable positive, a payable negative. */
    readonly openMinor: number;
    readonly currency: string;
    readonly documentRef: string | null;
    readonly entryDay: string;
    readonly dueDay: string | null;
}

export interface PaidMatch {
    readonly id: string;
    /** The cash it recorded, signed, in its transaction's currency. */
    readonly cashMinor: number;
    readonly bankAccountId: string;
    readonly bookingDay: string;
    readonly reference: string | null;
    readonly externalId: string | null;
    readonly payerAccountHash: string | null;
}

export interface MatchContext {
    readonly items: readonly MatchItem[];
    /** Bank accounts each counterparty has paid from or been paid to, by earlier approved matches. */
    readonly knownAccounts: ReadonlyMap<string, ReadonlySet<string>>;
    /** Transactions still open on the book's other bank accounts. */
    readonly otherMovements: readonly MatchMovement[];
    /** The book's own bank accounts, by identifier hash. */
    readonly ownAccountHashes: ReadonlySet<string>;
    /** Approved matches a payment the other way may have returned. */
    readonly paid: readonly PaidMatch[];
    /** The book's currency on the transaction's day. */
    readonly bookCurrency: string;
}

export interface MatchSuggestion {
    readonly kind: 'ITEMS' | 'TRANSFER' | 'RETURN';
    readonly certainty: 'STRONG' | 'UNSURE' | 'TIED';
    readonly score: number;
    readonly reasons: BankMatchReason[];
    /** What each open item would be paid, signed as cash. */
    readonly items: { readonly openItemId: string; readonly amountMinor: number; readonly leavesOpenMinor: number }[];
    /** What would stay on the counterparty's account, unapplied. */
    readonly onAccount: { readonly counterpartyId: string; readonly amountMinor: number } | null;
    readonly transferMovementId: string | null;
    readonly returnsMatchId: string | null;
}

/** Words of a party's name that say nothing about who it is. */
const LEGAL_FORMS = new Set(['ООД', 'ЕООД', 'АД', 'ЕАД', 'ЕТ', 'СД', 'OOD', 'EOOD', 'AD', 'EAD', 'ET', 'LTD', 'LLC', 'GMBH', 'INC', 'SA', 'SRL', 'BV', 'THE']);

function words(text: string): Set<string> {
    return new Set((text.normalize('NFKC').toUpperCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length > 1 && !LEGAL_FORMS.has(w)));
}

/** Whether every word of a party's name stands in what the bank wrote. */
export function namesParty(partyName: string, payer: string | null): boolean {
    const wanted = words(partyName);
    const got = words(payer ?? '');
    return wanted.size > 0 && [...wanted].every((w) => got.has(w));
}

/**
 * Whether a payment's texts name a document. The number must stand on its own:
 * `12` in `INV 120` names nothing, and a number of fewer than three digits is
 * accepted only as the whole reference.
 */
export function namesDocument(documentRef: string | null, reference: string | null, narrative: string | null): boolean {
    const key = referenceKey(documentRef);
    if (!key) return false;
    const digits = key.replace(/^\D*0*/, '');
    if (referenceKey(reference) === key || (digits.length > 0 && referenceKey(reference)?.replace(/^\D*0*/, '') === digits && /^\d+$/.test(digits))) return true;
    if (!/^\d+$/.test(digits) || digits.length < 3) {
        return key.length >= 5 && [reference, narrative].some((t) => t !== null && ` ${t.normalize('NFKC').toUpperCase().replace(/[^\p{L}\p{N}]+/gu, ' ')} `.includes(` ${key} `));
    }
    const inText = new RegExp(`(^|[^0-9])0*${digits}(?![0-9])`);
    return [reference, narrative].some((t) => t !== null && inText.test(t));
}

/** Why these items and amounts fit this transaction, worked out from the evidence. */
export function evidenceFor(
    m: Pick<MatchMovement, 'bookingDay' | 'currency' | 'reference' | 'narrative' | 'payer' | 'payerAccountHash'>,
    paid: readonly { readonly item: MatchItem; readonly amountMinor: number }[],
    cashMinor: number,
    ctx: Pick<MatchContext, 'knownAccounts' | 'bookCurrency'>,
): BankMatchReason[] {
    const reasons: BankMatchReason[] = [];
    if (paid.length === 0) return reasons;
    if (paid.every((p) => namesDocument(p.item.documentRef, m.reference, m.narrative))) reasons.push('REFERENCE');
    const total = paid.reduce((n, p) => n + p.item.openMinor, 0);
    if (m.currency !== ctx.bookCurrency) reasons.push('CURRENCY_DIFFERS');
    else if (cashMinor === total) reasons.push('AMOUNT_EXACT');
    else reasons.push(Math.abs(cashMinor) < Math.abs(total) ? 'AMOUNT_PARTIAL' : 'AMOUNT_OVER');
    if (paid.length > 1) reasons.push('AMOUNT_COMBINED');
    const party = paid[0].item.counterpartyId;
    if (paid.every((p) => p.item.counterpartyId === party)) {
        if (m.payerAccountHash && ctx.knownAccounts.get(party)?.has(m.payerAccountHash)) reasons.push('COUNTERPARTY_ACCOUNT');
        if (namesParty(paid[0].item.counterpartyName, m.payer)) reasons.push('COUNTERPARTY_NAME');
    }
    if (paid.every((p) => Math.abs(daysBetween(p.item.dueDay ?? p.item.entryDay, m.bookingDay)) <= 14)) reasons.push('DATE_NEAR');
    return reasons;
}

type Draft = Omit<MatchSuggestion, 'certainty'>;

function itemsDraft(m: MatchMovement, chosen: readonly MatchItem[], ctx: MatchContext): Draft {
    const cash = m.remainingMinor;
    // Oldest due first, each paid in full while the money lasts.
    const ordered = [...chosen].sort((a, b) => ((a.dueDay ?? a.entryDay) < (b.dueDay ?? b.entryDay) ? -1 : (a.dueDay ?? a.entryDay) > (b.dueDay ?? b.entryDay) ? 1 : a.id < b.id ? -1 : 1));
    let left = Math.abs(cash);
    const sign = Math.sign(cash);
    const paid = ordered.map((item) => {
        const amount = Math.min(left, Math.abs(item.openMinor));
        left -= amount;
        return { item, amountMinor: amount === 0 ? 0 : sign * amount };
    }).filter((p) => p.amountMinor !== 0);
    const reasons = evidenceFor(m, paid, cash, ctx);
    const party = chosen[0].counterpartyId;
    return {
        kind: 'ITEMS', score: matchScore(reasons), reasons,
        items: paid.map((p) => ({ openItemId: p.item.id, amountMinor: p.amountMinor, leavesOpenMinor: p.item.openMinor - p.amountMinor })),
        // More than is owed stays on the payer's account, named, never spread.
        onAccount: left > 0 ? { counterpartyId: party, amountMinor: sign * left } : null,
        transferMovementId: null, returnsMatchId: null,
    };
}

/** The most items one combined proposal names. */
export const MAX_COMBINED_ITEMS = 20;

/**
 * Rank what a transaction may have paid, best first, at most `limit`. A
 * transaction in another currency than the book's is offered only what its
 * texts or payer name, without amounts: the rate is a person's to give.
 */
export function suggestMatches(m: MatchMovement, ctx: MatchContext, limit = 5): MatchSuggestion[] {
    if (m.remainingMinor === 0) return [];
    const sign = Math.sign(m.remainingMinor);
    const drafts: Draft[] = [];

    for (const other of ctx.otherMovements) {
        if (other.id === m.id || other.bankAccountId === m.bankAccountId || other.currency !== m.currency) continue;
        if (other.remainingMinor !== -m.remainingMinor || Math.abs(daysBetween(other.bookingDay, m.bookingDay)) > 5) continue;
        const reasons: BankMatchReason[] = ['AMOUNT_EXACT'];
        const own = [m.payerAccountHash, other.payerAccountHash].some((h) => h !== null && ctx.ownAccountHashes.has(h));
        if (own) reasons.push('OWN_ACCOUNTS');
        if (referenceKey(m.reference) !== null && referenceKey(m.reference) === referenceKey(other.reference)) reasons.push('REFERENCE');
        if (other.bookingDay === m.bookingDay) reasons.push('DATE_NEAR');
        drafts.push({ kind: 'TRANSFER', score: matchScore(reasons), reasons, items: [], onAccount: null, transferMovementId: other.id, returnsMatchId: null });
    }

    for (const p of ctx.paid) {
        if (p.bankAccountId !== m.bankAccountId || p.cashMinor !== -m.remainingMinor || m.remainingMinor !== m.signedMinor || p.bookingDay > m.bookingDay) continue;
        const named = namesDocument(p.reference, m.reference, m.narrative) || namesDocument(p.externalId, m.reference, m.narrative);
        const sameAccount = p.payerAccountHash !== null && p.payerAccountHash === m.payerAccountHash;
        if (!named && !sameAccount) continue;
        const reasons: BankMatchReason[] = ['AMOUNT_EXACT', 'REVERSES_PAYMENT'];
        if (named) reasons.push('REFERENCE');
        if (sameAccount) reasons.push('COUNTERPARTY_ACCOUNT');
        drafts.push({ kind: 'RETURN', score: matchScore(reasons), reasons, items: [], onAccount: null, transferMovementId: null, returnsMatchId: p.id });
    }

    // Only what this money can pay: a receivable by money in, a payable by money out.
    const payable = ctx.items.filter((i) => Math.sign(i.openMinor) === sign && i.currency === ctx.bookCurrency);
    const inBookCurrency = m.currency === ctx.bookCurrency;
    const byParty = new Map<string, MatchItem[]>();
    for (const i of payable) byParty.set(i.counterpartyId, [...(byParty.get(i.counterpartyId) ?? []), i]);
    const seen = new Set<string>();
    const add = (chosen: readonly MatchItem[]) => {
        const key = chosen.map((i) => i.id).sort().join('|');
        if (chosen.length === 0 || chosen.length > MAX_COMBINED_ITEMS || seen.has(key)) return;
        seen.add(key);
        if (inBookCurrency) drafts.push(itemsDraft(m, chosen, ctx));
        else {
            const reasons = evidenceFor(m, chosen.map((item) => ({ item, amountMinor: item.openMinor })), 0, ctx);
            drafts.push({
                kind: 'ITEMS', score: matchScore(reasons), reasons, items: chosen.map((i) => ({ openItemId: i.id, amountMinor: i.openMinor, leavesOpenMinor: 0 })),
                onAccount: null, transferMovementId: null, returnsMatchId: null,
            });
        }
    };
    for (const [party, items] of byParty) {
        const named = items.filter((i) => namesDocument(i.documentRef, m.reference, m.narrative));
        const partyNamed = namesParty(items[0].counterpartyName, m.payer) || (m.payerAccountHash !== null && ctx.knownAccounts.get(party)?.has(m.payerAccountHash) === true);
        if (named.length > 0) add(named);
        for (const i of items) {
            // One item: named by the payment, or of exactly this amount, or its payer's.
            if (named.includes(i) || (inBookCurrency && i.openMinor === m.remainingMinor) || partyNamed) add([i]);
        }
        if (inBookCurrency && items.length > 1) {
            // Everything the payer owes, or its oldest items, to the cent.
            const oldest = [...items].sort((a, b) => ((a.dueDay ?? a.entryDay) < (b.dueDay ?? b.entryDay) ? -1 : 1));
            let run = 0;
            for (let n = 0; n < Math.min(oldest.length, MAX_COMBINED_ITEMS); n++) {
                run += oldest[n].openMinor;
                if (n > 0 && run === m.remainingMinor) add(oldest.slice(0, n + 1));
            }
        }
    }

    drafts.sort((a, b) => b.score - a.score || a.items.length - b.items.length || key(a).localeCompare(key(b)));
    const best = drafts[0]?.score ?? 0;
    const tied = drafts.filter((d) => d.score === best).length > 1;
    return drafts.filter((d) => d.score > 0).slice(0, limit).map((d) => ({ ...d, certainty: d.score === best && tied ? 'TIED' : d.score === best && isStrong(d) ? 'STRONG' : 'UNSURE' }));
}

function key(d: Draft): string {
    return [d.kind, d.transferMovementId, d.returnsMatchId, ...d.items.map((i) => i.openItemId)].join('|');
}

/** Named by the payment, and agreed by its amount or its payer. */
function isStrong(d: Draft): boolean {
    const has = (r: BankMatchReason) => d.reasons.includes(r);
    if (d.kind === 'TRANSFER') return has('OWN_ACCOUNTS');
    return has('REFERENCE') && (has('AMOUNT_EXACT') || has('COUNTERPARTY_ACCOUNT') || has('COUNTERPARTY_NAME'));
}
