/**
 * The packet every corporate tax and SAF-T filing goes through (Inflect
 * Business P19), against the real database: bounded steps, one frozen
 * content, a second person, and a correction that names what it corrects. The
 * two services' own figures are tested with them; here they are a stand-in.
 */
import { createHash } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { taxWorld } from '../helpers/erp-tax-fixture';
import { filingWorld } from '../helpers/erp-filing-fixture';
import { runInTenantContext } from '@/lib/db-context';
import {
    approveErpFilingPacket, continueErpFilingPacket, getErpFilingPacket, getErpFilingRules, listErpFilingPackets, prepareErpFilingPacket, readErpFilingFile,
    returnErpFilingPacket, reviewErpFilingRules, submitErpFilingPacket, withdrawErpFilingPacket,
} from '@/app-layer/usecases/erp/filing/packets';
import type { FilingPacketService } from '@/app-layer/usecases/erp/filing/packet-service';
import type { FilingFinding } from '@/lib/erp/filing/contract';

const stand = { source: 'b'.repeat(64), findings: [] as FilingFinding[], contributors: [] as string[], dispatch: true, handoff: null as { reason: string; message: string } | null };
const WHOLE = Buffer.from('piece 1;piece 2;piece 3;');
const mockService: FilingPacketService = {
    service: 'SAF_T',
    rulesOf: (p) => (p < '2020' ? null : { version: 'stand-in/1', hash: 'c'.repeat(64) }),
    readSourceHash: async () => stand.source,
    buildStep: async (_db, _ctx, _book, _p, state) => {
        const n = ((state as { n: number } | null)?.n ?? 0) + 1;
        const parts = [{ partKind: 'SAFT_XML' as const, partNo: n, bytes: Buffer.from(`piece ${n};`), recordCount: 1 }];
        return n < 3 ? { done: false, state: { n }, parts } : { done: true, parts, content: { pieces: n, sha256: createHash('sha256').update(WHOLE).digest('hex'), byteLength: WHOLE.length }, findings: stand.findings, contributorUserIds: stand.contributors };
    },
    correctionBasis: (_p, _today, corrections) => (corrections === 0 ? 'STATUTORY_CORRECTION' : { reason: 'ERP_TEST_ONE_CORRECTION', message: 'Only one.' }),
    handoffRefusal: () => stand.handoff,
    fileOf: (book, periodLabel) => ({ fileName: `${book.taxpayerId}_${periodLabel}.xml`, contentType: 'application/xml' }),
};
jest.mock('@/app-layer/usecases/erp/filing/services', () => ({ packetServiceOf: () => mockService }));
jest.mock('@/lib/erp/filing/brake', () => Object.defineProperty({ ...jest.requireActual('@/lib/erp/filing/brake') }, 'ERP_FILING_DISPATCH_ACTIVE', { enumerable: true, get: () => stand.dispatch }));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erpfiling');
const t = taxWorld(prisma, w);
const f = filingWorld(prisma, w, t);

let books = 0;
async function newBook(ready = true) {
    const book = await t.openTaxBook(`FP${++books}`, `2000008${String(books).padStart(2, '0')}`, ['2026-01'], { reviewed: false });
    if (ready) {
        await f.approveScope(book.bookId, 'SAF_T');
        await f.approveRules(book.bookId, 'SAF_T', '2026-01');
    }
    return book.bookId;
}
const start = async (bookId: string, periodLabel = '2026-01', correctsPacketId?: string) =>
    prepareErpFilingPacket(await t.as('clerk'), { bookId, service: 'SAF_T', periodLabel, correctsPacketId, commandId: t.cmd() });

beforeAll(w.setUp);
afterAll(async () => {
    await w.tearDown(f.tables());
    await prisma.$disconnect();
});
beforeEach(() => Object.assign(stand, { source: 'b'.repeat(64), findings: [], contributors: [], dispatch: true, handoff: null }));

describe('preparing', () => {
    it('refuses a period nobody decided on, one decided out, one with no rules and one that is not a period', async () => {
        const bookId = await newBook(false);
        expect(await reasonOf(start(bookId))).toBe('ERP_FILING_SCOPE_NOT_DECIDED');
        await f.approveScope(bookId, 'SAF_T', 'OUT_OF_SCOPE');
        expect(await reasonOf(start(bookId))).toBe('ERP_FILING_OUT_OF_SCOPE');
        await f.approveScope(bookId, 'SAF_T', 'IN_SCOPE', '2010-01-01');
        expect(await reasonOf(start(bookId, '2015-01'))).toBe('ERP_FILING_NO_RULES');
        expect(await reasonOf(start(bookId, '2026-13'))).toBe('ERP_FIELD_INVALID');
        const reader = await t.as('reader');
        expect(await reasonOf(prepareErpFilingPacket(reader, { bookId, service: 'SAF_T', periodLabel: '2026-01', commandId: t.cmd() }))).toBe('ERP_ACCOUNTING_MANAGE_REQUIRED');
    });

    it('writes in steps, answers a repeated command and a repeated step once, and joins the pieces into one file', async () => {
        const bookId = await newBook();
        const clerk = await t.as('clerk');
        const commandId = t.cmd();
        const input = { bookId, service: 'SAF_T' as const, periodLabel: '2026-01', commandId };
        const p = await prepareErpFilingPacket(clerk, input);
        expect(p).toMatchObject({ packetStatus: 'BUILDING', revision: 1, version: 1, replayed: false });
        expect(await prepareErpFilingPacket(clerk, input)).toMatchObject({ id: p.id, replayed: true });
        expect(await reasonOf(prepareErpFilingPacket(clerk, { ...input, periodLabel: '2026-02' }))).toBe('ERP_COMMAND_REUSED');
        expect(await reasonOf(start(bookId))).toBe('ERP_FILING_PACKET_OPEN');

        const one = await continueErpFilingPacket(clerk, p.id, { expectedVersion: 1 });
        expect(await continueErpFilingPacket(clerk, p.id, { expectedVersion: 1 })).toMatchObject({ version: one.version, replayed: true });
        expect(await reasonOf(readErpFilingFile(clerk, p.id, 'SAFT_XML'))).toBe('ERP_FILING_PACKET_STATE');
        await continueErpFilingPacket(clerk, p.id, { expectedVersion: 2 });
        const draft = await continueErpFilingPacket(clerk, p.id, { expectedVersion: 3 });
        expect(draft).toMatchObject({ packetStatus: 'DRAFT', content: { pieces: 3 }, files: [{ partKind: 'SAFT_XML', pieces: 3, recordCount: 3 }] });
        expect(draft.contentHash).toMatch(/^[0-9a-f]{64}$/);
        expect(await reasonOf(continueErpFilingPacket(clerk, p.id, { expectedVersion: 4 }))).toBe('ERP_FILING_PACKET_STATE');

        const file = await readErpFilingFile(clerk, p.id, 'SAFT_XML');
        expect(file.bytes.toString()).toBe('piece 1;piece 2;piece 3;');
        expect(file.fileName).toMatch(/_2026-01\.xml$/);
        expect(await reasonOf(readErpFilingFile(await t.as('reader'), p.id, 'SAFT_XML'))).toBe('ERP_FILING_FILES_RESTRICTED');
        const stored = await prisma.$queryRaw<{ body: string }[]>`SELECT "filingPartBase64" AS body FROM "ErpFilingPacketPart" WHERE "packetId" = ${p.id} LIMIT 1`;
        expect(stored[0].body).toMatch(/^v[12]:/);
        // The frozen content and its pieces are nobody's to change.
        await expect(prisma.erpFilingPacket.update({ where: { id: p.id }, data: { contentJson: { pieces: 9 }, version: 5 } })).rejects.toThrow(/ERP_FILING_PACKET_FIXED/);
        await expect(prisma.erpFilingPacketPart.create({
            data: { tenantId: w.T1, packetId: p.id, partKind: 'SAFT_XML', partNo: 4, partSha256: 'a'.repeat(64), byteLength: 1, recordCount: 1, filingPartBase64: 'YQ==' },
        })).rejects.toThrow(/ERP_FILING_PACKET_FIXED/);
        await expect(runInTenantContext(clerk, (db) => db.erpFilingPacket.deleteMany({ where: { id: p.id } }))).rejects.toThrow(/permission denied/);
    });

    it('reads a year it has no calendar for as a mistake, and names each file by its hash', async () => {
        const bookId = await newBook();
        for (const label of ['2099-01', '1999-12', '2099', '2098-12-01..2099-01-05']) expect([label, await reasonOf(start(bookId, label))]).toEqual([label, 'ERP_FIELD_INVALID']);
        const d = await f.draft(bookId, 'SAF_T', '2026-01');
        const file = await readErpFilingFile(await t.as('clerk'), d.id, 'SAFT_XML');
        const read = await getErpFilingPacket(await t.as('clerk'), d.id);
        expect(read.packet.files).toMatchObject([{ byteLength: file.bytes.length, sha256: createHash('sha256').update(file.bytes).digest('hex') }]);
    });

    it('stops when a record changes while it is written, and keeps what it wrote marked', async () => {
        const bookId = await newBook();
        const clerk = await t.as('clerk');
        const p = await start(bookId);
        await continueErpFilingPacket(clerk, p.id, { expectedVersion: 1 });
        stand.source = 'd'.repeat(64);
        expect(await reasonOf(continueErpFilingPacket(clerk, p.id, { expectedVersion: 2 }))).toBe('ERP_FILING_SOURCE_CHANGED');
        expect(await prisma.erpFilingPacket.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ packetStatus: 'INVALIDATED', closedCode: 'SOURCE_CHANGED' });
        expect(await start(bookId)).toMatchObject({ revision: 2, amendsPacketId: null });
    });
});

describe('approving', () => {
    it('needs rules an accountant approved, no blocker and every warning named, by a second person', async () => {
        const bookId = await newBook(false);
        await f.approveScope(bookId, 'SAF_T');
        const clerk = await t.as('clerk');
        const controller = await t.as('controller');
        const d = await f.draft(bookId, 'SAF_T', '2026-01');
        expect(await reasonOf(submitErpFilingPacket(clerk, d.id, { expectedVersion: d.version }))).toBe('ERP_TAX_RULESET_NOT_APPROVED');
        expect((await getErpFilingPacket(clerk, d.id)).can.submit).toBe(false);
        expect(await reasonOf(reviewErpFilingRules(controller, { bookId, service: 'SAF_T', periodLabel: '2026-01', rulesetHash: 'e'.repeat(64), reviewOutcome: 'APPROVED', opinionRef: 'X 1' })))
            .toBe('ERP_TAX_RULES_CHANGED');
        await f.approveRules(bookId, 'SAF_T', '2026-01');
        expect(await getErpFilingRules(clerk, { bookId, service: 'SAF_T', periodLabel: '2026-01' })).toMatchObject({ approved: true, can: { review: false } });

        stand.findings = [{ code: 'NO_ADDRESS', severity: 'BLOCKER' }];
        await withdrawErpFilingPacket(clerk, d.id, { expectedVersion: d.version, code: 'PREPARED_IN_ERROR' });
        const blocked = await f.draft(bookId, 'SAF_T', '2026-01');
        expect(await reasonOf(submitErpFilingPacket(clerk, blocked.id, { expectedVersion: blocked.version }))).toBe('ERP_FILING_PACKET_BLOCKED');
        await withdrawErpFilingPacket(clerk, blocked.id, { expectedVersion: blocked.version, code: 'PREPARED_IN_ERROR' });

        stand.findings = [{ code: 'W_TWO', severity: 'WARNING' }, { code: 'W_ONE', severity: 'WARNING' }];
        const warned = await f.draft(bookId, 'SAF_T', '2026-01');
        const s = await submitErpFilingPacket(clerk, warned.id, { expectedVersion: warned.version });
        const yes = { expectedVersion: s.version, contentHash: s.contentHash as string, acceptedWarnings: ['W_ONE', 'W_TWO'] };
        expect(await reasonOf(approveErpFilingPacket(clerk, s.id, yes))).toBe('ERP_ACCOUNTING_APPROVE_REQUIRED');
        expect(await reasonOf(approveErpFilingPacket(controller, s.id, { ...yes, acceptedWarnings: ['W_ONE'] }))).toBe('ERP_FILING_WARNINGS_NOT_ACCEPTED');
        expect(await reasonOf(approveErpFilingPacket(controller, s.id, { ...yes, contentHash: 'a'.repeat(64) }))).toBe('ERP_FILING_CONTENT_CHANGED');
        const back = await returnErpFilingPacket(controller, s.id, { expectedVersion: s.version });
        expect(back).toMatchObject({ packetStatus: 'WITHDRAWN', closedCode: 'RETURNED' });

        const ok = await f.approved(bookId, 'SAF_T', '2026-01');
        expect(ok).toMatchObject({ packetStatus: 'APPROVED', approvedAlone: false, acceptedWarnings: ['W_ONE', 'W_TWO'], revision: 4 });
        expect((await getErpFilingPacket(await t.as('owner'), ok.id)).can).toMatchObject({ prepareAttempt: true, submit: false, approve: false });
    });

    it('keeps one person from approving their own work or figures, until the owner allows it', async () => {
        const bookId = await newBook();
        const owner = await t.as('owner');
        const controller = await t.as('controller');
        stand.contributors = [controller.userId as string];
        const d = await f.draft(bookId, 'SAF_T', '2026-01');
        const s = await submitErpFilingPacket(await t.as('clerk'), d.id, { expectedVersion: d.version });
        const yes = { expectedVersion: s.version, contentHash: s.contentHash as string, acceptedWarnings: [] };
        expect(await reasonOf(approveErpFilingPacket(controller, s.id, yes))).toBe('ERP_FILING_SELF_APPROVAL');
        expect(await prisma.auditLog.count({ where: { tenantId: w.T1, action: 'AUTHZ_DENIED', detailsJson: { path: ['reason'], equals: 'ERP_FILING_SELF_APPROVAL' } } })).toBe(1);
        expect((await getErpFilingPacket(controller, s.id)).can.approve).toBe(false);
        await prisma.erpFilingApproverSetting.create({ data: { tenantId: w.T1, bookId, revision: 1, secondApprover: false, changedByUserId: owner.userId as string } });
        expect(await approveErpFilingPacket(controller, s.id, yes)).toMatchObject({ packetStatus: 'APPROVED', approvedAlone: true });
        expect(await approveErpFilingPacket(controller, s.id, yes)).toMatchObject({ replayed: true });
    });

    it('counts whoever wrote one step of the file among those who prepared it', async () => {
        const bookId = await newBook();
        const [clerk, controller, owner] = [await t.as('clerk'), await t.as('controller'), await t.as('owner')];
        const p = await start(bookId);
        await continueErpFilingPacket(clerk, p.id, { expectedVersion: 1 });
        await continueErpFilingPacket(controller, p.id, { expectedVersion: 2 });
        const d = await continueErpFilingPacket(clerk, p.id, { expectedVersion: 3 });
        const s = await submitErpFilingPacket(clerk, d.id, { expectedVersion: d.version });
        const yes = { expectedVersion: s.version, contentHash: s.contentHash as string, acceptedWarnings: [] };
        expect(await reasonOf(approveErpFilingPacket(controller, s.id, yes))).toBe('ERP_FILING_SELF_APPROVAL');
        expect((await getErpFilingPacket(controller, s.id)).can.approve).toBe(false);
        expect(await approveErpFilingPacket(owner, s.id, yes)).toMatchObject({ packetStatus: 'APPROVED', approvedAlone: false });
    });

    it('says that handing off is switched off before anything the service holds back', async () => {
        const bookId = await newBook();
        const p = await f.approved(bookId, 'SAF_T', '2026-01');
        const read = async () => (await getErpFilingPacket(await t.as('owner'), p.id)).handoffStopped;
        expect(await read()).toBeNull();
        stand.handoff = { reason: 'ERP_SAFT_VALIDATOR_UNVERIFIED', message: 'Not verified.' };
        expect(await read()).toBe('ERP_SAFT_VALIDATOR_UNVERIFIED');
        stand.dispatch = false;
        expect(await read()).toBe('ERP_FILING_DISPATCH_PAUSED');
    });

    it('marks an approval out of date when a record changed, and refuses a period that has not ended', async () => {
        const bookId = await newBook();
        const d = await f.draft(bookId, 'SAF_T', '2026-01');
        const s = await submitErpFilingPacket(await t.as('clerk'), d.id, { expectedVersion: d.version });
        stand.source = 'd'.repeat(64);
        expect(await reasonOf(approveErpFilingPacket(await t.as('controller'), s.id, { expectedVersion: s.version, contentHash: s.contentHash as string, acceptedWarnings: [] })))
            .toBe('ERP_FILING_SOURCE_CHANGED');
        expect(await prisma.erpFilingPacket.findUniqueOrThrow({ where: { id: s.id } })).toMatchObject({ packetStatus: 'INVALIDATED' });
        const early = await f.draft(bookId, 'SAF_T', '2098-01');
        expect(await reasonOf(submitErpFilingPacket(await t.as('clerk'), early.id, { expectedVersion: early.version }))).toBe('ERP_FILING_PERIOD_NOT_ENDED');
        expect((await listErpFilingPackets(await t.as('reader'), { bookId })).rows.map((r) => r.packetStatus)).toEqual(['DRAFT', 'INVALIDATED']);
    });
});
