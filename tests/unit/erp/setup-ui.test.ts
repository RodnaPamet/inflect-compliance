/**
 * The books' set-up page, its pure half (Inflect Business).
 *
 * The page's own copies of the server's rules must equal them, every body it
 * builds must pass the route's own schema, and the step that stands out must
 * be one this person can do.
 */
import { ErpBookCreateBody, ErpPolicyDraftBody } from '@/app-layer/schemas/erp/books.schemas';
import { ErpNapAuthorityRequestBody } from '@/app-layer/schemas/erp/filings.schemas';
import { ErpOpeningImportBody } from '@/app-layer/schemas/erp/ledger.schemas';
import { ERP_POLICY_REJECTION_CODES } from '@/app-layer/usecases/erp/books';
import { NAP_CHECK_OUTCOMES as SERVER_OUTCOMES, NAP_REVOCATION_CODES as SERVER_REVOCATIONS } from '@/app-layer/usecases/erp/filings';
import { nextPeriodCode } from '@/lib/erp/books';
import { daysBetween, isVaultReference, looksLikeSecret, NAP_AUTHORITY_MAX_DAYS, NAP_AUTHORITY_SERVICES } from '@/lib/erp/nap-authority';
import { formatDocumentNumber } from '@/lib/erp/sales';
import {
    addDays, authorityBody, bookBody, firstMonthChoice, freeBookCode, keptAtRef, monthAfter, NAP_CHECK_OUTCOMES, NAP_MAX_DAYS, NAP_REVOCATION_CODES,
    NAP_SERVICES, numberPreview, openingBody, parseNextNumber, policyBody, policyFormOf, POLICY_REJECTION_CODES, seriesNumberText, setupProgress, stepsDone,
    typedAmount, vatNumberShown,
    type AuthorityForm, type BookForm, type OpeningLine, type SetupAccounts, type SetupAuthority, type SetupBook, type SetupFacts, type SetupPolicy,
} from '@/lib/erp/setup-ui';

const ALL = { manage: true, approve: true, file: true };
const EIK = '123456786';

const policy = (over: Partial<SetupPolicy> = {}): SetupPolicy =>
    ({
        id: 'p1', revision: 1, effectiveFrom: '2027-01-01', vatStatus: 'REGISTERED', status: 'DRAFT', canDecide: false, draftedByUserId: 'u1', rejectionCode: null,
        documentSeries: [{ documentKind: 'INVOICE', prefix: '', nextNumber: 42 }, { documentKind: 'PROTOCOL', prefix: '', nextNumber: 1 }],
        ...over,
    }) as unknown as SetupPolicy;
const book = (over: Record<string, unknown> = {}): SetupBook =>
    ({ id: 'b1', code: 'BG01', entityLabel: 'Example EOOD', taxpayerId: EIK, vatNumber: `BG${EIK}`, status: 'OPEN', periods: [{ periodCode: '2027-01', status: 'OPEN' }], policies: [], ...over }) as unknown as SetupBook;
const facts = (over: Partial<Record<keyof SetupFacts, unknown>> = {}): SetupFacts =>
    ({
        book: book(), routing: { routes: [] }, accounts: { items: [], truncated: false }, company: { can: true, details: null }, opening: { items: [] }, authorities: [],
        rules: { approved: false }, ...over,
    }) as unknown as SetupFacts;

describe('the page’s copies of the server’s rules', () => {
    it('are equal to them', () => {
        expect([...NAP_SERVICES].sort()).toEqual([...NAP_AUTHORITY_SERVICES].sort());
        expect(NAP_MAX_DAYS).toBe(NAP_AUTHORITY_MAX_DAYS);
        expect(NAP_CHECK_OUTCOMES).toEqual(SERVER_OUTCOMES);
        expect(NAP_REVOCATION_CODES).toEqual(SERVER_REVOCATIONS);
        expect(POLICY_REJECTION_CODES).toEqual(ERP_POLICY_REJECTION_CODES);
        for (const month of ['2026-12', '2027-01', '2027-09']) expect(monthAfter(month)).toBe(nextPeriodCode(month));
        for (const [prefix, n] of [['', 1], ['', 9_999_999_999], ['1', 42], ['12', 999_999_999]] as const) {
            expect(seriesNumberText(prefix, n)).toBe(formatDocumentNumber(prefix, n));
        }
        expect(daysBetween('2027-01-01', addDays('2027-01-01', NAP_MAX_DAYS))).toBe(NAP_AUTHORITY_MAX_DAYS);
    });
});

describe('which step stands out', () => {
    it('is the company while there is none, and nothing else counts as done', () => {
        const progress = setupProgress(facts({ book: null }), ALL);
        expect(progress.next).toBe('books');
        expect(stepsDone(progress)).toBe(0);
    });

    it('goes down the list, and never lands on the opening balances', () => {
        const done = { book: book({ policies: [policy({ status: 'APPROVED' })] }), accounts: { items: [{ code: '411' }] }, routing: { routes: [{ revision: 1, issuer: 'NATIVE_ERP' }] } };
        expect(setupProgress(facts(), ALL).next).toBe('policy');
        expect(setupProgress(facts(done), ALL).next).toBe('company');
        const later = setupProgress(facts({ ...done, company: { can: true, details: { profile: {} } } }), ALL);
        expect(later.states.opening).toBe('OPTIONAL');
        expect(later.next).toBe('authority');
    });

    it('is a waiting step only for the person who can finish it', () => {
        const waits = (canDecide: boolean) => facts({ book: book({ policies: [policy({ canDecide })] }) });
        expect(setupProgress(waits(true), ALL)).toMatchObject({ next: 'policy', states: { policy: 'WAITING' } });
        expect(setupProgress(waits(false), ALL).next).toBe('chart');
        expect(setupProgress(waits(true), { ...ALL, approve: false }).next).toBe('chart');
    });

    it('never reads a step that could not be read as not done', () => {
        const progress = setupProgress(facts({ routing: null, accounts: null, company: null, authorities: null, rules: null, opening: null, book: book({ policies: [policy({ status: 'APPROVED' })] }) }), ALL);
        expect(progress.next).toBeNull();
        expect(progress.states.chart).toBe('UNKNOWN');
        expect(stepsDone(progress)).toBe(3);
    });

    it('counts who files for this company only, and not an ended record', () => {
        const authority = (over: Partial<SetupAuthority>) => ({ id: 'a1', taxpayerId: EIK, state: 'ACTIVE', ...over }) as SetupAuthority;
        expect(setupProgress(facts({ authorities: [authority({})] }), ALL).states.authority).toBe('DONE');
        expect(setupProgress(facts({ authorities: [authority({ taxpayerId: '999999999' })] }), ALL).states.authority).toBe('TODO');
        expect(setupProgress(facts({ authorities: [authority({ state: 'REVOKED' })] }), ALL).states.authority).toBe('TODO');
        expect(setupProgress(facts({ authorities: [authority({ state: 'EXPIRED' })] }), ALL).states.authority).toBe('TODO');
    });
});

describe('a new company', () => {
    const form = (over: Partial<BookForm> = {}): BookForm => ({ entityLabel: ' Example EOOD ', taxpayerId: '123 456 786', registered: true, vatNumber: null, openingPeriod: '2027-01', code: 'bg01', ...over });

    it('starts with January, and December to try it out', () => {
        expect(firstMonthChoice('2026-12-31')).toMatchObject({ usual: '2027-01', trial: '2026-12' });
        expect(firstMonthChoice('2027-03-02')).toMatchObject({ usual: '2027-01', trial: '2026-12' });
        expect(firstMonthChoice('2027-03-02').months).toHaveLength(13);
        expect(freeBookCode(['BG01', 'BG03'])).toBe('BG02');
    });

    it('takes the VAT number from the company number until another is typed', () => {
        expect(vatNumberShown(form())).toBe('BG123456786');
        const built = bookBody(form());
        expect(built).toEqual({ ok: true, body: { code: 'BG01', entityLabel: 'Example EOOD', taxpayerId: EIK, vatNumber: 'BG123456786', openingPeriod: '2027-01' } });
        if (built.ok) expect(ErpBookCreateBody.safeParse(built.body).success).toBe(true);
        expect(bookBody(form({ registered: false }))).toMatchObject({ body: { vatNumber: null } });
    });

    it('names the field that is wrong', () => {
        expect(bookBody(form({ entityLabel: ' ' }))).toEqual({ ok: false, field: 'entityLabel' });
        expect(bookBody(form({ taxpayerId: '12' }))).toEqual({ ok: false, field: 'taxpayerId' });
        expect(bookBody(form({ vatNumber: 'BG12' }))).toEqual({ ok: false, field: 'vatNumber' });
        expect(bookBody(form({ code: 'Б1' }))).toEqual({ ok: false, field: 'code' });
    });
});

describe('VAT and numbering', () => {
    it('starts empty for a new company, so nobody approves a guessed number', () => {
        expect(policyFormOf(book(), null)).toEqual({ vatStatus: 'REGISTERED', effectiveFrom: '2027-01-01', invoice: '', protocol: '' });
        expect(policyBody({ vatStatus: 'REGISTERED', effectiveFrom: '2027-01-01', invoice: '', protocol: '1' }, null, [])).toEqual({ ok: false, field: 'invoice' });
    });

    it('reads the number with or without its zeros', () => {
        expect(parseNextNumber('0000000042')).toBe(42);
        expect(parseNextNumber('0')).toBeNull();
        expect(parseNextNumber('A42')).toBeNull();
        expect(numberPreview('42', null, 'INVOICE')).toBe('0000000042');
        const built = policyBody({ vatStatus: 'REGISTERED', effectiveFrom: '2027-01-01', invoice: '0000000042', protocol: '1' }, null, []);
        expect(built).toEqual({
            ok: true,
            body: { effectiveFrom: '2027-01-01', vatStatus: 'REGISTERED', documentSeries: [{ documentKind: 'INVOICE', prefix: '', nextNumber: 42 }, { documentKind: 'PROTOCOL', prefix: '', nextNumber: 1 }] },
        });
        if (built.ok) expect(ErpPolicyDraftBody.safeParse(built.body).success).toBe(true);
    });

    it('keeps a series’ own prefix and the series it does not show', () => {
        const basis = policy({
            status: 'APPROVED',
            documentSeries: [{ documentKind: 'INVOICE', prefix: '20', nextNumber: 7 }, { documentKind: 'PROTOCOL', prefix: '', nextNumber: 3 }, { documentKind: 'BILL', prefix: '9', nextNumber: 5 }],
        } as unknown as Partial<SetupPolicy>);
        const form = policyFormOf(book({ policies: [basis], periods: [{ periodCode: '2027-01', status: 'OPEN' }] }), basis);
        // The day approved settings already start on is not offered again.
        expect(form).toEqual({ vatStatus: 'REGISTERED', effectiveFrom: '2027-02-01', invoice: '2000000007', protocol: '0000000003' });
        expect(policyBody(form, basis, ['2027-01-01'])).toMatchObject({
            body: { documentSeries: [{ prefix: '20', nextNumber: 7 }, { nextNumber: 3 }, { documentKind: 'BILL', prefix: '9', nextNumber: 5 }] },
        });
        expect(policyBody({ ...form, effectiveFrom: '2027-01-01' }, basis, ['2027-01-01'])).toEqual({ ok: false, field: 'effectiveTaken' });
    });
});

describe('the opening balances', () => {
    const accounts = new Map(
        [{ code: '503', controlKind: 'NONE' }, { code: '411', controlKind: 'RECEIVABLE' }, { code: '401', controlKind: 'PAYABLE' }, { code: '101', controlKind: 'NONE' }].map((a) => [a.code, a as SetupAccounts['items'][number]]),
    );
    const line = (accountCode: string, side: OpeningLine['side'], amount: string, party?: string): OpeningLine => ({
        key: accountCode + amount, accountCode, side, amount, party: party ? { value: party, label: party } : null, documentRef: '',
    });

    it('go out with the whole balance of each customers’ and suppliers’ account, signed as the books hold it', () => {
        const built = openingBody(
            { entryDate: '2027-01-01', totals: { '411': '300,00', '401': '100' }, lines: [line('503', 'DEBIT', '1 250,50'), line('411', 'DEBIT', '300', 'c1'), line('401', 'CREDIT', '100', 's1'), line('101', 'CREDIT', '1450.50')] },
            accounts,
        );
        expect(built).toEqual({
            ok: true,
            body: {
                entryDate: '2027-01-01',
                lines: [
                    { accountCode: '503', side: 'DEBIT', amount: '1250.50' },
                    { accountCode: '411', side: 'DEBIT', amount: '300', customerId: 'c1' },
                    { accountCode: '401', side: 'CREDIT', amount: '100', supplierId: 's1' },
                    { accountCode: '101', side: 'CREDIT', amount: '1450.50' },
                ],
                controlTotals: { '411': '300.00', '401': '-100' },
            },
        });
        if (built.ok) expect(ErpOpeningImportBody.safeParse(built.body).success).toBe(true);
    });

    it('do not go out while they do not agree, or while something is missing', () => {
        const build = (lines: OpeningLine[], totals: Record<string, string> = {}) => openingBody({ entryDate: '2027-01-01', lines, totals }, accounts);
        expect(build([line('503', 'DEBIT', '10'), line('101', 'CREDIT', '9')])).toEqual({ ok: false, problem: 'balance' });
        expect(build([line('503', 'DEBIT', '10.005'), line('101', 'CREDIT', '10')])).toEqual({ ok: false, problem: 'amount' });
        expect(build([line('411', 'DEBIT', '10'), line('101', 'CREDIT', '10')])).toEqual({ ok: false, problem: 'customer', account: '411' });
        expect(build([line('411', 'DEBIT', '10', 'c1'), line('101', 'CREDIT', '10')])).toEqual({ ok: false, problem: 'total', account: '411' });
        expect(build([line('411', 'DEBIT', '10', 'c1'), line('101', 'CREDIT', '10')], { '411': '12' })).toEqual({ ok: false, problem: 'mismatch', account: '411' });
        expect(typedAmount('1\u00a0250,5')).toBe('1250.5');
    });
});

describe('who files with НАП', () => {
    const form = (over: Partial<AuthorityForm> = {}): AuthorityForm => ({
        representativeRef: 'Счетоводна къща Пример', services: ['VIES_RETURN', 'VAT_RETURN'], credentialKind: 'KEP', keptAt: 'office safe', delegationEvidenceRef: 'Пълномощно 12/03.01.2027',
        validFrom: '2027-01-01', validTo: '2027-12-31', ...over,
    });

    it('names a place, which the server reads as a reference and never as a secret', () => {
        const built = authorityBody(form(), EIK, '2026-12-31');
        expect(built).toMatchObject({ ok: true, body: { taxpayerId: EIK, services: ['VAT_RETURN', 'VIES_RETURN'], credentialKind: 'KEP', secretRef: 'vault://kep/office-safe' } });
        if (!built.ok) return;
        expect(ErpNapAuthorityRequestBody.safeParse(built.body).success).toBe(true);
        expect(isVaultReference(built.body.secretRef)).toBe(true);
        for (const text of [built.body.representativeRef, built.body.delegationEvidenceRef]) expect(looksLikeSecret(text)).toBe(false);
        expect(keptAtRef('сейф')).toBeNull();
        const byPik = authorityBody(form({ credentialKind: 'PIK', services: ['EMPLOYMENT_REGISTER'] }), EIK, '2026-12-31');
        expect(byPik).toMatchObject({ ok: true, body: { credentialKind: 'PIK', secretRef: 'vault://pik/office-safe' } });
    });

    it('names the field that is wrong', () => {
        expect(authorityBody(form({ services: [] }), EIK, '2026-12-31')).toEqual({ ok: false, field: 'services' });
        expect(authorityBody(form({ credentialKind: '' }), EIK, '2026-12-31')).toEqual({ ok: false, field: 'credentialKind' });
        expect(authorityBody(form({ credentialKind: 'PIK' }), EIK, '2026-12-31')).toEqual({ ok: false, field: 'credentialKind' });
        expect(authorityBody(form({ keptAt: '' }), EIK, '2026-12-31')).toEqual({ ok: false, field: 'secretRef' });
        expect(authorityBody(form({ validTo: '2028-01-02' }), EIK, '2026-12-31')).toEqual({ ok: false, field: 'validTo' });
        expect(authorityBody(form({ validFrom: '2026-01-01', validTo: '2026-06-01' }), EIK, '2026-12-31')).toEqual({ ok: false, field: 'validTo' });
    });
});
