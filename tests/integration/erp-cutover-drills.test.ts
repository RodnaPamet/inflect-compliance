/**
 * P27.2 — THE DRILLS BEFORE A CHANGE-OVER (Inflect Business), against the real
 * database.
 *
 * The filing drills are run here, not described: a channel that does not
 * answer, a signer whose authority ends, a second person who tries again, a
 * fallback through the portal and a refused file, each through the commands
 * the company uses. What a drill measures is then counted from the records.
 * The channel is a stand-in inside this test; nothing leaves it.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { taxWorld } from '../helpers/erp-tax-fixture';
import { filingWorld } from '../helpers/erp-filing-fixture';
import { filingDesk, stand } from '../helpers/erp-filing-stand-in';
import { erpCutoverTables, openErpAreas } from '../helpers/erp-cutover-fixture';
import type { RequestContext } from '@/app-layer/types';
import { createErpBook } from '@/app-layer/usecases/erp/books';
import { setErpCloseApproverSetting } from '@/app-layer/usecases/erp/close/approver';
import { listErpDrills, readErpDrillStandingInTx, recordErpDrill, reviewErpDrill, type RecordErpDrillInput } from '@/app-layer/usecases/erp/cutover/drills';
import { askTransport } from '@/app-layer/usecases/erp/filing/adapters';
import { recordErpFilingDecision, recordErpFilingNotSent, recordErpFilingReceipt } from '@/app-layer/usecases/erp/filing/attempt-outcomes';
import { getErpFilingAttempt, listUnresolvedErpFilingAttempts } from '@/app-layer/usecases/erp/filing/attempt-reads';
import { changeErpFilingAttemptOwner, handOffErpFilingAttempt, prepareErpFilingAttempt } from '@/app-layer/usecases/erp/filing/attempts';
import type { FilingTransport, TransportFiling } from '@/app-layer/usecases/erp/filing/transport';
import { revokeNapAuthority } from '@/app-layer/usecases/erp/filings';
import { ERP_DRILL_KINDS, ERP_FILING_DRILL_KINDS, type ErpDrillKind } from '@/lib/erp/cutover/drills';
import type { ErpPacketService } from '@/lib/erp/filing/contract';
import { runInTenantContext } from '@/lib/db-context';

/** The channel, when there is one: how often it was asked, and what it does. */
const channel = { asked: 0, send: null as FilingTransport['send'] | null };
jest.mock('@/app-layer/usecases/erp/filing/services', () => ({ packetServiceOf: jest.requireActual('../helpers/erp-filing-stand-in').packetServiceOf }));
jest.mock('@/lib/erp/filing/brake', () => jest.requireActual('../helpers/erp-filing-stand-in').brake(jest.requireActual('@/lib/erp/filing/brake')));
jest.mock('@/app-layer/usecases/erp/filing/transport', () => ({ approvedTransportFor: (service: ErpPacketService) => (channel.send ? { service, send: channel.send } : null) }));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erpcutdrl');
const t = taxWorld(prisma, w);
const f = filingWorld(prisma, w, t);
const desk = filingDesk(prisma, w, t, f, 'DR');
const NOTICE = 'd'.repeat(64);

const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
let companies = 0;
/** A company that files through ERP: its book, and its areas changed over. */
async function company() {
    const taxpayerId = `2040003${String(++companies).padStart(2, '0')}`;
    const { id: bookId } = await createErpBook(await t.as('clerk'), { code: `DR${companies}`, entityLabel: 'Synthetic OOD', taxpayerId, openingPeriod: '2026-01' });
    if ((await prisma.erpCutoverDomain.count({ where: { bookId } })) === 0) {
        await openErpAreas(prisma, { tenantId: w.T1, bookId, ownerUserId: w.user.owner, controllerUserId: w.user.controller });
    }
    return { bookId, taxpayerId };
}
type Company = Awaited<ReturnType<typeof company>>;
/** The same, with an approved file for January and somebody authorised to file it. */
async function readyToFile() {
    const c = await company();
    const periodLabel = '2026-01';
    await f.approveScope(c.bookId, 'SAF_T');
    await f.approveRules(c.bookId, 'SAF_T', periodLabel);
    const packet = await f.approved(c.bookId, 'SAF_T', periodLabel);
    return { ...c, periodLabel, packetId: packet.id, authorityId: await desk.authorityFor(c.taxpayerId, ['SAF_T']) };
}
const input = (bookId: string, over: Partial<RecordErpDrillInput> = {}): RecordErpDrillInput => ({
    bookId, drillKind: 'RESTORE', outcome: 'PASSED', startedAt: ago(3), finishedAt: ago(2), measures: { ROWS_COMPARED: 1200, ROWS_DIFFERENT: 0 }, evidenceReference: 'RESTORE-1', commandId: t.cmd(), ...over,
});
const standing = async (bookId: string, now?: Date) => runInTenantContext(await t.as('reader'), (db) => readErpDrillStandingInTx(db, w.T1, bookId, now));
const auditOf = (action: string) => prisma.auditLog.findMany({ where: { tenantId: w.T1, action }, select: { details: true, detailsJson: true } });

let book: Company;
let clerk: RequestContext;
let owner: RequestContext;
let controller: RequestContext;

beforeAll(async () => {
    await w.setUp();
    [clerk, owner, controller] = [await t.as('clerk'), await t.as('owner'), await t.as('controller')];
    book = await company();
});
afterAll(async () => {
    await prisma.erpCutoverDrill.deleteMany({ where: { tenantId: { in: [w.T1, w.T2, w.T3] } } });
    await w.tearDown([(q) => prisma.erpCloseApproverSetting.deleteMany(q), ...f.tables(), ...erpCutoverTables(prisma)]);
    await prisma.$disconnect();
});
beforeEach(() => {
    Object.assign(stand, { dispatch: true, source: 'b'.repeat(64), steps: 1 });
    Object.assign(channel, { asked: 0, send: null });
});

describe('the record of a drill', () => {
    it('says what was measured, when and where the proof is', async () => {
        const refused = async (over: Partial<Record<keyof RecordErpDrillInput, unknown>>, who = clerk) => reasonOf(recordErpDrill(who, input(book.bookId, over as Partial<RecordErpDrillInput>)));
        expect(await refused({ measures: {} })).toBe('ERP_DRILL_MEASURES_INVALID');
        expect(await refused({ measures: { ROWS: 1.5 } })).toBe('ERP_DRILL_MEASURES_INVALID');
        expect(await refused({ measures: { 'spoken with Ivan': 1 } })).toBe('ERP_DRILL_MEASURES_INVALID');
        expect(await refused({ measures: { ROWS: '12' } })).toBe('ERP_DRILL_MEASURES_INVALID');
        expect(await refused({ drillKind: 'FIRE' })).toBe('ERP_FIELD_INVALID');
        expect(await refused({ outcome: 'MOSTLY' })).toBe('ERP_FIELD_INVALID');
        expect(await refused({ evidenceReference: ' ' })).toBe('ERP_FIELD_INVALID');
        expect(await refused({ startedAt: ago(1) })).toBe('ERP_FIELD_INVALID');
        expect(await refused({ finishedAt: ago(-1) })).toBe('ERP_FIELD_INVALID');
        expect(await refused({ startedAt: 'yesterday' })).toBe('ERP_FIELD_INVALID');
        expect(await refused({ attemptId: 'not an id' })).toBe('status-404');
        expect(await refused({ attemptId: book.bookId })).toBe('status-404');
        expect(await refused({}, await t.as('reader'))).toBe('ERP_ACCOUNTING_MANAGE_REQUIRED');
        expect(await reasonOf(recordErpDrill(await t.as('owner2'), input(book.bookId)))).toBe('status-404');
        await expect(recordErpDrill({ ...clerk, apiKeyId: 'key-1' }, input(book.bookId))).rejects.toMatchObject({ status: 403 });
        expect(await prisma.erpCutoverDrill.count({ where: { bookId: book.bookId } })).toBe(0);
    });

    it('is written once: the same command answers with it, another one is refused, and nothing rewrites it', async () => {
        const asked = input(book.bookId, { drillKind: 'CAPACITY', measures: { DOCUMENTS_HANDLED: 6, MINUTES_TAKEN: 2 } });
        const [a, b] = await Promise.all([recordErpDrill(clerk, asked), recordErpDrill(clerk, asked)]);
        expect(a.id).toBe(b.id);
        expect([a.replayed, b.replayed].sort()).toEqual([false, true]);
        expect(a).toMatchObject({ drillKind: 'CAPACITY', drillOutcome: 'PASSED', reviewOutcome: null, measures: { MINUTES_TAKEN: 2, DOCUMENTS_HANDLED: 6 }, recordedByUserId: w.user.clerk, version: 1 });
        expect(await reasonOf(recordErpDrill(clerk, { ...asked, measures: { DOCUMENTS_HANDLED: 7, MINUTES_TAKEN: 2 } }))).toBe('ERP_COMMAND_REUSED');
        expect(await reasonOf(recordErpDrill(owner, asked))).toBe('ERP_COMMAND_REUSED');
        await expect(prisma.erpCutoverDrill.update({ where: { id: a.id }, data: { drillOutcome: 'FAILED', version: 2 } })).rejects.toThrow();
        await expect(prisma.erpCutoverDrill.update({ where: { id: a.id }, data: { measuresJson: { DOCUMENTS_HANDLED: 60 }, version: 2 } })).rejects.toThrow();
        const rows = JSON.stringify(await auditOf('ERP_DRILL_RECORDED'));
        expect(rows).toContain('DOCUMENTS_HANDLED');
        expect(rows).not.toContain('RESTORE-1');
    });
});

describe('which drills count', () => {
    it('counts the newest that somebody reviewed, when it passed and was confirmed', async () => {
        const { bookId } = await company();
        expect(Object.keys(await standing(bookId)).sort()).toEqual([...ERP_DRILL_KINDS].sort());
        expect(Object.values(await standing(bookId)).every((x) => x === null)).toBe(true);

        const mine = await recordErpDrill(controller, input(bookId));
        // The list offers a review to whoever the command would take it from.
        const offered = async (who: RequestContext) => (await listErpDrills(who, { bookId })).drills.map((d) => [d.canReview, d.needsAnother]);
        expect([await offered(clerk), await offered(controller), await offered(owner)]).toEqual([[[false, false]], [[false, true]], [[true, false]]]);
        expect((await standing(bookId)).RESTORE).toBeNull();
        expect(await reasonOf(reviewErpDrill(clerk, mine.id, { decision: 'CONFIRMED', expectedVersion: 1 }))).toBe('ERP_ACCOUNTING_APPROVE_REQUIRED');
        expect(await reasonOf(reviewErpDrill(controller, mine.id, { decision: 'CONFIRMED', expectedVersion: 1 }))).toBe('ERP_DRILL_SELF_REVIEW');
        expect(await prisma.auditLog.count({ where: { tenantId: w.T1, action: 'AUTHZ_DENIED', entityId: mine.id } })).toBeGreaterThan(0);
        expect(await reasonOf(reviewErpDrill(owner, mine.id, { decision: 'CONFIRMED', expectedVersion: 2 }))).toBe('ERP_STALE_VERSION');
        expect((await standing(bookId)).RESTORE).toBeNull();
        const confirmed = await reviewErpDrill(owner, mine.id, { decision: 'CONFIRMED', expectedVersion: 1 });
        expect(confirmed).toMatchObject({ reviewOutcome: 'CONFIRMED', reviewedByUserId: w.user.owner, approvedAlone: false, version: 2, replayed: false });
        expect(await reviewErpDrill(owner, mine.id, { decision: 'CONFIRMED', expectedVersion: 1 })).toMatchObject({ replayed: true });
        expect(await reasonOf(reviewErpDrill(owner, mine.id, { decision: 'REFUSED', expectedVersion: 2 }))).toBe('ERP_DRILL_REVIEWED');
        // The database keeps the review too.
        await expect(prisma.erpCutoverDrill.update({ where: { id: mine.id }, data: { reviewedByUserId: w.user.clerk, version: 3 } })).rejects.toThrow(/ERP_CUTOVER_FIXED/);
        expect((await standing(bookId)).RESTORE).toMatchObject({ drillId: mine.id, ageDays: 0, approvedAlone: false });
        expect((await standing(bookId, new Date(Date.now() + 100 * 86_400_000))).RESTORE).toMatchObject({ ageDays: 100 });

        // Newer ones. One that failed says nothing until it is reviewed, and then the older pass no longer counts.
        const failed = await recordErpDrill(clerk, input(bookId, { outcome: 'FAILED', finishedAt: ago(1.8) }));
        expect((await standing(bookId)).RESTORE).toMatchObject({ drillId: mine.id });
        await reviewErpDrill(owner, failed.id, { decision: 'CONFIRMED', expectedVersion: 1 });
        expect((await standing(bookId)).RESTORE).toBeNull();
        const wrong = await recordErpDrill(clerk, input(bookId, { finishedAt: ago(1.5) }));
        await reviewErpDrill(owner, wrong.id, { decision: 'REFUSED', expectedVersion: 1 });
        await recordErpDrill(clerk, input(bookId, { finishedAt: ago(1.2) }));
        expect((await standing(bookId)).RESTORE).toBeNull();
        const newer = await recordErpDrill(clerk, input(bookId, { finishedAt: ago(1) }));
        await reviewErpDrill(owner, newer.id, { decision: 'CONFIRMED', expectedVersion: 1 });
        const after = await standing(bookId);
        expect(after.RESTORE).toMatchObject({ drillId: newer.id });
        expect(Object.entries(after).filter(([, v]) => v !== null).map(([k]) => k)).toEqual(['RESTORE']);
        // Another book of the workspace has its own drills.
        expect((await standing(book.bookId)).RESTORE).toBeNull();
        const list = await listErpDrills(await t.as('reader'), { bookId, drillKind: 'RESTORE' });
        expect(list.drills).toHaveLength(5);
        expect(list).toMatchObject({ can: { record: false, review: false }, standing: { RESTORE: { drillId: newer.id } } });
    });

    it('lets one person confirm their own only where the owner allowed that, and says so for good', async () => {
        const { bookId } = await company();
        const drill = await recordErpDrill(owner, input(bookId, { drillKind: 'SECOND_WRITER', measures: { SECOND_WRITES_REFUSED: 4 } }));
        expect(await reasonOf(reviewErpDrill(owner, drill.id, { decision: 'CONFIRMED', expectedVersion: 1 }))).toBe('ERP_DRILL_SELF_REVIEW');
        expect((await listErpDrills(owner, { bookId })).drills[0]).toMatchObject({ canReview: false, needsAnother: true });
        await setErpCloseApproverSetting(owner, { bookId, secondApprover: false, expectedRevision: 0 });
        expect((await listErpDrills(owner, { bookId })).drills[0]).toMatchObject({ canReview: true, needsAnother: false });
        expect(await reviewErpDrill(owner, drill.id, { decision: 'CONFIRMED', expectedVersion: 1 })).toMatchObject({ approvedAlone: true });
        expect((await standing(bookId)).SECOND_WRITER).toMatchObject({ approvedAlone: true });
    });
});

describe('the filing drills, run on synthetic records', () => {
    it('goes from a channel that does not answer to an accepted correction, and files nothing twice', async () => {
        const began = new Date();
        const r = await readyToFile();
        const from = { packetId: r.packetId, authorityId: r.authorityId };
        const filed = async () => (await desk.filingOf(r.bookId)).status;

        // The channel is asked and never answers. Its own time limit makes that uncertain, not "not sent".
        const silent: FilingTransport = { service: 'SAF_T', send: () => new Promise<never>(() => undefined) };
        expect(await askTransport(silent, {} as TransportFiling, 20)).toEqual({ kind: 'UNCERTAIN', code: 'NO_ANSWER' });
        channel.send = async () => { channel.asked += 1; throw new Error('ETIMEDOUT'); };
        const first = await prepareErpFilingAttempt(owner, { ...from, ownerUserId: w.user.owner, commandId: t.cmd() });
        const lost = await handOffErpFilingAttempt(owner, first.id, { expectedVersion: 1, commandId: t.cmd() });
        expect(lost).toMatchObject({ status: 'UNKNOWN', nextStep: 'FIND_OUT', incomingNumber: null });

        // The signer's authority ends while nobody knows what happened.
        const authority = await prisma.erpNapAuthority.findFirstOrThrow({ where: { id: r.authorityId } });
        await revokeNapAuthority(owner, r.authorityId, { revocationCode: 'MANDATE_ENDED', expectedVersion: authority.version });

        // Another person tries again, also with an authority of their own.
        const second = await desk.authorityFor(r.taxpayerId, ['SAF_T']);
        const again = (authorityId: string) => prepareErpFilingAttempt(controller, { packetId: r.packetId, authorityId, ownerUserId: w.user.controller, commandId: t.cmd() });
        const refusals = [await reasonOf(again(second)), await reasonOf(handOffErpFilingAttempt(controller, first.id, { expectedVersion: lost.version, commandId: t.cmd() }))];
        expect(refusals).toEqual(['ERP_FILING_ATTEMPT_OPEN', 'ERP_FILING_ATTEMPT_STATE']);
        expect(channel.asked).toBe(1);
        expect((await listUnresolvedErpFilingAttempts(controller, { bookId: r.bookId })).rows).toMatchObject([{ id: first.id, status: 'UNKNOWN', open: true }]);

        // The backup takes the attempt over and settles it from what the portal shows, with the proof.
        const taken = await changeErpFilingAttemptOwner(controller, first.id, { expectedVersion: lost.version, ownerUserId: w.user.controller, commandId: t.cmd() });
        const settle = (evidenceSha256?: string) =>
            recordErpFilingNotSent(controller, first.id, { expectedVersion: taken.version, code: 'NOT_IN_PORTAL', evidenceSha256, commandId: t.cmd() });
        expect(await reasonOf(settle())).toBe('ERP_FILING_EVIDENCE_REQUIRED');
        expect(await settle(NOTICE)).toMatchObject({ status: 'NOT_SENT', ownerUserId: w.user.controller });

        // The ended authority files nothing more. The fallback is the portal, by somebody who may file.
        channel.send = null;
        expect(await reasonOf(again(r.authorityId))).toBe('ERP_NAP_AUTHORITY_REVOKED');
        expect(await reasonOf(prepareErpFilingAttempt(clerk, { packetId: r.packetId, authorityId: second, ownerUserId: w.user.controller, commandId: t.cmd() }))).toBe('ERP_FILINGS_MANAGE_REQUIRED');
        const portal = await again(second);
        expect(portal).toMatchObject({ attemptChannel: 'PORTAL_HANDOFF', attemptNo: 2, replacesAttemptId: first.id });
        const handed = await handOffErpFilingAttempt(controller, portal.id, { expectedVersion: 1, commandId: t.cmd() });
        const receipt = (a: { id: string; version: number }, incomingNumber: string) =>
            recordErpFilingReceipt(controller, a.id, { expectedVersion: a.version, incomingNumber, receivedAt: new Date().toISOString(), acquisition: 'PORTAL', commandId: t.cmd() });
        const received = await receipt(handed, '1600-7001');
        expect(received).toMatchObject({ status: 'RECEIVED' });
        expect(await filed()).toBe('HANDED_OFF');

        // The file is refused, and only a new revision is filed after that.
        const decide = (a: { id: string; version: number }, over: { outcome: 'ACCEPTED' | 'REJECTED'; rejectionCodes?: string[] }) =>
            recordErpFilingDecision(controller, a.id, { expectedVersion: a.version, decidedAt: new Date().toISOString(), acquisition: 'PORTAL', noticeSha256: NOTICE, commandId: t.cmd(), ...over });
        expect(await decide(received, { outcome: 'REJECTED', rejectionCodes: ['SAFT-104'] })).toMatchObject({ status: 'REJECTED', nextStep: 'CORRECT_REJECTION' });
        expect(await reasonOf(again(second))).toBe('ERP_FILING_PACKET_STATE');
        const corrected = await f.approved(r.bookId, 'SAF_T', r.periodLabel);
        expect(corrected).toMatchObject({ amendsPacketId: r.packetId, amendmentBasis: 'REJECTED_BY_AUTHORITY' });
        const third = await prepareErpFilingAttempt(controller, { packetId: corrected.id, authorityId: second, ownerUserId: w.user.controller, commandId: t.cmd() });
        const last = await receipt(await handOffErpFilingAttempt(controller, third.id, { expectedVersion: 1, commandId: t.cmd() }), '1600-7002');
        expect(await decide(last, { outcome: 'ACCEPTED' })).toMatchObject({ status: 'ACCEPTED', attemptNo: 3 });
        expect(await filed()).toBe('FILED');
        expect(channel.asked).toBe(1);
        expect((await listUnresolvedErpFilingAttempts(controller, { bookId: r.bookId })).rows).toEqual([]);

        // What was measured is read from the records, never typed from memory.
        const attempts = await prisma.erpFilingAttempt.findMany({ where: { tenantId: w.T1, bookId: r.bookId }, orderBy: { attemptNo: 'asc' }, select: { id: true, attemptStatus: true } });
        expect(attempts.map((a) => [a.id, a.attemptStatus])).toEqual([[first.id, 'NOT_SENT'], [portal.id, 'REJECTED'], [third.id, 'ACCEPTED']]);
        const steps = async (attemptId: string) => (await getErpFilingAttempt(controller, attemptId)).events.length;
        const drills: Array<[ErpDrillKind, string, Record<string, number>]> = [
            ['NAP_OUTAGE', first.id, { CHANNEL_ASKED: channel.asked, ATTEMPTS: attempts.length, ACCEPTED: attempts.filter((a) => a.attemptStatus === 'ACCEPTED').length }],
            ['DEADLINE_TIMEOUT', first.id, { UNCERTAIN: 1, RETRIES_REFUSED: refusals.length, HISTORY_STEPS: await steps(first.id) }],
            ['SIGNER_LOST', first.id, { AUTHORITIES_ENDED: 1, OPEN_AFTER: 0, HISTORY_STEPS: await steps(first.id) }],
            ['AUTHORIZED_FALLBACK', portal.id, { FILES_HANDED_OFF: 1, UNAUTHORISED_REFUSED: 1, HISTORY_STEPS: await steps(portal.id) }],
            ['REJECTED_FILE', third.id, { FILES_REFUSED: 1, REVISIONS: 2, HISTORY_STEPS: await steps(third.id) }],
        ];
        expect(drills.map(([kind]) => kind).sort()).toEqual([...ERP_FILING_DRILL_KINDS].sort());
        for (const [drillKind, attemptId, measures] of drills) {
            const drill = await recordErpDrill(controller, input(r.bookId, { drillKind, attemptId, measures, startedAt: began.toISOString(), finishedAt: new Date().toISOString(), evidenceReference: `DRILL-${drillKind}` }));
            expect(drill).toMatchObject({ attemptId, measures });
            await reviewErpDrill(owner, drill.id, { decision: 'CONFIRMED', expectedVersion: 1 });
        }
        const now = await standing(r.bookId);
        for (const kind of ERP_DRILL_KINDS) expect([kind, now[kind] !== null]).toEqual([kind, (ERP_FILING_DRILL_KINDS as readonly ErpDrillKind[]).includes(kind)]);

        // An attempt of another book is not this book's proof.
        expect(await reasonOf(recordErpDrill(controller, input(book.bookId, { drillKind: 'NAP_OUTAGE', attemptId: first.id })))).toBe('status-404');
    });

    it('hands nothing off while the switch is off, which is how the product ships', async () => {
        const real = jest.requireActual('@/lib/erp/filing/brake') as { ERP_FILING_DISPATCH_ACTIVE: boolean };
        expect(real.ERP_FILING_DISPATCH_ACTIVE).toBe(false);
        const r = await readyToFile();
        channel.send = async () => { channel.asked += 1; return { sent: false }; };
        const a = await prepareErpFilingAttempt(owner, { packetId: r.packetId, authorityId: r.authorityId, ownerUserId: w.user.owner, commandId: t.cmd() });
        stand.dispatch = false;
        expect(await reasonOf(handOffErpFilingAttempt(owner, a.id, { expectedVersion: 1, commandId: t.cmd() }))).toBe('ERP_FILING_DISPATCH_PAUSED');
        expect(channel.asked).toBe(0);
    });
});
