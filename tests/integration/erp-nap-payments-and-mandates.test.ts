/**
 * P31: a tax amount that carries НАП's payment code, the amounts an approved
 * return leaves to pay, and who may file, against the real database with
 * row-level security live. Synthetic company; no live service, no signature
 * and no account of НАП anywhere.
 *
 *   1. The code is a tax's alone, in euro, and written once. An amount from
 *      before the column stays "not recorded".
 *   2. An approved VAT return and an approved corporate tax return offer what
 *      they leave to pay, once. The offer writes nothing: one person proposes,
 *      another approves, and no filing is marked filed and no tax paid.
 *   3. A mandate says what it signs with, once, and a personal code opens only
 *      the services it opens.
 *   4. A mandate files on its last day, and the day after it is refused by name.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { taxWorld, type TaxBook } from '../helpers/erp-tax-fixture';
import { grantRestricted, ibanOf } from '../helpers/erp-bank-fixture';
import { callRoute } from '../helpers/erp-payment-master-fixture';
import type { RequestContext } from '@/app-layer/types';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import { CIT_CONTENT_CONTRACT } from '@/lib/erp/cit/contract';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { createErpPayee, decideErpPayee } from '@/app-layer/usecases/erp/payment-payees';
import {
    createErpPaymentObligation, decideErpPaymentObligation, getErpPaymentObligation, withdrawErpPaymentObligation, type ErpPaymentObligationInput,
} from '@/app-layer/usecases/erp/payment-obligations';
import { listErpPayableReturns, type ErpPayableReturn } from '@/app-layer/usecases/erp/nap-payment-offers';
import { activateNapAuthority, createErpFiling, handOffErpFiling, listNapAuthorities, requestNapAuthority } from '@/app-layer/usecases/erp/filings';
import { ErpPaymentObligationBody } from '@/app-layer/schemas/erp/payment-master.schemas';
import { GET as getPayableReturns } from '@/app/api/t/[tenantSlug]/erp/books/[bookId]/payable-returns/route';

// A session is a cookie the edge has checked; here it is the context it gives.
const mockSession = { ctx: null as RequestContext | null };
jest.mock('@/app-layer/context', () => {
    const actual = jest.requireActual('@/app-layer/context');
    return { ...actual, getTenantCtx: (...args: unknown[]) => (mockSession.ctx ? Promise.resolve(mockSession.ctx) : actual.getTenantCtx(...args)) };
});

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(240_000);
const w = ledgerWorld(prisma, 'erpnap');
const t = taxWorld(prisma, w);

/** In March 2026 February's VAT is due; the corporate tax return of 2025 is too. */
const MARCH = new Date('2026-03-10T09:00:00Z');
const TAXPAYER = '200000555';
const clerk = () => t.as('clerk');
const owner = () => t.as('owner');

let book: TaxBook;
let payeeId = '';
let ledgerAccountId = '';

beforeAll(async () => {
    await w.setUp();
    for (const who of ['owner', 'controller', 'clerk'] as const) await grantRestricted(prisma, w.T1, w.user[who], ['erp.treasury_view']);
    await grantRestricted(prisma, w.T2, w.user.owner2, ['erp.treasury_view']);
    book = await t.openTaxBook('NAP', TAXPAYER, ['2026-01', '2026-02', '2026-03']);
    ledgerAccountId = (await createErpAccount(await clerk(), book.bookId, { code: '454', label: 'Tax payable', nature: 'CREDIT', kind: 'POSTING', effectiveFrom: '2026-01-01' })).id;
    const made = await createErpPayee(await clerk(), book.bookId, {
        payeeKind: 'TAX_AUTHORITY', legalName: 'Synthetic tax office', iban: ibanOf('BG', 'BNBG96611020300001'), bic: 'BNBGBGSF', commandId: t.cmd(),
    });
    payeeId = made.payee.id;
    await decideErpPayee(await owner(), payeeId, { expectedVersion: 1, decision: 'VERIFY', verifyMethod: 'OFFICIAL_REGISTER', verifyEvidenceRef: 'Register' });
});
afterEach(async () => {
    await prisma.erpPaymentObligation.deleteMany({ where: { tenantId: { in: w.tenants } } });
});
afterAll(async () => {
    await w.tearDown([
        (q) => prisma.tenantApiKey.deleteMany(q), (q) => prisma.erpPaymentObligation.deleteMany(q), (q) => prisma.erpPayee.deleteMany(q), (q) => prisma.erpFilingPacket.deleteMany(q), ...t.tables(),
    ]);
    await prisma.$disconnect();
});

const amountOf = (over: Partial<ErpPaymentObligationInput> = {}): ErpPaymentObligationInput => ({
    obligationKind: 'TAX', sourceKey: `hand:${t.cmd()}`, sourceRevision: 1, label: 'VAT February 2026', payeeId, ledgerAccountId, amount: '200.00', currency: 'EUR', dueDay: '2026-03-16',
    napPaymentCode: '110000', commandId: t.cmd(), ...over,
});
/** What the screen sends from an offer, after a person chose whom it is paid to. */
const fromOffer = (o: ErpPayableReturn, over: Partial<ErpPaymentObligationInput> = {}) =>
    amountOf({ sourceKey: o.sourceKey, sourceRevision: o.sourceRevision, amount: o.amount, dueDay: o.dueDay, napPaymentCode: o.napPaymentCode, ...(o.filingId ? { filingId: o.filingId } : {}), ...over });
const propose = async (input: ErpPaymentObligationInput) => (await createErpPaymentObligation(await clerk(), book.bookId, input)).obligation;
const offers = async () => listErpPayableReturns(await clerk(), book.bookId, MARCH);
const approve = async (id: string) => decideErpPaymentObligation(await owner(), id, { expectedVersion: 1, decision: 'APPROVE' });

describe('the payment code', () => {
    it('is stored on a tax in euro, and the details are what the person needs at НАП, with no account', async () => {
        const made = await propose(amountOf());
        expect(made.napPayment).toEqual({ code: '110000', taxpayerId: TAXPAYER, document: null });
        expect(await prisma.erpPaymentObligation.findUniqueOrThrow({ where: { id: made.id } })).toMatchObject({ napPaymentCode: '110000' });
        expect(JSON.stringify(made.napPayment)).not.toMatch(/iban|bic|BG\d\d/i);
    });

    it('refuses another currency by name, and stores nothing', async () => {
        expect(await reasonOf(createErpPaymentObligation(await clerk(), book.bookId, amountOf({ currency: 'USD' })))).toBe('ERP_NAP_PAYMENT_NOT_IN_EURO');
        expect(await prisma.erpPaymentObligation.count({ where: { bookId: book.bookId } })).toBe(0);
    });

    it('takes only the four codes НАП publishes', () => {
        const body = (napPaymentCode: string) => ErpPaymentObligationBody.safeParse({ ...amountOf(), napPaymentCode }).success;
        expect(['110000', '551111', '561111', '581111'].map(body)).toEqual([true, true, true, true]);
        expect(['110001', '11000', '', 'BG110000'].map(body)).toEqual([false, false, false, false]);
    });

    it('is written once, and an amount from before it stays "not recorded"', async () => {
        const made = await propose(amountOf());
        await expect(prisma.erpPaymentObligation.update({ where: { id: made.id }, data: { napPaymentCode: '551111', version: 2 } })).rejects.toThrow(/ERP_WRITTEN_ONCE/);
        const old = await propose(amountOf({ napPaymentCode: undefined }));
        expect(await prisma.erpPaymentObligation.findUniqueOrThrow({ where: { id: old.id } })).toMatchObject({ napPaymentCode: null });
        expect((await getErpPaymentObligation(await clerk(), old.id)).napPayment).toMatchObject({ code: null, taxpayerId: TAXPAYER });
    });

    it('is part of what a command repeats', async () => {
        const input = amountOf();
        await propose(input);
        expect(await reasonOf(createErpPaymentObligation(await clerk(), book.bookId, { ...input, napPaymentCode: '551111' }))).toBe('ERP_PAYMENT_OBLIGATION_COMMAND_REUSED');
    });
});

describe('what an approved return leaves to pay', () => {
    let filingId = '';

    beforeAll(async () => {
        const bg = await t.customer('Клиент АД', 'BG', '111111113');
        const sale = await t.invoice(book, bg, '2026-02-10', 100_000);
        await t.classify(book, 'SALES_DOCUMENT', sale.id, 'OUT_DOM_20');
    });

    it('is nothing until the return is approved', async () => {
        const draft = await t.generate(book, 'VAT_RETURN', '2026-02');
        expect((await offers()).items).toEqual([]);
        await t.approve(draft);
        expect((await offers()).items).toEqual([
            {
                kind: 'VAT_RETURN', period: '2026-02', outcome: 'TO_PREPARE', napPaymentCode: '110000', currency: 'EUR', whole: '200.00', carried: '0.00', amount: '200.00',
                dueDay: expect.stringMatching(/^2026-03-1\d$/), sourceKey: 'vat:2026-02', sourceRevision: 1, filingId: null, obligationId: null,
            },
        ]);
    });

    it('becomes one amount, which a second person approves; nothing is filed or paid by it', async () => {
        filingId = (await createErpFiling(await owner(), { bookId: book.bookId, service: 'VAT_RETURN', periodLabel: '2026-02', deadline: '2026-03-16' })).id;
        const filing = () => prisma.erpFilingObligation.findUniqueOrThrow({ where: { id: filingId } });
        const packages = () => prisma.erpTaxPackage.findMany({ where: { bookId: book.bookId }, orderBy: { id: 'asc' } });
        const before = [await filing(), await packages()];
        const [offer] = (await offers()).items;
        expect(offer.filingId).toBe(filingId);

        const made = await propose(fromOffer(offer));
        expect(made).toMatchObject({ status: 'PROPOSED', amount: '200.00', inPayments: '0.00', filingId, napPayment: { code: '110000', document: { service: 'VAT_RETURN', periodLabel: '2026-02' } } });
        expect((await offers()).items).toEqual([]);
        expect(await reasonOf(createErpPaymentObligation(await owner(), book.bookId, fromOffer(offer, { sourceRevision: 2 })))).toBe('ERP_PAYMENT_OBLIGATION_LIVE');
        expect((await approve(made.id)).obligation).toMatchObject({ status: 'APPROVED', inPayments: '0.00', remaining: '200.00' });
        expect([await filing(), await packages()]).toEqual(before);
    });

    it('is never approved by whoever prepared it', async () => {
        const mine = (await createErpPaymentObligation(await owner(), book.bookId, fromOffer((await offers()).items[0]))).obligation;
        expect(await reasonOf(approve(mine.id))).toBe('ERP_PAYMENT_SELF_APPROVAL');
    });

    it('is offered again after the amount is taken back, as the next revision', async () => {
        const [offer] = (await offers()).items;
        const made = await propose(fromOffer(offer));
        await withdrawErpPaymentObligation(await clerk(), made.id, { expectedVersion: 1 });
        expect((await offers()).items).toEqual([{ ...offer, sourceRevision: 2 }]);
        await propose(fromOffer({ ...offer, sourceRevision: 2 }));
    });

    it('says that an amount stands for less, rather than offering a second one', async () => {
        const [offer] = (await offers()).items;
        const made = await propose(fromOffer(offer, { amount: '150.00' }));
        expect((await offers()).items).toEqual([expect.objectContaining({ outcome: 'STANDS_LOWER', whole: '200.00', carried: '150.00', amount: '50.00', obligationId: made.id })]);
    });

    it('counts an amount typed by hand for the same filing', async () => {
        await propose(amountOf({ filingId, amount: '200.00' }));
        expect((await offers()).items).toEqual([]);
    });

    it('is nothing where there is nothing due', async () => {
        const supplier = await t.supplier('Доставчик АД', 'BG', '222222226');
        const bill = await t.bill(book, supplier, 'B-1', '2026-03-05', 50_000);
        await t.classify(book, 'SUPPLIER_BILL', bill.id, 'IN_DOM_20');
        await t.approved(book, 'VAT_RETURN', '2026-03');
        const all = await listErpPayableReturns(await clerk(), book.bookId, new Date('2026-04-10T09:00:00Z'));
        expect(all.items.map((i) => i.period)).toEqual(['2026-02']);
    });

    it('takes the year\'s balance and each instalment of a corporate tax return, and only while НАП has not refused it', async () => {
        const figures = (balanceMinor: string) => ({
            contract: CIT_CONTENT_CONTRACT, document: 'WORKING_SCHEDULE', notice: 'n', noticeBg: 'n', bookCode: 'NAP', entity: 'Synthetic', taxYear: 2025, currency: 'EUR', ruleset: 'r',
            form: { number: '1010', year: 2025, published: true, rowNumbersOf: 2025 }, close: { basis: 'FROZEN', bookedTaxMinor: '0' }, notIncluded: [],
            computation: {
                rows: [], accountingResultMinor: '0', taxResultMinor: '0', taxDueMinor: '0', advancesMinor: '0', balanceMinor, losses: { deductedMinor: '0', capMinor: '0', years: [] }, advanceCheck: null,
                nextAdvances: {
                    year: 2026, regime: 'QUARTERLY', why: 'w', declareFrom: '2026-01-01', declareBy: '2026-06-30', changeBy: '2026-11-15',
                    instalments: [{ part: 'Q1', dueDay: '2026-04-15', amountMinor: '50000' }, { part: 'Q2', dueDay: '2026-07-15', amountMinor: '0' }],
                },
            },
        });
        const packet = (revision: number, balanceMinor: string, settledOutcome: string | null) => prisma.$transaction([
            prisma.$executeRawUnsafe('SET LOCAL session_replication_role = replica'),
            prisma.erpFilingPacket.create({
                data: {
                    tenantId: w.T1, bookId: book.bookId, filingService: 'CIT_ANNUAL_RETURN', datasetKind: 'ANNUAL_RETURN', periodLabel: '2025', revision, packetStatus: 'APPROVED', rulesetVersion: 'r',
                    rulesetHash: 'c'.repeat(64), sourceHash: 'b'.repeat(64), contentHash: 'a'.repeat(64), contentJson: figures(balanceMinor), findingsJson: [], contributorUserIds: [w.user.clerk], preparedByUserId: w.user.clerk, submittedByUserId: w.user.clerk,
                    submittedAt: MARCH, approvedByUserId: w.user.controller, approvedAt: MARCH, packetHash: 'd'.repeat(64), settledOutcome, settledAt: settledOutcome ? MARCH : null,
                    commandId: t.cmd(), commandHash: 'test',
                },
            }),
        ]);
        await packet(1, '123456', null);
        const cit = (await offers()).items.filter((i) => i.kind !== 'VAT_RETURN');
        expect(cit).toEqual([
            expect.objectContaining({ kind: 'CIT_ADVANCE', period: '2026-Q1', amount: '500.00', dueDay: '2026-04-15', sourceKey: 'cit-advance:2026-Q1', napPaymentCode: '110000', filingId: null }),
            expect.objectContaining({ kind: 'CIT_ANNUAL_RETURN', period: '2025', amount: '1234.56', sourceKey: 'cit:2025', napPaymentCode: '110000' }),
        ]);
        await propose(fromOffer(cit[1]));
        expect((await offers()).items.map((i) => i.sourceKey).sort()).toEqual(['cit-advance:2026-Q1', 'vat:2026-02']);
        // НАП refused a later revision: what stands is the one before it.
        await packet(2, '999999', 'REJECTED');
        expect((await offers()).items.filter((i) => i.kind === 'CIT_ANNUAL_RETURN')).toEqual([]);
        await packet(3, '-25001', 'ACCEPTED');
        expect((await offers()).items.filter((i) => i.kind === 'CIT_ANNUAL_RETURN')).toEqual([]);
    });

    it('is read by whoever may read treasury, in their own workspace', async () => {
        const url = `erp/books/${book.bookId}/payable-returns`;
        const get = (opts: { key?: string } = {}) => callRoute(getPayableReturns, 'GET', w.T1, url, { bookId: book.bookId }, opts);
        mockSession.ctx = await clerk();
        expect(await get()).toMatchObject({ status: 200, json: { bookId: book.bookId } });
        mockSession.ctx = null;
        // What is owed to НАП is a person's to read: a key with every scope is not one.
        const { plaintext, keyHash, keyPrefix } = generateApiKey();
        await prisma.tenantApiKey.create({ data: { tenantId: w.T1, name: 'all scopes', keyPrefix, keyHash, scopes: ['*'], createdById: w.user.owner } });
        expect((await get({ key: plaintext })).status).toBe(403);
        expect(await reasonOf(listErpPayableReturns(await w.ctxOf(w.T1, 'reader'), book.bookId, MARCH))).toBe('ERP_TREASURY_VIEW_REQUIRED');
        expect(await reasonOf(listErpPayableReturns(await t.as('owner2'), book.bookId, MARCH))).toBe('status-404');
    });
});

describe('who may file', () => {
    const DAY = 86_400_000;
    const day = (offset: number) => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);
    const ask = async (over: Record<string, unknown>) => requestNapAuthority(await owner(), {
        taxpayerId: TAXPAYER, representativeRef: 'REP-1', services: ['VAT_RETURN'], credentialKind: 'KEP', secretRef: 'vault://synthetic/nap', delegationEvidenceRef: 'DEL-1', validFrom: day(-1), validTo: day(30),
        ...over,
    } as Parameters<typeof requestNapAuthority>[1]);

    it('is recorded with what it signs with, once', async () => {
        const { authority } = await ask({ services: ['SOCIAL_INSURANCE_DECLARATION', 'EMPLOYMENT_REGISTER'], credentialKind: 'PIK' });
        expect(authority.credentialKind).toBe('PIK');
        expect((await listNapAuthorities(await owner())).find((a) => a.id === authority.id)).toMatchObject({ credentialKind: 'PIK' });
        await expect(prisma.erpNapAuthority.update({ where: { id: authority.id }, data: { credentialKind: 'KEP', version: 2 } })).rejects.toThrow(/ERP_WRITTEN_ONCE/);
    });

    it('takes a personal code only for what it opens, and never an unnamed kind', async () => {
        const before = await prisma.erpNapAuthority.count({ where: { tenantId: w.T1 } });
        for (const service of ['VAT_RETURN', 'VIES_RETURN', 'CIT_ANNUAL_RETURN', 'SAF_T']) {
            expect(await reasonOf(ask({ credentialKind: 'PIK', services: ['SOCIAL_INSURANCE_DECLARATION', service] }))).toBe('ERP_NAP_CREDENTIAL_NOT_ACCEPTED');
        }
        expect(await reasonOf(ask({ credentialKind: undefined }))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(ask({ credentialKind: 'PASSWORD' }))).toBe('ERP_FIELD_INVALID');
        expect(await prisma.erpNapAuthority.count({ where: { tenantId: w.T1 } })).toBe(before);
    });

    it('files on the last day of the mandate, and is refused by name the day after', async () => {
        const last = day(30);
        const { authority, activationCode } = await ask({ validTo: last });
        const live = await activateNapAuthority(await t.as('controller'), authority.id, { activationCode, expectedVersion: 1 });
        const filing = await createErpFiling(await owner(), { bookId: book.bookId, service: 'VAT_RETURN', periodLabel: '2026-02', deadline: '2026-03-16' });
        const handOff = async (at: string) => handOffErpFiling(await owner(), filing.id, { authorityId: live.id, expectedVersion: filing.version }, new Date(at));
        expect(await reasonOf(handOff(`${day(31)}T09:00:00Z`))).toBe('ERP_NAP_AUTHORITY_EXPIRED');
        expect(await prisma.erpFilingObligation.findUniqueOrThrow({ where: { id: filing.id } })).toMatchObject({ status: filing.status, handedOffAt: null, version: filing.version });
        expect(await handOff(`${last}T09:00:00Z`)).toMatchObject({ status: 'HANDED_OFF' });
    });
});
