/**
 * Whether a book's VAT returns need a second person (Inflect Business P17;
 * owner decisions of 2026-12-22), against the real database: two people until
 * the workspace's owner says otherwise, one setting for a return and for a
 * decision that waits, and a mark that stays on whatever one person approved.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf, type LedgerPerson } from '../helpers/erp-ledger-fixture';
import { taxWorld, type TaxBook } from '../helpers/erp-tax-fixture';
import { runInTenantContext } from '@/lib/db-context';
import { getErpTaxApproverSetting, setErpTaxApproverSetting } from '@/app-layer/usecases/erp/tax-approver';
import { decideErpTaxEntry, decideErpTaxSource, getErpTaxEntry } from '@/app-layer/usecases/erp/tax-entries';
import {
    approveErpTaxPackage, generateErpTaxPackage, getErpTaxPackage, getErpTaxPacket, signErpTaxDifference, submitErpTaxPackage,
} from '@/app-layer/usecases/erp/tax-packages';
import { BRIDGE_SIGNOFF_CODES } from '@/lib/erp/vat/bridge';

jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { ...actual, scanBuffer: async () => ({ status: 'CLEAN', engine: 'test', durationMs: 1 }) };
});

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erptaxone');
const t = taxWorld(prisma, w);
const PERIODS = ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06'];
const SHA = 'a'.repeat(64);

let books = 0;
const newBook = (periods = PERIODS) => t.openTaxBook(`ONE${++books}`, `2000009${String(books).padStart(2, '0')}`, periods);
const set = async (person: LedgerPerson, book: TaxBook, secondApprover: boolean, expectedRevision: number) =>
    setErpTaxApproverSetting(await t.as(person), { bookId: book.bookId, secondApprover, expectedRevision });
const denials = (reason: string) => prisma.auditLog.count({ where: { tenantId: w.T1, action: 'AUTHZ_DENIED', detailsJson: { path: ['reason'], equals: reason } } });

/** A return one person prepared and sent on. */
async function pending(book: TaxBook, periodCode: string, person: LedgerPerson = 'owner') {
    const ctx = await t.as(person);
    const draft = await generateErpTaxPackage(ctx, { bookId: book.bookId, service: 'VAT_RETURN', periodCode, commandId: t.cmd() });
    return submitErpTaxPackage(ctx, draft.id, { expectedVersion: draft.version });
}

let documents = 0;
/** A document the clerk types after the month's return was approved. */
async function lateDocument(book: TaxBook, periodCode: string) {
    return t.classify(book, 'MANUAL', '', '', {
        sourceId: undefined, lines: undefined, subject: 'Проба', supportRef: 'Memo 1',
        manual: {
            register: 'SALES', documentCode: '01', documentNumber: String(9_400_000_000 + ++documents), documentDay: `${periodCode}-10`, taxPointDay: `${periodCode}-10`,
            counterparty: { legalName: 'Партньор ООД', countryCode: 'BG', vatNumber: 'BG123456789' }, lines: [{ taxCode: 'OUT_DOM_20', baseMinor: 1000, vatMinor: 200 }],
        },
    });
}
/** An invoice the owner leaves out of the return, which waits for a decision. */
async function held(book: TaxBook, day: string) {
    const doc = await t.invoice(book, customerId, day, 5000);
    return decideErpTaxSource(await t.as('owner'), {
        bookId: book.bookId, commandId: t.cmd(), sourceKind: 'SALES_DOCUMENT', sourceId: doc.id, decision: 'EXCLUDE', exclusionCode: 'DUPLICATE', supportRef: 'Memo 5',
    });
}

const messageOf = async (p: Promise<unknown>) => {
    try {
        await p;
        return 'admitted';
    } catch (err) {
        return String((err as Error).message);
    }
};
const raw = (sql: string, ...args: unknown[]) => messageOf(prisma.$executeRawUnsafe(sql, ...args));
const APPROVE = (alone: boolean) =>
    `UPDATE "ErpTaxPackage" SET "packageStatus" = 'APPROVED', "approvedByUserId" = $2, "approvedAlone" = ${alone}, "approvedAt" = now(), "packetHash" = '${SHA}', "version" = "version" + 1 WHERE "id" = $1`;
const DECIDE = (alone: boolean) =>
    `UPDATE "ErpTaxEntry" SET "entryStatus" = 'EXCLUDED', "decidedByUserId" = $2, "decidedAlone" = ${alone}, "decidedAt" = now(), "version" = "version" + 1 WHERE "id" = $1`;

let customerId = '';
beforeAll(async () => {
    await w.setUp();
    customerId = await t.customer('Купувач ООД', 'BG', '987654321');
});
afterAll(async () => {
    await w.tearDown(t.tables());
    await prisma.$disconnect();
});

describe('who decides whether one person is enough', () => {
    let book: TaxBook;
    beforeAll(async () => {
        book = await newBook(['2026-01']);
    });

    it('needs two people until somebody says otherwise, and everybody who reads the books can see it', async () => {
        const seen = await getErpTaxApproverSetting(await t.as('reader'), { bookId: book.bookId });
        expect(seen).toEqual({ bookId: book.bookId, secondApprover: true, revision: 0, history: [], can: { change: false } });
        expect((await getErpTaxApproverSetting(await t.as('owner'), { bookId: book.bookId })).can).toEqual({ change: true });
    });

    it('is the workspace owner\'s alone: an administrator who approves returns is refused, on the record', async () => {
        const member = { tenantId: w.T1, userId: w.user.controller };
        await prisma.tenantMembership.updateMany({ where: member, data: { role: 'ADMIN' } });
        try {
            const admin = await t.as('controller');
            expect(admin.appPermissions.erp_accounting.accounting_approve).toBe(true);
            expect((await getErpTaxApproverSetting(admin, { bookId: book.bookId })).can).toEqual({ change: false });
            const before = await denials('ERP_TAX_APPROVER_OWNER_ONLY');
            expect(await reasonOf(set('controller', book, false, 0))).toBe('ERP_TAX_APPROVER_OWNER_ONLY');
            expect(await denials('ERP_TAX_APPROVER_OWNER_ONLY')).toBe(before + 1);
        } finally {
            await prisma.tenantMembership.updateMany({ where: member, data: { role: 'OWNER' } });
        }
        for (const person of ['clerk', 'reader', 'auditor'] as const) expect([person, await reasonOf(set(person, book, false, 0))]).toEqual([person, 'ERP_ACCOUNTING_APPROVE_REQUIRED']);
        const owner = await t.as('owner');
        const input = { bookId: book.bookId, secondApprover: false, expectedRevision: 0 };
        expect(await reasonOf(setErpTaxApproverSetting({ ...owner, apiKeyId: 'key-1' }, input))).toBe('ERP_PERSON_REQUIRED');
        expect(await reasonOf(setErpTaxApproverSetting({ ...owner, agentId: 'agent-1' }, input))).toBe('ERP_PERSON_REQUIRED');
        expect(await prisma.erpTaxApproverSetting.count({ where: { tenantId: w.T1 } })).toBe(0);
    });

    it('keeps every change with who made it, answers a repeat with what stands, and refuses a page that is behind', async () => {
        expect(await set('owner', book, false, 0)).toMatchObject({ secondApprover: false, revision: 1, replayed: false });
        expect(await set('owner', book, false, 0)).toMatchObject({ secondApprover: false, revision: 1, replayed: true });
        expect(await reasonOf(set('controller', book, true, 0))).toBe('ERP_STALE_VERSION');
        expect(await set('controller', book, true, 1)).toMatchObject({ secondApprover: true, revision: 2 });
        const seen = await getErpTaxApproverSetting(await t.as('owner'), { bookId: book.bookId });
        expect(seen.history.map((h) => [h.revision, h.secondApprover, h.changedByUserId])).toEqual([[2, true, w.user.controller], [1, false, w.user.owner]]);
        const rows = await prisma.auditLog.findMany({ where: { tenantId: w.T1, action: 'ERP_TAX_APPROVER_SETTING_CHANGED' }, orderBy: { createdAt: 'asc' } });
        expect(rows.map((r) => (r.detailsJson as { after: unknown }).after)).toEqual([{ secondApprover: false }, { secondApprover: true }]);
    });

    it('two owners at once leave one change', async () => {
        const seen = await Promise.all([reasonOf(set('owner', book, false, 2)), reasonOf(set('controller', book, false, 2))]);
        expect(seen).toEqual(['resolved', 'resolved']);
        expect(await prisma.erpTaxApproverSetting.count({ where: { bookId: book.bookId } })).toBe(3);
        await set('owner', book, true, 3);
    });

    it('is written once, belongs to its workspace, and is one book\'s own', async () => {
        const [row] = await prisma.erpTaxApproverSetting.findMany({ where: { bookId: book.bookId }, orderBy: { revision: 'asc' }, take: 1 });
        expect(await raw(`UPDATE "ErpTaxApproverSetting" SET "secondApprover" = true WHERE "id" = $1`, row.id)).toContain('ERP_TAX_WRITTEN_ONCE');
        const foreign = await t.as('owner2');
        expect(await runInTenantContext(foreign, (db) => db.erpTaxApproverSetting.count())).toBe(0);
        expect(await reasonOf(setErpTaxApproverSetting(foreign, { bookId: book.bookId, secondApprover: false, expectedRevision: 4 }))).toBe('status-404');
        const other = await newBook(['2026-01']);
        await set('owner', book, false, 4);
        expect((await getErpTaxApproverSetting(await t.as('owner'), { bookId: other.bookId })).secondApprover).toBe(true);
    });
});

describe('a return', () => {
    let book: TaxBook;
    beforeAll(async () => {
        book = await newBook();
    });

    it('needs a second person by default; with the setting off one person approves it, and it says so for good', async () => {
        const owner = await t.as('owner');
        const p = await pending(book, '2026-01');
        const before = await denials('ERP_TAX_SELF_APPROVAL');
        expect(await reasonOf(approveErpTaxPackage(owner, p.id, { expectedVersion: p.version }))).toBe('ERP_TAX_SELF_APPROVAL');
        expect(await denials('ERP_TAX_SELF_APPROVAL')).toBe(before + 1);
        expect(await getErpTaxPackage(owner, p.id)).toMatchObject({ own: true, can: { approve: false } });
        expect(await getErpTaxPackage(await t.as('controller'), p.id)).toMatchObject({ own: false, can: { approve: true } });

        await set('owner', book, false, 0);
        expect(await getErpTaxPackage(owner, p.id)).toMatchObject({ own: true, can: { approve: true } });
        const approved = await approveErpTaxPackage(owner, p.id, { expectedVersion: p.version });
        expect(approved).toMatchObject({ packageStatus: 'APPROVED', approvedAlone: true });
        expect(await getErpTaxPacket(owner, p.id)).toMatchObject({ approvedByUserId: w.user.owner, approvedAlone: true });
        const [audit] = await prisma.auditLog.findMany({ where: { tenantId: w.T1, entityId: p.id, action: 'ERP_TAX_PACKAGE_APPROVED' } });
        expect(audit.detailsJson).toMatchObject({ approvedAlone: true });

        // Turning it back on changes the next return, never this one's record.
        await set('owner', book, true, 1);
        expect((await getErpTaxPackage(owner, p.id)).package.approvedAlone).toBe(true);
        expect(await raw(`UPDATE "ErpTaxPackage" SET "approvedAlone" = false, "version" = "version" + 1 WHERE "id" = $1`, p.id)).toMatch(/ERP_TAX_PACKAGE_FIXED|ErpTaxPackage_shape/);
        const next = await pending(book, '2026-02');
        expect(await reasonOf(approveErpTaxPackage(owner, next.id, { expectedVersion: next.version }))).toBe('ERP_TAX_SELF_APPROVAL');
    });

    it('is not marked when a second person approved it, whatever the setting says', async () => {
        await set('owner', book, false, 2);
        const p = await pending(book, '2026-03');
        expect(await approveErpTaxPackage(await t.as('controller'), p.id, { expectedVersion: p.version })).toMatchObject({ approvedAlone: false });
    });

    it('counts signing a difference as taking part: the signer needs a second person too', async () => {
        const [clerk, controller] = [await t.as('clerk'), await t.as('controller')];
        await set('owner', book, true, 3);
        const sale = await t.invoice(book, customerId, '2026-04-10', 10000, 2000, { post: false });
        await t.classify(book, 'SALES_DOCUMENT', sale.id, 'OUT_DOM_20');
        const draft = await t.generate(book, 'VAT_RETURN', '2026-04');
        expect(draft.bridge.needsSignoff.length).toBeGreaterThan(0);
        let version = draft.version;
        for (const group of draft.bridge.needsSignoff) {
            const signed = await signErpTaxDifference(controller, draft.id, {
                groupCode: group, differenceMinor: draft.bridge.groups.find((g) => g.code === group)?.differenceMinor ?? 0, signoffCode: BRIDGE_SIGNOFF_CODES[group][0],
                explanation: 'Checked against the source documents.', expectedVersion: version,
            } as Parameters<typeof signErpTaxDifference>[2]);
            version = signed.version;
        }
        const p = await submitErpTaxPackage(clerk, draft.id, { expectedVersion: version });
        expect(await reasonOf(approveErpTaxPackage(controller, p.id, { expectedVersion: p.version }))).toBe('ERP_TAX_SELF_APPROVAL');
        expect(await raw(APPROVE(false), p.id, w.user.controller)).toContain('ERP_TAX_SELF_APPROVAL');
        expect(await raw(APPROVE(true), p.id, w.user.controller)).toContain('ERP_TAX_SELF_APPROVAL: this book needs a second person');
        await set('owner', book, false, 4);
        expect(await raw(APPROVE(false), p.id, w.user.controller)).toContain('says whether its approver');
        expect(await approveErpTaxPackage(controller, p.id, { expectedVersion: p.version })).toMatchObject({ approvedAlone: true });
    });

    it('the database holds both halves: no lone approval while two are needed, and none that hides it', async () => {
        const own = await newBook(['2026-01', '2026-02']);
        const p = await pending(own, '2026-01');
        expect(await raw(APPROVE(true), p.id, w.user.owner)).toContain('ERP_TAX_SELF_APPROVAL: this book needs a second person');
        expect(await raw(APPROVE(false), p.id, w.user.owner)).toContain('ERP_TAX_SELF_APPROVAL');
        expect(await raw(APPROVE(true), p.id, w.user.controller)).toContain('ERP_TAX_SELF_APPROVAL');
        await set('owner', own, false, 0);
        expect(await raw(APPROVE(false), p.id, w.user.owner)).toContain('ERP_TAX_SELF_APPROVAL');
        expect(await raw(APPROVE(true), p.id, w.user.owner)).toBe('admitted');
    });

    it('turning it on while one person approves: the return is approved under the old rule or refused, never in between', async () => {
        const seen: string[] = [];
        for (const i of [0, 1, 2, 3]) {
            const own = await newBook(['2026-01']);
            await set('owner', own, false, 0);
            const p = await pending(own, '2026-01');
            const owner = await t.as('owner');
            const acts = [() => approveErpTaxPackage(owner, p.id, { expectedVersion: p.version }), () => set('controller', own, true, 1)];
            const [first, second] = i % 2 ? [acts[1], acts[0]] : acts;
            const [a, b] = await Promise.all([reasonOf(first()), reasonOf(second())]);
            const row = await prisma.erpTaxPackage.findUniqueOrThrow({ where: { id: p.id } });
            seen.push(`${i % 2 ? b : a}/${row.packageStatus}/${row.approvedAlone}`);
        }
        for (const s of seen) expect(['resolved/APPROVED/true', 'ERP_TAX_SELF_APPROVAL/PENDING_APPROVAL/false']).toContain(s);
    });
});

describe('a decision that waits', () => {
    it('follows the same setting when a document is left out', async () => {
        const book = await newBook(['2026-03']);
        const owner = await t.as('owner');
        const waiting = await held(book, '2026-03-12');
        expect(await reasonOf(decideErpTaxEntry(owner, waiting.id, { expectedVersion: waiting.version, outcome: 'ACCEPT' }))).toBe('ERP_TAX_SELF_DECISION');
        expect(await getErpTaxEntry(owner, waiting.id)).toMatchObject({ own: true, can: { decide: false } });
        expect(await raw(DECIDE(true), waiting.id, w.user.owner)).toContain('ERP_TAX_SELF_DECISION');
        expect(await raw(DECIDE(false), waiting.id, w.user.owner)).toMatch(/ERP_TAX_SELF_DECISION|ErpTaxEntry_shape/);

        await set('owner', book, false, 0);
        expect(await raw(DECIDE(false), waiting.id, w.user.owner)).toContain('ErpTaxEntry_shape');
        expect(await raw(DECIDE(true), waiting.id, w.user.controller)).toContain('ErpTaxEntry_shape');
        expect(await getErpTaxEntry(owner, waiting.id)).toMatchObject({ own: true, can: { decide: true } });
        expect(await decideErpTaxEntry(owner, waiting.id, { expectedVersion: waiting.version, outcome: 'ACCEPT' })).toMatchObject({ entryStatus: 'EXCLUDED', decidedAlone: true });

        const second = await held(book, '2026-03-13');
        expect(await decideErpTaxEntry(await t.as('controller'), second.id, { expectedVersion: second.version, outcome: 'ACCEPT' })).toMatchObject({ decidedAlone: false });
        const declined = await held(book, '2026-03-14');
        expect(await decideErpTaxEntry(owner, declined.id, { expectedVersion: declined.version, outcome: 'DECLINE' })).toMatchObject({ entryStatus: 'SUPERSEDED', decidedAlone: true });
    });

    it('follows it for a late document of a month already approved', async () => {
        const book = await newBook(['2026-01', '2026-02']);
        await t.approved(book, 'VAT_RETURN', '2026-01');
        const late = await lateDocument(book, '2026-01');
        expect(late).toMatchObject({ entryStatus: 'HELD', holdCode: 'PERIOD_FILED' });
        // The clerk recorded it, and may never decide it: that takes the approval key.
        const clerk = await t.as('clerk');
        await set('owner', book, false, 0);
        expect(await reasonOf(decideErpTaxEntry(clerk, late.id, { expectedVersion: late.version, outcome: 'ACCEPT' }))).toBe('ERP_ACCOUNTING_APPROVE_REQUIRED');
        const member = { tenantId: w.T1, userId: w.user.clerk };
        await prisma.tenantMembership.updateMany({ where: member, data: { role: 'ADMIN' } });
        try {
            const promoted = await t.as('clerk');
            const decided = await decideErpTaxEntry(promoted, late.id, { expectedVersion: late.version, outcome: 'ACCEPT', correctionBasis: 'DISCOVERY_PERIOD', periodCode: '2026-02' } as Parameters<typeof decideErpTaxEntry>[2]);
            expect(decided).toMatchObject({ entryStatus: 'INCLUDED', decidedAlone: true });
        } finally {
            await prisma.tenantMembership.updateMany({ where: member, data: { role: 'EDITOR' } });
        }
    });
});
