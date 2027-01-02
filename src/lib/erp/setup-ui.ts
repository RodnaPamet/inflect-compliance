/**
 * The pure half of the books' set-up page (Inflect Business): which step
 * a new company stands at, what each form starts with, and what it sends.
 * Client-safe: the server's own rules live in modules that read node's crypto,
 * so the few the page needs are restated here and held equal to them by
 * `tests/unit/erp/setup-ui.test.ts`. The server decides again either way.
 */
import type { getErpBook, listErpBooks } from '@/app-layer/usecases/erp/books';
import type { listNapAuthorities } from '@/app-layer/usecases/erp/filings';
import type { listErpJournals } from '@/app-layer/usecases/erp/journals';
import type { listErpAccounts } from '@/app-layer/usecases/erp/ledger-accounts';
import type { getErpRouting } from '@/app-layer/usecases/erp/routing';
import { openingMismatches, parseAmountMinor, parseSignedMinor } from './ledger';
import { journalListPath, type Wire } from './ledger-ui';
import { servicesCredentialCannotOpen, type NapCredentialKind } from './nap-credential';
import type { SaftProfileWire } from './saft/saft-ui';
import type { TaxRulesWire } from './tax-ui';

// ─── What the API answers ─────────────────────────────────────────────────

export type SetupBookRow = Wire<Awaited<ReturnType<typeof listErpBooks>>>[number];
export type SetupBook = Wire<Awaited<ReturnType<typeof getErpBook>>>;
export type SetupPolicy = SetupBook['policies'][number];
export type SetupRouting = Wire<Awaited<ReturnType<typeof getErpRouting>>>;
export type SetupAccounts = Wire<Awaited<ReturnType<typeof listErpAccounts>>>;
export type SetupJournals = Wire<Awaited<ReturnType<typeof listErpJournals>>>;
export type SetupAuthority = Wire<Awaited<ReturnType<typeof listNapAuthorities>>>[number];

export const BOOKS_PATH = '/erp/books';
export const NAP_AUTHORITIES_PATH = '/erp/nap-authorities';
export const bookPath = (bookId: string) => `/erp/books/${bookId}`;
export const accountsPath = (bookId: string) => `/erp/books/${bookId}/accounts?kind=POSTING`;
export const routesPath = (bookId: string) => `/erp/books/${bookId}/routes`;
export const openingPath = (bookId: string) => journalListPath(bookId, { kind: 'OPENING' });

/** What the person reading may do, worked out on the server as the usecases ask it. */
export interface SetupCan {
    /** Keep the books: add a company, open months, write settings and the opening balances. */
    manage: boolean;
    /** Approve somebody else's settings, and say who issues invoices. */
    approve: boolean;
    /** Record who files with НАП. */
    file: boolean;
}

// ─── The steps ────────────────────────────────────────────────────────────

export const SETUP_STEPS = ['books', 'months', 'policy', 'chart', 'route', 'company', 'opening', 'authority', 'rules'] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];

/** UNKNOWN: it could not be read, which is never the same as "not done". */
export type SetupState = 'DONE' | 'TODO' | 'WAITING' | 'OPTIONAL' | 'UNKNOWN';

/** Everything the steps are judged on; a field is null when it could not be read. */
export interface SetupFacts {
    book: SetupBook | null;
    routing: SetupRouting | null;
    accounts: SetupAccounts | null;
    company: SaftProfileWire | null;
    opening: SetupJournals | null;
    authorities: SetupAuthority[] | null;
    rules: TaxRulesWire | null;
}

export interface SetupProgress {
    states: Record<SetupStep, SetupState>;
    /** The step to do now; null when nothing is left, or nothing is left for anybody but the second person. */
    next: SetupStep | null;
}

const newestFirst = <T extends { revision: number }>(rows: readonly T[]): T[] => [...rows].sort((a, b) => b.revision - a.revision);

export interface PolicyStanding {
    /** The newest approved revision. */
    approved: SetupPolicy | null;
    /** A newer revision that waits for a second person. */
    draft: SetupPolicy | null;
    /** The newest revision was rejected, and nothing came after it. */
    rejected: SetupPolicy | null;
}

export function policyStanding(policies: readonly SetupPolicy[]): PolicyStanding {
    const rows = newestFirst(policies);
    const approved = rows.find((p) => p.status === 'APPROVED') ?? null;
    const newer = rows.filter((p) => !approved || p.revision > approved.revision);
    return {
        approved,
        draft: newer.find((p) => p.status === 'DRAFT') ?? null,
        rejected: newer[0]?.status === 'REJECTED' ? newer[0] : null,
    };
}

/** The issuer chosen last; it may start on a day still to come. */
export function latestRoute(routing: SetupRouting | null): SetupRouting['routes'][number] | null {
    return routing ? newestFirst(routing.routes)[0] ?? null : null;
}

/** The opening balances as they stand: a discarded draft counts for nothing. */
export function currentOpening(opening: SetupJournals | null): SetupJournals['items'][number] | null {
    return opening?.items.find((j) => j.status === 'DRAFT' || j.status === 'POSTED') ?? null;
}

/** The authorities of this company that still say something: ended ones are left out. */
export function authoritiesOf(authorities: readonly SetupAuthority[] | null, taxpayerId: string | null): SetupAuthority[] {
    return (authorities ?? []).filter((a) => a.taxpayerId === taxpayerId && a.state !== 'REVOKED');
}

export function openMonths(book: SetupBook | null): string[] {
    return (book?.periods ?? []).filter((p) => p.status === 'OPEN').map((p) => p.periodCode).sort();
}

export function setupProgress(facts: SetupFacts, can: SetupCan): SetupProgress {
    const { book, routing, accounts, company, opening, authorities, rules } = facts;
    const states = Object.fromEntries(SETUP_STEPS.map((s) => [s, 'TODO'])) as Record<SetupStep, SetupState>;
    if (!book) {
        states.opening = 'OPTIONAL';
        return { states, next: 'books' };
    }
    const policy = policyStanding(book.policies);
    const openingRow = currentOpening(opening);
    const mine = authoritiesOf(authorities, book.taxpayerId);
    const requested = mine.find((a) => a.state === 'REQUESTED');
    states.books = 'DONE';
    states.months = openMonths(book).length > 0 ? 'DONE' : 'TODO';
    states.policy = policy.approved ? 'DONE' : policy.draft ? 'WAITING' : 'TODO';
    states.chart = !accounts ? 'UNKNOWN' : accounts.items.length > 0 ? 'DONE' : 'TODO';
    states.route = !routing ? 'UNKNOWN' : latestRoute(routing)?.issuer === 'NATIVE_ERP' ? 'DONE' : 'TODO';
    states.company = !company ? 'UNKNOWN' : company.details?.profile ? 'DONE' : 'TODO';
    states.opening = !opening ? 'UNKNOWN' : openingRow ? (openingRow.status === 'POSTED' ? 'DONE' : 'WAITING') : 'OPTIONAL';
    states.authority = !authorities
        ? 'UNKNOWN'
        : mine.some((a) => a.state === 'ACTIVE' || a.state === 'NOT_YET_VALID') ? 'DONE' : requested ? 'WAITING' : 'TODO';
    states.rules = !rules ? 'UNKNOWN' : rules.approved ? 'DONE' : 'TODO';

    // A step that waits for a second person is the next one only for a person who can be that second person.
    const canFinish: Partial<Record<SetupStep, boolean>> = {
        policy: Boolean(policy.draft?.canDecide) && can.approve,
        authority: Boolean(requested?.canActivate) && can.file,
    };
    const next = SETUP_STEPS.find((s) => states[s] === 'TODO' || (states[s] === 'WAITING' && canFinish[s])) ?? null;
    return { states, next };
}

export function stepsDone(progress: SetupProgress): number {
    return SETUP_STEPS.filter((s) => progress.states[s] === 'DONE').length;
}

// ─── Months ───────────────────────────────────────────────────────────────

/** The month after a `YYYY-MM` one. */
export function monthAfter(periodCode: string): string {
    const [year, month] = periodCode.split('-').map(Number);
    return month === 12 ? `${year + 1}-01` : `${year}-${String(month + 1).padStart(2, '0')}`;
}

export const firstDayOf = (periodCode: string) => `${periodCode}-01`;

/** A month in words: "January 2027", „януари 2027 г.“. */
export function monthText(periodCode: string, locale: string): string {
    return new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${firstDayOf(periodCode)}T00:00:00Z`));
}

/** The month a book opens next: the one after its last. */
export function nextMonthOf(book: SetupBook): string | null {
    const last = book.periods.map((p) => p.periodCode).sort().pop();
    return last ? monthAfter(last) : null;
}

/** The month whose rules the page shows: the last one opened, which the next return is for. */
export function rulesMonthOf(book: SetupBook | null): string | null {
    return openMonths(book).pop() ?? null;
}

/**
 * The months a new book may start with: January of the year the books are being
 * set up for, the December before it to try the work on, and the rest of that
 * year. From November the year meant is the next one.
 */
export function firstMonthChoice(today: string): { usual: string; trial: string; months: string[] } {
    const year = Number(today.slice(0, 4)) + (Number(today.slice(5, 7)) >= 11 ? 1 : 0);
    const trial = `${year - 1}-12`;
    const months = [trial, ...Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`)];
    return { usual: `${year}-01`, trial, months };
}

// ─── A new company ────────────────────────────────────────────────────────

export interface BookForm {
    entityLabel: string;
    taxpayerId: string;
    registered: boolean;
    /** Null while it follows the ЕИК; what was typed otherwise. */
    vatNumber: string | null;
    openingPeriod: string;
    code: string;
}

export type BookField = 'entityLabel' | 'taxpayerId' | 'vatNumber' | 'openingPeriod' | 'code';

/** BG01, or the first number no other company uses. */
export function freeBookCode(taken: readonly string[]): string {
    const used = new Set(taken);
    for (let n = 1; n < 100; n += 1) {
        const code = `BG${String(n).padStart(2, '0')}`;
        if (!used.has(code)) return code;
    }
    return '';
}

const squeezed = (text: string) => text.replace(/\s+/g, '');

/** The VAT number the form shows: BG and the ЕИК until somebody types another. */
export function vatNumberShown(form: BookForm): string {
    if (form.vatNumber !== null) return form.vatNumber;
    const id = squeezed(form.taxpayerId);
    return /^\d{9}$/.test(id) ? `BG${id}` : '';
}

export type Built<B, F extends string> = { ok: true; body: B } | { ok: false; field: F };

export interface BookBody {
    code: string;
    entityLabel: string;
    taxpayerId: string;
    vatNumber: string | null;
    openingPeriod: string;
}

export function bookBody(form: BookForm): Built<BookBody, BookField> {
    const entityLabel = form.entityLabel.trim();
    const taxpayerId = squeezed(form.taxpayerId);
    const vatNumber = form.registered ? squeezed(vatNumberShown(form)).toUpperCase() : null;
    const code = squeezed(form.code).toUpperCase();
    if (entityLabel.length < 1 || entityLabel.length > 200) return { ok: false, field: 'entityLabel' };
    if (!/^\d{9}(\d{4})?$/.test(taxpayerId)) return { ok: false, field: 'taxpayerId' };
    if (vatNumber !== null && !/^BG\d{9,10}$/.test(vatNumber)) return { ok: false, field: 'vatNumber' };
    if (!form.openingPeriod) return { ok: false, field: 'openingPeriod' };
    if (!/^[A-Z0-9]{2,12}$/.test(code)) return { ok: false, field: 'code' };
    return { ok: true, body: { code, entityLabel, taxpayerId, vatNumber, openingPeriod: form.openingPeriod } };
}

// ─── The accounting policy ────────────────────────────────────────────────

/** An invoice's and a protocol's number has this many digits. */
export const SERIES_DIGITS = 10;
const MAX_SERIES_NUMBER = 9_999_999_999;

/** The ten digits a series prints for a number, or null when they do not fit. */
export function seriesNumberText(prefix: string, next: number): string | null {
    const digits = String(next);
    const width = SERIES_DIGITS - prefix.length;
    return width < 1 || digits.length > width ? null : prefix + digits.padStart(width, '0');
}

/** What was typed as a next number: digits only, zeros in front allowed. */
export function parseNextNumber(text: string): number | null {
    const digits = squeezed(text);
    if (!/^\d{1,10}$/.test(digits)) return null;
    const value = Number(digits);
    return value >= 1 && value <= MAX_SERIES_NUMBER ? value : null;
}

export interface PolicyForm {
    vatStatus: 'REGISTERED' | 'NOT_REGISTERED';
    effectiveFrom: string;
    invoice: string;
    protocol: string;
}

export type PolicyField = 'effectiveFrom' | 'effectiveTaken' | 'invoice' | 'protocol';
type Series = SetupPolicy['documentSeries'][number];

export interface PolicyBody {
    effectiveFrom: string;
    vatStatus: PolicyForm['vatStatus'];
    documentSeries: Array<{ documentKind: string; prefix: string; nextNumber: number }>;
}

export function seriesOf(policy: SetupPolicy | null, documentKind: 'INVOICE' | 'PROTOCOL'): Series | null {
    return policy?.documentSeries.find((s) => s.documentKind === documentKind) ?? null;
}

/** The days approved settings already start on: another version needs a day of its own. */
export function takenDays(book: SetupBook): string[] {
    return book.policies.filter((p) => p.status === 'APPROVED').map((p) => p.effectiveFrom);
}

/**
 * What the form starts with: the settings it changes, else a registered
 * company from the first day of its first open month. A change to approved
 * settings starts with the first month they do not already start with.
 */
export function policyFormOf(book: SetupBook, basis: SetupPolicy | null): PolicyForm {
    const taken = takenDays(book).sort().pop() ?? '';
    const following = nextMonthOf(book);
    const first = [...openMonths(book), ...(following ? [following] : [])].map(firstDayOf).find((day) => day > taken);
    const numberOf = (kind: 'INVOICE' | 'PROTOCOL') => {
        const series = seriesOf(basis, kind);
        return series ? seriesNumberText(series.prefix, series.nextNumber) ?? String(series.nextNumber) : '';
    };
    return {
        vatStatus: basis ? (basis.vatStatus as PolicyForm['vatStatus']) : book.vatNumber ? 'REGISTERED' : 'NOT_REGISTERED',
        effectiveFrom: basis && basis.status !== 'APPROVED' ? basis.effectiveFrom : first ?? '',
        invoice: numberOf('INVOICE'),
        protocol: numberOf('PROTOCOL'),
    };
}

/** The number a field means within its series: a whole ten-digit number carries the series' own prefix in front. */
function numberWithin(text: string, prefix: string): number | null {
    const digits = squeezed(text);
    const own = prefix !== '' && digits.length === SERIES_DIGITS && digits.startsWith(prefix) ? digits.slice(prefix.length) : digits;
    const next = parseNextNumber(own);
    return next !== null && seriesNumberText(prefix, next) !== null ? next : null;
}

export function numberPreview(text: string, basis: SetupPolicy | null, kind: 'INVOICE' | 'PROTOCOL'): string | null {
    const prefix = seriesOf(basis, kind)?.prefix ?? '';
    const next = numberWithin(text, prefix);
    return next === null ? null : seriesNumberText(prefix, next);
}

/** The whole revision: the two series this form asks for, and every other series the company already has, unchanged. */
export function policyBody(form: PolicyForm, basis: SetupPolicy | null, taken: readonly string[]): Built<PolicyBody, PolicyField> {
    if (!form.effectiveFrom) return { ok: false, field: 'effectiveFrom' };
    if (taken.includes(form.effectiveFrom)) return { ok: false, field: 'effectiveTaken' };
    const series: PolicyBody['documentSeries'] = [];
    for (const [field, documentKind] of [['invoice', 'INVOICE'], ['protocol', 'PROTOCOL']] as const) {
        const prefix = seriesOf(basis, documentKind)?.prefix ?? '';
        const nextNumber = numberWithin(form[field], prefix);
        if (nextNumber === null) return { ok: false, field };
        series.push({ documentKind, prefix, nextNumber });
    }
    const others = (basis?.documentSeries ?? [])
        .filter((s) => s.documentKind !== 'INVOICE' && s.documentKind !== 'PROTOCOL')
        .map((s) => ({ documentKind: s.documentKind, prefix: s.prefix, nextNumber: s.nextNumber }));
    return { ok: true, body: { effectiveFrom: form.effectiveFrom, vatStatus: form.vatStatus, documentSeries: [...series, ...others] } };
}

export const POLICY_REJECTION_CODES = ['WRONG_VAT_STATUS', 'WRONG_SERIES', 'WRONG_DATE', 'OTHER'] as const;

// ─── The opening balances ─────────────────────────────────────────────────

export const OPENING_MAX_LINES = 200;

export interface OpeningLine {
    key: string;
    accountCode: string;
    side: 'DEBIT' | 'CREDIT';
    amount: string;
    /** The customer or the supplier, on an account that is kept by them. */
    party: { value: string; label: string } | null;
    documentRef: string;
}

export interface OpeningForm {
    entryDate: string;
    lines: OpeningLine[];
    /** Per account kept by customer or supplier, its whole balance as the accountant gave it. */
    totals: Record<string, string>;
}

export type OpeningProblem = 'entryDate' | 'lines' | 'account' | 'amount' | 'customer' | 'supplier' | 'total' | 'balance' | 'mismatch';

export function blankOpeningLine(key: string, side: OpeningLine['side']): OpeningLine {
    return { key, accountCode: '', side, amount: '', party: null, documentRef: '' };
}

/** An amount as people type it ("1 250,5") with a dot before the cents, as the server reads it. */
export function typedAmount(text: string): string {
    return text.replace(/[\s\u00a0\u202f]+/g, '').replace(',', '.');
}

type Account = SetupAccounts['items'][number];
export type PartyKind = 'customer' | 'supplier';

export function partyKindOf(account: Pick<Account, 'controlKind'> | undefined): PartyKind | null {
    if (account?.controlKind === 'RECEIVABLE') return 'customer';
    return account?.controlKind === 'PAYABLE' ? 'supplier' : null;
}

/** Where a customer or a supplier is searched for; the server searches, so a long list is searched whole. */
export function partyPickerPath(kind: PartyKind, term: string): string {
    const q = new URLSearchParams({ status: 'ACTIVE', limit: '50', ...(term.trim() ? { q: term.trim() } : {}) });
    return `/erp/${kind}s?${q.toString()}`;
}

/** The accounts of the form kept by customer or supplier, once each. */
export function partyAccountsOf(lines: readonly OpeningLine[], accounts: ReadonlyMap<string, Account>): Account[] {
    const codes = [...new Set(lines.map((l) => l.accountCode))].sort();
    return codes.flatMap((code) => {
        const account = accounts.get(code);
        return account && partyKindOf(account) ? [account] : [];
    });
}

export interface OpeningBody {
    entryDate: string;
    lines: Array<{ accountCode: string; side: 'DEBIT' | 'CREDIT'; amount: string; customerId?: string; supplierId?: string; documentRef?: string }>;
    controlTotals?: Record<string, string>;
}

/**
 * The request, or the first thing still wrong with the form. A customers'
 * account is owed to the company and a suppliers' one is owed by it, so its
 * whole balance is typed as a plain amount and signed here.
 */
export function openingBody(form: OpeningForm, accounts: ReadonlyMap<string, Account>):
    | { ok: true; body: OpeningBody }
    | { ok: false; problem: OpeningProblem; account?: string } {
    if (!form.entryDate) return { ok: false, problem: 'entryDate' };
    if (form.lines.length < 2) return { ok: false, problem: 'lines' };
    let balance = BigInt(0);
    const lines: OpeningBody['lines'] = [];
    const control: Array<{ accountCode: string; controlKind: string; debitMinor: number; creditMinor: number }> = [];
    for (const line of form.lines) {
        const account = accounts.get(line.accountCode);
        if (!account) return { ok: false, problem: 'account' };
        const amount = typedAmount(line.amount);
        const minor = parseAmountMinor(amount);
        if (minor === null) return { ok: false, problem: 'amount' };
        const kind = partyKindOf(account);
        if (kind && !line.party) return { ok: false, problem: kind, account: account.code };
        balance += line.side === 'DEBIT' ? BigInt(minor) : -BigInt(minor);
        control.push({
            accountCode: account.code, controlKind: account.controlKind,
            debitMinor: line.side === 'DEBIT' ? minor : 0, creditMinor: line.side === 'CREDIT' ? minor : 0,
        });
        const documentRef = line.documentRef.trim();
        lines.push({
            accountCode: account.code,
            side: line.side,
            amount,
            ...(kind === 'customer' && line.party ? { customerId: line.party.value } : {}),
            ...(kind === 'supplier' && line.party ? { supplierId: line.party.value } : {}),
            ...(kind && documentRef ? { documentRef } : {}),
        });
    }
    if (balance !== BigInt(0)) return { ok: false, problem: 'balance' };
    const controlTotals: Record<string, string> = {};
    const declared: Record<string, number> = {};
    for (const account of partyAccountsOf(form.lines, accounts)) {
        const typed = typedAmount(form.totals[account.code] ?? '');
        const minor = typed === '' ? null : parseSignedMinor(typed);
        if (minor === null) return { ok: false, problem: 'total', account: account.code };
        const owedByCompany = partyKindOf(account) === 'supplier';
        declared[account.code] = owedByCompany ? 0 - minor : minor;
        controlTotals[account.code] = !owedByCompany || minor === 0 ? typed : typed.startsWith('-') ? typed.slice(1) : `-${typed}`;
    }
    const off = openingMismatches(control, declared)[0];
    if (off) return { ok: false, problem: 'mismatch', account: off.accountCode };
    return { ok: true, body: { entryDate: form.entryDate, lines, ...(Object.keys(controlTotals).length > 0 ? { controlTotals } : {}) } };
}

// ─── Who files with НАП ───────────────────────────────────────────────────

/** НАП's services an authority may cover; the first two are the VAT return's own. */
export const NAP_SERVICES = ['VAT_RETURN', 'VIES_RETURN', 'CIT_ANNUAL_RETURN', 'SOCIAL_INSURANCE_DECLARATION', 'SAF_T', 'EMPLOYMENT_REGISTER'] as const;
export type NapService = (typeof NAP_SERVICES)[number];
export const NAP_MAX_DAYS = 365;
export const NAP_CHECK_OUTCOMES = ['OK', 'MISMATCH', 'UNREACHABLE'] as const;
export const NAP_REVOCATION_CODES = ['MANDATE_ENDED', 'SECRET_COMPROMISED', 'WRONG_SCOPE', 'OTHER'] as const;

export function addDays(day: string, days: number): string {
    return new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/**
 * The reference the server keeps for the place of the signature: a place named
 * in plain letters is written as one. What it names is never the signature.
 */
export function keptAtRef(text: string, kind: NapCredentialKind = 'KEP'): string | null {
    const typed = text.trim();
    if (/^vault:\/\/[A-Za-z0-9._-]{1,64}\/[A-Za-z0-9._\-/:]{1,200}$/.test(typed)) return typed;
    const name = typed.replace(/\s+/g, '-');
    return /^[A-Za-z0-9._-]{1,100}$/.test(name) ? `vault://${kind.toLowerCase()}/${name}` : null;
}

export interface AuthorityForm {
    representativeRef: string;
    services: NapService[];
    /** What they sign with; empty until the person says. */
    credentialKind: NapCredentialKind | '';
    keptAt: string;
    delegationEvidenceRef: string;
    validFrom: string;
    validTo: string;
}

export type AuthorityField = 'representativeRef' | 'services' | 'credentialKind' | 'secretRef' | 'delegationEvidenceRef' | 'validFrom' | 'validTo';

export interface AuthorityBody {
    taxpayerId: string;
    representativeRef: string;
    services: NapService[];
    credentialKind: NapCredentialKind;
    secretRef: string;
    delegationEvidenceRef: string;
    validFrom: string;
    validTo: string;
}

const REFERENCE = /^[A-Za-z\u0400-\u04FF0-9 ._:/#№-]{1,120}$/u;

export function authorityBody(form: AuthorityForm, taxpayerId: string, today: string): Built<AuthorityBody, AuthorityField> {
    const representativeRef = form.representativeRef.trim();
    const delegationEvidenceRef = form.delegationEvidenceRef.trim();
    if (!REFERENCE.test(representativeRef)) return { ok: false, field: 'representativeRef' };
    if (form.services.length === 0) return { ok: false, field: 'services' };
    // A ПИК does not open every service: the sentence at the field says which ask for a КЕП.
    if (form.credentialKind === '' || servicesCredentialCannotOpen(form.credentialKind, form.services).length > 0) return { ok: false, field: 'credentialKind' };
    if (!REFERENCE.test(delegationEvidenceRef)) return { ok: false, field: 'delegationEvidenceRef' };
    const secretRef = keptAtRef(form.keptAt, form.credentialKind);
    if (secretRef === null) return { ok: false, field: 'secretRef' };
    if (!form.validFrom) return { ok: false, field: 'validFrom' };
    if (!form.validTo || form.validTo < form.validFrom || form.validTo < today || form.validTo > addDays(form.validFrom, NAP_MAX_DAYS)) {
        return { ok: false, field: 'validTo' };
    }
    return {
        ok: true,
        body: {
            taxpayerId, representativeRef, services: NAP_SERVICES.filter((s) => form.services.includes(s)), credentialKind: form.credentialKind, secretRef, delegationEvidenceRef,
            validFrom: form.validFrom, validTo: form.validTo,
        },
    };
}
