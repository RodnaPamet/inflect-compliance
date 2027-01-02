/**
 * The hardening review of filings (Inflect Business P19.H), continued from
 * erp-filing-review-access.test.ts: the database without the application.
 * Every refusal is asked twice, as the application's own role and as the
 * owner of the tables, because a defect in a usecase reaches it as the first
 * and a repair script as the second.
 */
import { PrismaClient } from '@prisma/client';
import { runInTenantContext } from '@/lib/db-context';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, type LedgerPerson } from '../helpers/erp-ledger-fixture';
import { taxWorld } from '../helpers/erp-tax-fixture';
import { filingWorld } from '../helpers/erp-filing-fixture';
import { filingDesk, stand } from '../helpers/erp-filing-stand-in';
import { prepareErpFilingPacket, submitErpFilingPacket } from '@/app-layer/usecases/erp/filing/packets';
import { handOffErpFilingAttempt, prepareErpFilingAttempt } from '@/app-layer/usecases/erp/filing/attempts';
import { recordErpFilingDecision, recordErpFilingNotSent, recordErpFilingReceipt } from '@/app-layer/usecases/erp/filing/attempt-outcomes';
import { setErpFilingApproverSetting } from '@/app-layer/usecases/erp/filing/approver';

jest.mock('@/app-layer/usecases/erp/filing/services', () => ({ packetServiceOf: jest.requireActual('../helpers/erp-filing-stand-in').packetServiceOf }));
jest.mock('@/lib/erp/filing/brake', () => jest.requireActual('../helpers/erp-filing-stand-in').brake(jest.requireActual('@/lib/erp/filing/brake')));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(400_000);
const w = ledgerWorld(prisma, 'erpfildb');
const t = taxWorld(prisma, w);
const f = filingWorld(prisma, w, t);
const desk = filingDesk(prisma, w, t, f, 'DB');
const SHA = 'd'.repeat(64);
const TABLES = ['ErpFilingScope', 'ErpFilingApproverSetting', 'ErpCitYear', 'ErpCitProfile', 'ErpCitEntry', 'ErpSaftProfile', 'ErpSaftParty', 'ErpSaftMapping', 'ErpFilingPacket', 'ErpFilingPacketPart', 'ErpFilingAttempt', 'ErpFilingAttemptEvent'];

beforeAll(async () => { await w.setUp(); });
afterEach(() => { Object.assign(stand, { dispatch: true, source: 'b'.repeat(64), steps: 1 }); });
afterAll(async () => {
    await w.tearDown([...f.tables()]);
    await prisma.$disconnect();
});

const messageOf = async (p: Promise<unknown>) => { try { return `admitted ${await p}`; } catch (err) { return String((err as Error).message); } };
const raw = (sql: string, ...args: unknown[]) => messageOf(prisma.$executeRawUnsafe(sql, ...args));
const asApp = async (person: LedgerPerson, sql: string, ...args: unknown[]) => {
    const ctx = await t.as(person);
    return messageOf(runInTenantContext(ctx, (db) => db.$executeRawUnsafe(sql, ...args)));
};
/** Neither role may: the application's, then the tables' owner. */
async function refused(why: string, sql: string, ...args: unknown[]) {
    expect({ role: 'app_user', sql, said: await asApp('owner', sql, ...args) }).toEqual({ role: 'app_user', sql, said: expect.stringContaining(why) });
    expect({ role: 'owner', sql, said: await raw(sql, ...args) }).toEqual({ role: 'owner', sql, said: expect.stringContaining(why) });
}
/** Insert a copy of a row under a new id, with some columns changed. `ov` values are SQL. */
async function copied(table: string, id: string, ov: Record<string, string>) {
    const cols = (await prisma.$queryRawUnsafe<Array<{ c: string }>>(`SELECT column_name AS c FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1`, table)).map((r) => r.c);
    const all: Record<string, string> = { id: `'copy-' || gen_random_uuid()`, ...(cols.includes('commandId') ? { commandId: 'gen_random_uuid()::text' } : {}), ...ov };
    expect(Object.keys(ov).filter((c) => !cols.includes(c))).toEqual([]);
    return `INSERT INTO "${table}" (${cols.map((c) => `"${c}"`).join(', ')}) SELECT ${cols.map((c) => all[c] ?? `s."${c}"`).join(', ')} FROM "${table}" s WHERE s."id" = '${id}'`;
}
const movePacket = (set: string) => `UPDATE "ErpFilingPacket" SET ${set}, "version" = "version" + 1 WHERE "id" = $1`;
const moveAttempt = (set: string) => `UPDATE "ErpFilingAttempt" SET ${set}, "version" = "version" + 1 WHERE "id" = $1`;
const packetAt = (id: string) => prisma.erpFilingPacket.findUniqueOrThrow({ where: { id } });
const attemptAt = (id: string) => prisma.erpFilingAttempt.findUniqueOrThrow({ where: { id } });

/** A filing taken as far as asked, by the product itself. */
async function filing(to: 'READY' | 'DISPATCHING' | 'RECEIVED' | 'ACCEPTED' | 'REJECTED' | 'NOT_SENT', number = 'NAP-X') {
    const r = await desk.ready();
    const owner = await t.as('owner');
    let a: { id: string; version: number } = await prepareErpFilingAttempt(owner, { packetId: r.packetId, authorityId: r.authorityId, ownerUserId: w.user.owner, commandId: t.cmd() });
    if (to === 'NOT_SENT') a = await recordErpFilingNotSent(owner, a.id, { expectedVersion: a.version, code: 'CANCELLED_BEFORE_HANDOFF', commandId: t.cmd() });
    else if (to !== 'READY') a = await handOffErpFilingAttempt(owner, a.id, { expectedVersion: a.version, commandId: t.cmd() });
    if (['RECEIVED', 'ACCEPTED', 'REJECTED'].includes(to)) {
        a = await recordErpFilingReceipt(owner, a.id, { expectedVersion: a.version, commandId: t.cmd(), incomingNumber: number, receivedAt: new Date().toISOString(), acquisition: 'PORTAL' });
    }
    if (to === 'ACCEPTED' || to === 'REJECTED') {
        a = await recordErpFilingDecision(owner, a.id, { expectedVersion: a.version, commandId: t.cmd(), outcome: to, decidedAt: new Date().toISOString(), acquisition: 'PORTAL', noticeSha256: SHA, ...(to === 'REJECTED' ? { rejectionCodes: ['E101'] } : {}) });
    }
    return { ...r, attemptId: a.id, filingId: (await desk.filingOf(r.bookId)).id };
}
/** The next step of an attempt, as the history would hold it. */
const stepSql = async (attemptId: string, ov: Record<string, string>) => {
    const first = await prisma.erpFilingAttemptEvent.findFirstOrThrow({ where: { attemptId, attemptVersion: 1 } });
    const a = await attemptAt(attemptId);
    return copied('ErpFilingAttemptEvent', first.id, { attemptVersion: String(a.version + 1), fromStatus: `'${a.attemptStatus}'`, ...ov });
};

describe('what a packet says', () => {
    const CONTENT: Array<[string, string]> = [
        ['contentHash', `'${SHA}'`], ['contentJson', `'{"tax":1}'`], ['buildJson', `'{"written":1}'`], ['findingsJson', `'[]'::jsonb || '[1]'`], ['blockerCount', '"blockerCount" + 1'],
        ['warningCount', '"warningCount" + 1'], ['warningCodes', `ARRAY['X']`], ['contributorUserIds', `array_append("contributorUserIds", 'somebody')`],
        ['sourceHash', `'${SHA}'`], ['rulesetVersion', `'other/1'`], ['rulesetHash', `'${SHA}'`], ['periodLabel', `'2026-02'`], ['bookId', `'elsewhere'`], ['tenantId', `'elsewhere'`],
        ['preparedByUserId', `'somebody'`], ['revision', '"revision" + 1'], ['commandHash', `'${SHA}'`], ['createdAt', `now() + interval '1 day'`],
        ['filingService', `'CIT_ANNUAL_RETURN'`], ['datasetKind', `'ANNUAL'`], ['commandId', `'other'`], ['amendsPacketId', `'elsewhere'`], ['amendmentBasis', `'STATUTORY_CORRECTION'`],
    ];

    test.each(['DRAFT', 'PENDING_APPROVAL', 'APPROVED'] as const)('is frozen as %s, column by column', async (status) => {
        const b = await desk.open();
        const id = status === 'APPROVED' ? (await f.approved(b.bookId, 'SAF_T', '2026-01')).id : (await f.draft(b.bookId, 'SAF_T', '2026-01')).id;
        if (status === 'PENDING_APPROVAL') await submitErpFilingPacket(await t.as('clerk'), id, { expectedVersion: (await packetAt(id)).version });
        const before = await packetAt(id);
        expect(before.packetStatus).toBe(status);
        for (const [column, value] of CONTENT) await refused('ERP_FILING_PACKET_FIXED: what a packet says is frozen', movePacket(`"${column}" = ${value}`), id);
        expect(await packetAt(id)).toEqual(before);
    });

    test('covers every column but its status, its steps and its own id', async () => {
        const cols = await prisma.$queryRaw<Array<{ c: string }>>`SELECT column_name AS c FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ErpFilingPacket'`;
        const steps = ['packetStatus', 'submittedByUserId', 'submittedAt', 'approvedByUserId', 'approvedAlone', 'approvedAt', 'packetHash', 'acceptedWarnings', 'settledOutcome', 'settledAt', 'closedCode', 'closedByUserId', 'closedAt', 'version'];
        expect(cols.map((r) => r.c).sort()).toEqual([...CONTENT.map(([c]) => c), ...steps, 'id'].sort());
    });

    test('takes no step back, none twice and none that was recorded again', async () => {
        const b = await desk.open();
        const { id } = await f.approved(b.bookId, 'SAF_T', '2026-01');
        for (const back of ['BUILDING', 'DRAFT', 'PENDING_APPROVAL', 'INVALIDATED']) await refused('ERP_FILING_PACKET_FIXED: a packet moves only forward', movePacket(`"packetStatus" = '${back}'`), id);
        await refused('ERP_FILING_PACKET_FIXED: versions move by one', `UPDATE "ErpFilingPacket" SET "version" = "version" + 2 WHERE "id" = $1`, id);
        await refused('ERP_FILING_PACKET_FIXED: versions move by one', `UPDATE "ErpFilingPacket" SET "packetHash" = '${SHA}' WHERE "id" = $1`, id);
        const CLOSE = `"packetStatus" = 'WITHDRAWN', "closedCode" = 'OTHER', "closedByUserId" = "preparedByUserId", "closedAt" = now()`;
        for (const step of [`"packetHash" = '${SHA}'`, `"approvedByUserId" = 'somebody'`, `"approvedAt" = now() + interval '1 day'`, `"submittedByUserId" = 'somebody'`, `"submittedAt" = now() + interval '1 day'`, `"acceptedWarnings" = ARRAY['X']`]) {
            await refused('ERP_FILING_PACKET_FIXED: a recorded step is never rewritten', movePacket(`${CLOSE}, ${step}`), id);
        }
        expect(await raw(movePacket(CLOSE), id)).toBe('admitted 1');
        await refused('ERP_FILING_PACKET_FIXED: a packet moves only forward', movePacket(`"packetStatus" = 'APPROVED', "closedCode" = NULL, "closedAt" = NULL, "closedByUserId" = NULL`), id);
    });

    test('its parts are written while it is being written, once, and only a key rotation touches them', async () => {
        const b = await desk.open();
        const { id } = await f.approved(b.bookId, 'SAF_T', '2026-01');
        const part = await prisma.erpFilingPacketPart.findFirstOrThrow({ where: { packetId: id } });
        await refused('ERP_FILING_PACKET_FIXED: a part belongs to its own packet', await copied('ErpFilingPacketPart', part.id, { partNo: '2' }));
        for (const set of [`"partSha256" = '${SHA}'`, '"byteLength" = 1', '"recordCount" = 9', '"partNo" = 3', `"filingPartBase64" = 'cGxhaW4='`, `"filingPartBase64" = 'v2:x', "partSha256" = '${SHA}'`]) {
            await refused('ERP_FILING_WRITTEN_ONCE', `UPDATE "ErpFilingPacketPart" SET ${set} WHERE "id" = $1`, part.id);
        }
        expect(await raw(`UPDATE "ErpFilingPacketPart" SET "filingPartBase64" = 'v2:rewrapped' WHERE "id" = $1`, part.id)).toBe('admitted 1');
        // Never back from the workspace's own key to the master key.
        await refused('ERP_FILING_WRITTEN_ONCE', `UPDATE "ErpFilingPacketPart" SET "filingPartBase64" = 'v1:rewrapped' WHERE "id" = $1`, part.id);
        stand.steps = 2;
        const c = await desk.open('CIT_ANNUAL_RETURN');
        const writing = await prepareErpFilingPacket(await t.as('clerk'), { bookId: c.bookId, service: 'CIT_ANNUAL_RETURN', periodLabel: '2025', commandId: t.cmd() });
        expect(writing.packetStatus).toBe('BUILDING');
        await refused('ERP_FILING_PACKET_FIXED: a part belongs to its own packet', await copied('ErpFilingPacketPart', part.id, { packetId: `'${writing.id}'`, partNo: '7' }));
    });
});

describe('who a packet may be approved by, and from what', () => {
    const APPROVE = (by: string, more = '') => movePacket(`"packetStatus" = 'APPROVED', "approvedByUserId" = '${by}', "approvedAt" = now(), "packetHash" = '${SHA}', "acceptedWarnings" = "warningCodes"${more}`);
    async function waiting() {
        const b = await desk.open();
        const d = await f.draft(b.bookId, 'SAF_T', '2026-01');
        const s = await submitErpFilingPacket(await t.as('owner'), d.id, { expectedVersion: d.version });
        return { ...b, id: s.id };
    }

    test('a person who prepared or submitted it is not a second person, whatever the row claims', async () => {
        const p = await waiting();
        for (const by of [w.user.clerk, w.user.owner]) {
            await refused('ErpFilingPacket_shape', APPROVE(by), p.id);
            await refused('ERP_FILING_SELF_APPROVAL', APPROVE(by, ', "approvedAlone" = true'), p.id);
        }
        await setErpFilingApproverSetting(await t.as('owner'), { bookId: p.bookId, secondApprover: false, expectedRevision: 0 });
        // Once the owner allows it, it still has to be said.
        await refused('ErpFilingPacket_shape', APPROVE(w.user.owner), p.id);
        expect(await raw(APPROVE(w.user.owner, ', "approvedAlone" = true'), p.id)).toBe('admitted 1');
    });

    test('its hashes, its warnings and the rules it was built with are part of the approval', async () => {
        const p = await waiting();
        const by = w.user.controller;
        await refused('ErpFilingPacket_shape', APPROVE(by).replace(SHA, 'ABC'), p.id);
        await refused('ErpFilingPacket_shape', APPROVE(by).replace(`"packetHash" = '${SHA}', `, ''), p.id);
        await refused('ErpFilingPacket_shape', APPROVE(by).replace('"acceptedWarnings" = "warningCodes"', `"acceptedWarnings" = ARRAY['SOMETHING']`), p.id);
        await refused('ErpFilingPacket_shape', movePacket(`"packetStatus" = 'APPROVED'`), p.id);
        const review = await prisma.erpTaxRulesetReview.findFirstOrThrow({ where: { bookId: p.bookId, rulesetVersion: 'stand-in/1' } });
        const outcome = await copied('ErpTaxRulesetReview', review.id, { reviewOutcome: `'REFUSED'`, createdAt: `now() + interval '1 minute'` });
        expect(await raw(outcome)).toBe('admitted 1');
        await refused('ERP_TAX_RULESET_NOT_APPROVED', APPROVE(by), p.id);
    });

    test('it is written only for a period that somebody approved is owed, from its first piece', async () => {
        const b = await desk.open();
        const { id } = await f.draft(b.bookId, 'SAF_T', '2026-01');
        const FRESH = { revision: '2', packetStatus: `'BUILDING'`, version: '1', contentHash: 'NULL', contentJson: 'NULL', findingsJson: 'NULL' };
        await refused('ERP_FILING_PACKET_FIXED: a packet starts by being written', await copied('ErpFilingPacket', id, { revision: '2' }));
        await refused('ERP_FILING_NOT_IN_SCOPE', await copied('ErpFilingPacket', id, { ...FRESH, periodLabel: `'2019-12'` }));
        await refused('ERP_FILING_NOT_IN_SCOPE', await copied('ErpFilingPacket', id, { ...FRESH, filingService: `'CIT_ANNUAL_RETURN'`, datasetKind: `'ANNUAL_RETURN'`, periodLabel: `'2025'` }));
        await refused('ERP_FILING_PACKET_FIXED: a correction names a settled packet of its own period', await copied('ErpFilingPacket', id, { ...FRESH, amendsPacketId: `'${id}'`, amendmentBasis: `'STATUTORY_CORRECTION'` }));
        // The filing it stands for is one at a time.
        expect(await raw(await copied('ErpFilingPacket', id, FRESH))).toMatch(/duplicate key|23505/);
        const other = await filing('ACCEPTED', 'NAP-AMEND');
        await refused('ERP_FILING_PACKET_FIXED: a correction names a settled packet of its own period', await copied('ErpFilingPacket', id, { ...FRESH, amendsPacketId: `'${other.packetId}'`, amendmentBasis: `'STATUTORY_CORRECTION'` }));
    });

    test('a decision about scope starts as a proposal, is decided once and by a second person', async () => {
        const b = await desk.open();
        const done = await prisma.erpFilingScope.findFirstOrThrow({ where: { bookId: b.bookId } });
        await refused('ERP_FILING_SCOPE_FIXED', await copied('ErpFilingScope', done.id, { revision: '2' }));
        for (const set of [`"scopeDecision" = 'OUT_OF_SCOPE'`, `"scopeStatus" = 'DECLINED'`, `"effectiveFrom" = '2019-01-01'`, `"proofSha256" = '${SHA}'`]) {
            await refused('ERP_FILING_SCOPE_FIXED', `UPDATE "ErpFilingScope" SET ${set}, "version" = "version" + 1 WHERE "id" = $1`, done.id);
        }
        expect(await raw(await copied('ErpFilingScope', done.id, { revision: '2', scopeStatus: `'PROPOSED'`, version: '1', decidedByUserId: 'NULL', decidedAt: 'NULL' }))).toBe('admitted 1');
        const open = await prisma.erpFilingScope.findFirstOrThrow({ where: { bookId: b.bookId, revision: 2 } });
        const DECIDE = `UPDATE "ErpFilingScope" SET "scopeStatus" = 'APPROVED', "decidedByUserId" = "statedByUserId", "decidedAt" = now(), "version" = 2`;
        await refused('ErpFilingScope_shape', `${DECIDE} WHERE "id" = $1`, open.id);
        await refused('ERP_FILING_SELF_APPROVAL', `${DECIDE}, "approvedAlone" = true WHERE "id" = $1`, open.id);
    });
});

describe('an attempt', () => {
    test('moves only to the step its history already holds, one version at a time', async () => {
        const x = await filing('READY');
        const SENT = `"attemptStatus" = 'DISPATCHING', "dispatchedAt" = now(), "dispatchedByUserId" = '${w.user.owner}'`;
        await refused('ERP_FILING_ATTEMPT_FIXED: a step is written to the history first', moveAttempt(SENT), x.attemptId);
        await refused('ERP_FILING_ATTEMPT_FIXED: a step is written to the history first', moveAttempt(`"ownerUserId" = '${w.user.controller}'`), x.attemptId);
        await refused('ERP_FILING_ATTEMPT_FIXED: a step is written to the history first', moveAttempt(`${SENT}, "attemptStatus" = 'RECEIVED', "incomingNumber" = 'N', "receivedAt" = now()`).replace(`"attemptStatus" = 'DISPATCHING', `, ''), x.attemptId);
        await refused('ERP_FILING_ATTEMPT_FIXED: an attempt is prepared once', await stepSql(x.attemptId, { fromStatus: 'NULL' }));
        const OUT = { eventKind: `'HANDED_OFF'`, toStatus: `'DISPATCHING'` };
        await refused('ERP_FILING_ATTEMPT_FIXED: this step does not follow', await stepSql(x.attemptId, { ...OUT, attemptVersion: '3' }));
        await refused('ERP_FILING_ATTEMPT_FIXED: this step does not follow', await stepSql(x.attemptId, { eventKind: `'RECEIPT'`, fromStatus: `'DISPATCHING'`, toStatus: `'RECEIVED'`, incomingNumber: `'N'`, acquisition: `'PORTAL'` }));
        // A step that no attempt takes is not a step of the history either.
        await refused('ErpFilingAttemptEvent_shape', await stepSql(x.attemptId, { eventKind: `'ACCEPTED'`, toStatus: `'ACCEPTED'`, noticeSha256: `'${SHA}'`, acquisition: `'PORTAL'` }));
        expect(await attemptAt(x.attemptId)).toMatchObject({ attemptStatus: 'READY', version: 1 });

        for (const set of [`"packetHash" = '${SHA}'`, `"filingId" = 'elsewhere'`, `"packetId" = 'elsewhere'`, `"authorityId" = 'elsewhere'`, `"attemptChannel" = 'APPROVED_API'`, `"adapterCode" = 'other'`, '"attemptNo" = 2', `"tenantId" = 'elsewhere'`]) {
            await refused('ERP_FILING_ATTEMPT_FIXED: what an attempt files never changes', moveAttempt(set), x.attemptId);
        }
    });

    test.each(['ACCEPTED', 'REJECTED', 'NOT_SENT'] as const)('is final once it is %s', async (end) => {
        const x = await filing(end, `NAP-F-${end}`);
        await refused('ERP_FILING_ATTEMPT_FIXED: a settled attempt is final', moveAttempt(`"attemptStatus" = 'UNKNOWN', "settledAt" = NULL`), x.attemptId);
        await refused('ERP_FILING_ATTEMPT_FIXED: a settled attempt is final', moveAttempt(`"ownerUserId" = '${w.user.controller}'`), x.attemptId);
        const next = await stepSql(x.attemptId, { eventKind: `'OWNER_CHANGED'`, toStatus: `'${end}'` });
        await refused('ErpFilingAttemptEvent_shape', next);
    });

    test('keeps its receipt: the number is not rewritten or taken off without the step that says so', async () => {
        const x = await filing('RECEIVED', 'NAP-KEEP');
        await refused('ERP_FILING_ATTEMPT_FIXED: a recorded step is never rewritten', moveAttempt(`"incomingNumber" = 'NAP-OTHER'`), x.attemptId);
        await refused('ERP_FILING_ATTEMPT_FIXED: a recorded step is never rewritten', moveAttempt(`"attemptStatus" = 'UNKNOWN', "incomingNumber" = NULL, "receivedAt" = NULL`), x.attemptId);
        await refused('ERP_FILING_ATTEMPT_FIXED: a recorded step is never rewritten', moveAttempt(`"dispatchedAt" = now() + interval '1 day'`), x.attemptId);
        // Its acceptance is the authority's notice, not the number.
        await refused('ErpFilingAttemptEvent_shape', await stepSql(x.attemptId, { eventKind: `'ACCEPTED'`, toStatus: `'ACCEPTED'`, acquisition: `'PORTAL'` }));
        await refused('ERP_FILING_ATTEMPT_FIXED: a step is written to the history first', moveAttempt(`"attemptStatus" = 'ACCEPTED', "settledAt" = now()`), x.attemptId);
    });

    test('is one at a time for a filing, and follows the one before it', async () => {
        const NEXT = { attemptStatus: `'READY'`, version: '1', attemptNo: '2', dispatchedAt: 'NULL', dispatchedByUserId: 'NULL', incomingNumber: 'NULL', receivedAt: 'NULL', settledAt: 'NULL', correctionDueDay: 'NULL' };
        for (const at of ['READY', 'DISPATCHING', 'RECEIVED'] as const) {
            const x = await filing(at, `NAP-O-${at}`);
            await refused('ERP_FILING_ATTEMPT_OPEN', await copied('ErpFilingAttempt', x.attemptId, { ...NEXT, replacesAttemptId: `'${x.attemptId}'` }));
            await refused('ErpFilingAttempt_shape', await copied('ErpFilingAttempt', x.attemptId, NEXT));
            expect(await raw(await copied('ErpFilingAttempt', x.attemptId, { ...NEXT, attemptNo: '1' }))).toMatch(/duplicate key|23505/);
        }
        const done = await filing('NOT_SENT');
        await refused('ERP_FILING_ATTEMPT_FIXED: an attempt starts ready', await copied('ErpFilingAttempt', done.attemptId, { ...NEXT, attemptStatus: `'NOT_SENT'`, settledAt: 'now()', replacesAttemptId: `'${done.attemptId}'` }));
        await refused('ERP_FILING_ATTEMPT_OPEN', await copied('ErpFilingAttempt', done.attemptId, { ...NEXT, attemptNo: '3', replacesAttemptId: `'${done.attemptId}'` }));
        expect(await raw(await copied('ErpFilingAttempt', done.attemptId, { ...NEXT, replacesAttemptId: `'${done.attemptId}'` }))).toBe('admitted 1');
    });

    test('files an approved packet of its own filing, under the hash that was approved', async () => {
        const [x, y] = [await filing('NOT_SENT'), await filing('NOT_SENT')];
        const NEXT = { attemptStatus: `'READY'`, version: '1', attemptNo: '2', settledAt: 'NULL', replacesAttemptId: `'${x.attemptId}'` };
        const OWN = 'ERP_FILING_ATTEMPT_FIXED: an attempt files an approved packet of its own filing';
        await refused(OWN, await copied('ErpFilingAttempt', x.attemptId, { ...NEXT, packetHash: `'${SHA}'` }));
        await refused(OWN, await copied('ErpFilingAttempt', x.attemptId, { ...NEXT, packetId: `'${y.packetId}'`, packetHash: `'${(await packetAt(y.packetId)).packetHash}'` }));
        await refused(OWN, await copied('ErpFilingAttempt', x.attemptId, { ...NEXT, filingId: `'${y.filingId}'` }));
        expect(await raw(movePacket(`"packetStatus" = 'WITHDRAWN', "closedCode" = 'OTHER', "closedByUserId" = '${w.user.owner}', "closedAt" = now()`), x.packetId)).toBe('admitted 1');
        await refused(OWN, await copied('ErpFilingAttempt', x.attemptId, NEXT));
    });

    test('shares its incoming number with no other filing', async () => {
        const [first, second] = [await filing('RECEIVED', 'NAP-ONCE'), await filing('DISPATCHING')];
        const step = await stepSql(second.attemptId, { eventKind: `'RECEIPT'`, toStatus: `'RECEIVED'`, incomingNumber: `'NAP-ONCE'`, acquisition: `'PORTAL'` });
        expect(await raw(step)).toBe('admitted 1');
        const TAKE = moveAttempt(`"attemptStatus" = 'RECEIVED', "incomingNumber" = 'NAP-ONCE', "receivedAt" = now()`);
        expect(await asApp('owner', TAKE, second.attemptId)).toMatch(/duplicate key|23505/);
        expect(await raw(TAKE, second.attemptId)).toMatch(/duplicate key|23505/);
        // Nor does it take a number its own history did not name.
        await refused('ERP_FILING_ATTEMPT_FIXED: a step is written to the history first', TAKE.replace('NAP-ONCE', 'NAP-TWICE'), second.attemptId);
        expect([(await attemptAt(first.attemptId)).incomingNumber, (await attemptAt(second.attemptId)).incomingNumber]).toEqual(['NAP-ONCE', null]);
    });
});

describe('what the register and the packet conclude', () => {
    const FILED = (number: string) => `UPDATE "ErpFilingObligation" SET "status" = 'FILED', "filingReference" = '${number}', "filedOn" = current_date, "recordedByUserId" = '${w.user.owner}', "version" = "version" + 1 WHERE "id" = $1`;

    test('nothing is filed on a receipt, on a rejection or on another number', async () => {
        const got = await filing('RECEIVED', 'NAP-G-1');
        await refused('ERP_FILING_NEEDS_PROCESSING_DECISION', FILED('NAP-G-1'), got.filingId);
        const no = await filing('REJECTED', 'NAP-G-2');
        await refused('ERP_FILING_NEEDS_PROCESSING_DECISION', FILED('NAP-G-2'), no.filingId);
        const sent = await filing('DISPATCHING');
        await refused('ERP_FILING_NEEDS_PROCESSING_DECISION', FILED('NAP-G-3'), sent.filingId);
        for (const id of [got.filingId, no.filingId, sent.filingId]) expect((await prisma.erpFilingObligation.findUniqueOrThrow({ where: { id } })).status).toBe('HANDED_OFF');
    });

    test('nothing is handed off without its attempt, or waved away without the decision', async () => {
        const x = await filing('READY');
        const HANDED = `UPDATE "ErpFilingObligation" SET "status" = 'HANDED_OFF', "authorityId" = '${x.authorityId}', "handedOffAt" = now(), "handedOffByUserId" = '${w.user.owner}', "version" = "version" + 1 WHERE "id" = $1`;
        await refused('ERP_FILING_NEEDS_ATTEMPT', HANDED, x.filingId);
        await refused('ERP_FILING_SCOPE_NOT_APPROVED', `UPDATE "ErpFilingObligation" SET "status" = 'NOT_REQUIRED', "version" = "version" + 1 WHERE "id" = $1`, x.filingId);
        await refused('ERP_FILING_NEEDS_PROCESSING_DECISION', FILED('NAP-H-1'), x.filingId);
    });

    test('a packet is settled by the decision on its attempt, and not taken back while that is awaited', async () => {
        const got = await filing('RECEIVED', 'NAP-S-1');
        const SETTLE = (o: string) => movePacket(`"settledOutcome" = '${o}', "settledAt" = now()`);
        await refused(`ERP_FILING_PACKET_FIXED: the authority's decision is recorded on the attempt first`, SETTLE('ACCEPTED'), got.packetId);
        await refused('ERP_FILING_ATTEMPT_OPEN', movePacket(`"packetStatus" = 'WITHDRAWN', "closedCode" = 'OTHER', "closedByUserId" = '${w.user.owner}', "closedAt" = now()`), got.packetId);
        const done = await filing('ACCEPTED', 'NAP-S-2');
        expect((await packetAt(done.packetId)).settledOutcome).toBe('ACCEPTED');
        await refused('ERP_FILING_PACKET_FIXED: a packet moves only forward', SETTLE('REJECTED'), done.packetId);
        await refused('ERP_FILING_PACKET_FIXED: a packet moves only forward', movePacket(`"packetStatus" = 'WITHDRAWN', "settledOutcome" = NULL, "settledAt" = NULL, "closedCode" = 'OTHER', "closedAt" = now()`), done.packetId);
        await refused('ERP_FILING_FIXED', `UPDATE "ErpFilingObligation" SET "filingReference" = 'NAP-S-3', "version" = "version" + 1 WHERE "id" = $1`, done.filingId);
    });
});

describe('the history', () => {
    test('is never edited: steps, who may approve alone, and what a code meant', async () => {
        const x = await filing('ACCEPTED', 'NAP-E-1');
        for (const e of await prisma.erpFilingAttemptEvent.findMany({ where: { attemptId: x.attemptId } })) {
            await refused('ERP_FILING_WRITTEN_ONCE', `UPDATE "ErpFilingAttemptEvent" SET "noticeSha256" = '${SHA}' WHERE "id" = $1`, e.id);
            await refused('ERP_FILING_WRITTEN_ONCE', `UPDATE "ErpFilingAttemptEvent" SET "recordedByUserId" = 'somebody' WHERE "id" = $1`, e.id);
        }
        await setErpFilingApproverSetting(await t.as('owner'), { bookId: x.bookId, secondApprover: false, expectedRevision: 0 });
        const set = await prisma.erpFilingApproverSetting.findFirstOrThrow({ where: { bookId: x.bookId } });
        await refused('ERP_FILING_WRITTEN_ONCE', `UPDATE "ErpFilingApproverSetting" SET "secondApprover" = true WHERE "id" = $1`, set.id);
        const map = await prisma.erpSaftMapping.create({ data: { tenantId: w.T1, bookId: x.bookId, mappingKind: 'UNIT', sourceKey: 'pcs', targetCode: 'C62', revision: 1, changedByUserId: w.user.owner } });
        await refused('ERP_FILING_WRITTEN_ONCE', `UPDATE "ErpSaftMapping" SET "targetCode" = 'KGM' WHERE "id" = $1`, map.id);
    });

    test.each(TABLES)('the application deletes nothing from %s', async (table) => {
        expect(await asApp('owner', `DELETE FROM "${table}"`)).toContain('permission denied');
    });

    test('that list is every table the phase added', async () => {
        const now = await prisma.$queryRaw<Array<{ n: string }>>`SELECT tablename AS n FROM pg_tables WHERE schemaname = 'public' AND (tablename LIKE 'ErpFiling%' OR tablename LIKE 'ErpCit%' OR tablename LIKE 'ErpSaft%')`;
        expect(now.map((r) => r.n).filter((n) => n !== 'ErpFilingObligation').sort()).toEqual([...TABLES].sort());
    });
});

describe('another workspace', () => {
    test('names no packet, attempt or filing of this one, and moves none', async () => {
        const x = await filing('DISPATCHING');
        const T2 = `'${w.T2}'`;
        const part = await prisma.erpFilingPacketPart.findFirstOrThrow({ where: { packetId: x.packetId } });
        const partSql = await copied('ErpFilingPacketPart', part.id, { tenantId: T2, partNo: '2' });
        const step = await stepSql(x.attemptId, { tenantId: T2, eventKind: `'UNCERTAIN'`, toStatus: `'UNKNOWN'`, outcomeCodes: `ARRAY['PORTAL_NO_ANSWER']` });
        const attempt = await copied('ErpFilingAttempt', x.attemptId, { tenantId: T2, attemptStatus: `'READY'`, version: '1', dispatchedAt: 'NULL', dispatchedByUserId: 'NULL' });
        expect(await raw(partSql)).toContain('ERP_FILING_PACKET_FIXED: a part belongs to its own packet');
        expect(await raw(step)).toContain(`ERP_FILING_ATTEMPT_FIXED: the attempt is not this workspace's`);
        expect(await raw(attempt)).toContain('ERP_FILING_ATTEMPT_FIXED: an attempt files an approved packet of its own filing');
        // The application's role cannot even read the row it would copy, so the values are given to it.
        const LITERAL = `INSERT INTO "ErpFilingAttemptEvent" ("id", "tenantId", "attemptId", "attemptVersion", "eventKind", "fromStatus", "toStatus", "occurredAt", "acquisition", "outcomeCodes", "ownerUserId", "recordedByUserId", "commandId", "commandHash")
            VALUES ('far-' || gen_random_uuid(), $1, $2, $3::int, 'UNCERTAIN', 'DISPATCHING', 'UNKNOWN', now(), 'INFLECT', ARRAY['PORTAL_NO_ANSWER'], $4, $4, gen_random_uuid()::text, '${SHA}')`;
        const version = (await attemptAt(x.attemptId)).version + 1;
        expect(await asApp('owner2', LITERAL, w.T2, x.attemptId, version, w.user.owner2)).toContain(`the attempt is not this workspace's`);
        expect(await asApp('owner2', LITERAL, w.T1, x.attemptId, version, w.user.owner2)).toContain(`the attempt is not this workspace's`);

        const MOVES = [
            [movePacket(`"packetStatus" = 'WITHDRAWN', "closedCode" = 'OTHER', "closedAt" = now()`), x.packetId], [moveAttempt(`"ownerUserId" = 'somebody'`), x.attemptId],
            [`UPDATE "ErpFilingObligation" SET "status" = 'FILED' WHERE "id" = $1`, x.filingId], [`UPDATE "ErpFilingPacketPart" SET "partNo" = 9 WHERE "id" = $1`, part.id],
        ] as const;
        for (const [sql, id] of MOVES) expect(await asApp('owner2', sql, id)).toBe('admitted 0');
        expect([(await packetAt(x.packetId)).packetStatus, (await attemptAt(x.attemptId)).attemptStatus]).toEqual(['APPROVED', 'DISPATCHING']);
    });

    test('nor does this one, once it no longer holds ERP', async () => {
        const x = await filing('ACCEPTED', 'NAP-M-1');
        const ctx = await t.as('owner');
        const counts = (held: typeof ctx) => runInTenantContext(held, async (db) => Promise.all(['ErpFilingPacket', 'ErpFilingPacketPart', 'ErpFilingAttempt', 'ErpFilingAttemptEvent', 'ErpFilingScope'].map(async (table) =>
            Number((await db.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM "${table}"`))[0].n))));
        expect((await counts(ctx)).every((n) => n > 0)).toBe(true);
        expect(await counts({ ...ctx, heldModules: ctx.heldModules?.filter((m) => m !== 'ERP') })).toEqual([0, 0, 0, 0, 0]);
        const part = await prisma.erpFilingPacketPart.findFirstOrThrow({ where: { packetId: x.packetId } });
        expect(await messageOf(runInTenantContext({ ...ctx, heldModules: [] }, (db) => db.$executeRawUnsafe(`UPDATE "ErpFilingPacketPart" SET "filingPartBase64" = 'v2:x' WHERE "id" = $1`, part.id)))).toBe('admitted 0');
    });
});
