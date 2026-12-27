/**
 * The hardening review of filings (Inflect Business P19.H), continued from
 * erp-filing-review-access.test.ts: two people press at the same moment. Each
 * act is raced on its own record and must leave one of itself, whoever wins,
 * and tell the other person something they can act on: never a crash, never a
 * second packet, attempt, receipt or decision.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld } from '../helpers/erp-ledger-fixture';
import { taxWorld } from '../helpers/erp-tax-fixture';
import { filingWorld } from '../helpers/erp-filing-fixture';
import { filingDesk, stand } from '../helpers/erp-filing-stand-in';
import {
    approveErpFilingPacket, continueErpFilingPacket, prepareErpFilingPacket, returnErpFilingPacket, submitErpFilingPacket, withdrawErpFilingPacket,
} from '@/app-layer/usecases/erp/filing/packets';
import { changeErpFilingAttemptOwner, handOffErpFilingAttempt, prepareErpFilingAttempt } from '@/app-layer/usecases/erp/filing/attempts';
import {
    recordErpFilingDecision, recordErpFilingNotSent, recordErpFilingReceipt, recordErpFilingUncertain, withdrawErpFilingReceipt,
} from '@/app-layer/usecases/erp/filing/attempt-outcomes';
import { decideErpFilingScope, proposeErpFilingScope } from '@/app-layer/usecases/erp/filing/scope';
import { setErpFilingApproverSetting } from '@/app-layer/usecases/erp/filing/approver';
import { createErpFiling } from '@/app-layer/usecases/erp/filings';

jest.mock('@/app-layer/usecases/erp/filing/services', () => ({ packetServiceOf: jest.requireActual('../helpers/erp-filing-stand-in').packetServiceOf }));
jest.mock('@/lib/erp/filing/brake', () => jest.requireActual('../helpers/erp-filing-stand-in').brake(jest.requireActual('@/lib/erp/filing/brake')));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(400_000);
const w = ledgerWorld(prisma, 'erpfilrace');
const t = taxWorld(prisma, w);
const f = filingWorld(prisma, w, t);
const desk = filingDesk(prisma, w, t, f, 'RC');
const SHA = 'd'.repeat(64);

beforeAll(async () => { await w.setUp(); });
afterEach(() => { Object.assign(stand, { dispatch: true, source: 'b'.repeat(64), steps: 1 }); });
afterAll(async () => {
    await w.tearDown([...f.tables()]);
    await prisma.$disconnect();
});

type Ctx = Awaited<ReturnType<typeof t.as>>;
/** `ok`, `replayed`, or the reason; anything a caller could not have been told is `unmapped`. */
async function settle(...acts: Array<Promise<unknown>>) {
    const done = await Promise.allSettled(acts);
    return done.map((r) => {
        if (r.status === 'fulfilled') return (r.value as { replayed?: boolean } | null)?.replayed ? 'replayed' : 'ok';
        const e = r.reason as { status?: number; details?: { reason?: string } };
        return e.details?.reason ?? `unmapped ${e.status ?? String(r.reason)}`;
    });
}
/** Two people at once: exactly one act lands, and the other person gets one of `told`. */
async function race(told: string[], ...acts: Array<Promise<unknown>>) {
    const seen = await settle(...acts);
    expect(seen.filter((s) => s === 'ok')).toHaveLength(1);
    expect(seen.filter((x) => x !== 'ok' && !told.includes(x))).toEqual([]);
    return seen;
}
const auditOf = (entityId: string, action: string) => prisma.auditLog.count({ where: { tenantId: w.T1, entityId, action } });
const STEP = ['ERP_FILING_PACKET_STATE', 'ERP_STALE_VERSION', 'replayed'];
const ATTEMPT_STEP = ['ERP_FILING_ATTEMPT_STATE', 'ERP_STALE_VERSION'];
const both = async (): Promise<[Ctx, Ctx]> => [await t.as('owner'), await t.as('controller')];

describe('two people at one packet', () => {
    test('prepare: one packet for the period, whoever pressed first', async () => {
        const b = await desk.open();
        const prepare = async (who: 'clerk' | 'owner') => prepareErpFilingPacket(await t.as(who), { bookId: b.bookId, service: 'SAF_T', periodLabel: '2026-01', commandId: t.cmd() });
        await race(['ERP_FILING_PACKET_OPEN'], prepare('clerk'), prepare('owner'));
        expect(await prisma.erpFilingPacket.count({ where: { bookId: b.bookId } })).toBe(1);
    });

    test('a double click on prepare is one packet and one answer', async () => {
        const b = await desk.open();
        const [clerk, commandId] = [await t.as('clerk'), t.cmd()];
        const twice = await Promise.all([1, 2].map(() => prepareErpFilingPacket(clerk, { bookId: b.bookId, service: 'SAF_T', periodLabel: '2026-01', commandId })));
        expect([twice.map((x) => x.replayed).sort(), new Set(twice.map((x) => x.id)).size]).toEqual([[false, true], 1]);
    });

    test('continue: each piece is written once, in order', async () => {
        const b = await desk.open();
        stand.steps = 3;
        const [clerk, owner] = [await t.as('clerk'), await t.as('owner')];
        let p: { id: string; version: number; packetStatus: string } = await prepareErpFilingPacket(clerk, { bookId: b.bookId, service: 'SAF_T', periodLabel: '2026-01', commandId: t.cmd() });
        for (let i = 0; i < 6 && p.packetStatus === 'BUILDING'; i += 1) {
            await race(STEP, continueErpFilingPacket(clerk, p.id, { expectedVersion: p.version }), continueErpFilingPacket(owner, p.id, { expectedVersion: p.version }));
            p = await prisma.erpFilingPacket.findUniqueOrThrow({ where: { id: p.id } });
        }
        expect(p.packetStatus).toBe('DRAFT');
        expect((await prisma.erpFilingPacketPart.findMany({ where: { packetId: p.id }, orderBy: { partNo: 'asc' } })).map((x) => x.partNo)).toEqual([1, 2, 3]);
        expect(await auditOf(p.id, 'ERP_FILING_PACKET_PREPARED')).toBe(1);
    });

    test('submit, approve and return: one step each time, by one person', async () => {
        const b = await desk.open();
        const d = await f.draft(b.bookId, 'SAF_T', '2026-01');
        const [owner, controller] = await both();
        await race(STEP, submitErpFilingPacket(await t.as('clerk'), d.id, { expectedVersion: d.version }), submitErpFilingPacket(owner, d.id, { expectedVersion: d.version }));
        const s = await prisma.erpFilingPacket.findUniqueOrThrow({ where: { id: d.id } });
        expect([s.packetStatus, s.version, await auditOf(d.id, 'ERP_FILING_PACKET_SUBMITTED')]).toEqual(['PENDING_APPROVAL', d.version + 1, 1]);
        const approve = (ctx: Ctx, p: { id: string; version: number; contentHash: string | null }) => approveErpFilingPacket(ctx, p.id, { expectedVersion: p.version, contentHash: p.contentHash as string, acceptedWarnings: [] });
        // Whoever submitted may not approve, so a second person who may is the one who can win.
        const seen = await settle(approve(owner, s), approve(controller, s));
        expect(seen.filter((x) => x === 'ok')).toHaveLength(1);
        for (const x of seen.filter((y) => y !== 'ok')) expect([...STEP, 'ERP_FILING_SELF_APPROVAL']).toContain(x);
        const done = await prisma.erpFilingPacket.findUniqueOrThrow({ where: { id: d.id } });
        expect([done.packetStatus, done.approvedAlone, done.approvedByUserId === done.submittedByUserId, await auditOf(d.id, 'ERP_FILING_PACKET_APPROVED')]).toEqual(['APPROVED', false, false, 1]);

        const c = await desk.open();
        const e = await f.draft(c.bookId, 'SAF_T', '2026-01');
        const p = await submitErpFilingPacket(await t.as('clerk'), e.id, { expectedVersion: e.version });
        await race(STEP, approve(owner, p), returnErpFilingPacket(controller, p.id, { expectedVersion: p.version }));
        const after = await prisma.erpFilingPacket.findUniqueOrThrow({ where: { id: e.id } });
        expect([after.packetStatus, after.approvedByUserId !== null]).toEqual(after.packetStatus === 'APPROVED' ? ['APPROVED', true] : ['WITHDRAWN', false]);
    });

    test('withdraw against approve, and against a new attempt: never both', async () => {
        const b = await desk.open();
        const d = await f.draft(b.bookId, 'SAF_T', '2026-01');
        const p = await submitErpFilingPacket(await t.as('clerk'), d.id, { expectedVersion: d.version });
        const [owner, controller] = await both();
        await race(STEP, approveErpFilingPacket(controller, p.id, { expectedVersion: p.version, contentHash: p.contentHash as string, acceptedWarnings: [] }),
            withdrawErpFilingPacket(owner, p.id, { expectedVersion: p.version, code: 'PREPARED_IN_ERROR' }));
        const pairs: string[] = [];
        for (let i = 0; i < 4; i += 1) {
            const r = await desk.ready();
            const acts = [
                () => withdrawErpFilingPacket(owner, r.packetId, { expectedVersion: r.packet.version, code: 'PREPARED_IN_ERROR' }),
                () => prepareErpFilingAttempt(controller, { packetId: r.packetId, authorityId: r.authorityId, ownerUserId: w.user.controller, commandId: t.cmd() }),
            ];
            if (i % 2) acts.reverse();
            await race(['ERP_FILING_ATTEMPT_OPEN', 'ERP_FILING_PACKET_STATE', 'ERP_FILING_PACKET_NOT_APPROVED', 'ERP_STALE_VERSION'], ...acts.map((a) => a()));
            const [row, attempts] = [await prisma.erpFilingPacket.findUniqueOrThrow({ where: { id: r.packetId } }), await prisma.erpFilingAttempt.count({ where: { packetId: r.packetId } })];
            pairs.push(`${row.packetStatus}/${attempts}`);
        }
        for (const pair of pairs) expect(['WITHDRAWN/0', 'APPROVED/1']).toContain(pair);
    });
});

/** Hold the book while `inside` runs, with `start` pressed first and made to wait: it must decide on what it finds then. */
async function whileBookIsHeld(bookId: string, start: () => Promise<unknown>, inside: string, ...args: unknown[]) {
    let waiting: Promise<string[]> = Promise.resolve([]);
    await prisma.$transaction(async (db) => {
        await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-book:${bookId}`);
        waiting = settle(start());
        await new Promise((resolve) => setTimeout(resolve, 1500));
        await db.$executeRawUnsafe(inside, ...args);
    }, { timeout: 20_000 });
    return waiting;
}

test('an act that waited for the book decides on what it finds, not on what it read', async () => {
    const [owner, controller] = await both();
    const WITHDRAW = `UPDATE "ErpFilingPacket" SET "packetStatus" = 'WITHDRAWN', "closedCode" = 'OTHER', "closedByUserId" = '${w.user.owner}', "closedAt" = now(), "version" = "version" + 1 WHERE "id" = $1`;
    const r = await desk.ready();
    expect(['ERP_FILING_PACKET_STATE', 'ERP_FILING_PACKET_NOT_APPROVED']).toContain((await whileBookIsHeld(r.bookId,
        () => prepareErpFilingAttempt(owner, { packetId: r.packetId, authorityId: r.authorityId, ownerUserId: w.user.owner, commandId: t.cmd() }), WITHDRAW, r.packetId))[0]);
    expect(await prisma.erpFilingAttempt.count({ where: { packetId: r.packetId } })).toBe(0);

    const b = await desk.open();
    await setErpFilingApproverSetting(owner, { bookId: b.bookId, secondApprover: false, expectedRevision: 0 });
    const d = await f.draft(b.bookId, 'SAF_T', '2026-01');
    const s = await submitErpFilingPacket(owner, d.id, { expectedVersion: d.version });
    const TWO = `INSERT INTO "ErpFilingApproverSetting" ("id", "tenantId", "bookId", "revision", "secondApprover", "changedByUserId") VALUES ('set-' || $1, $2, $1, 2, true, $3)`;
    expect(await whileBookIsHeld(b.bookId, () => approveErpFilingPacket(owner, s.id, { expectedVersion: s.version, contentHash: s.contentHash as string, acceptedWarnings: [] }), TWO, b.bookId, w.T1, w.user.controller))
        .toEqual(['ERP_FILING_SELF_APPROVAL']);
    expect(await settle(approveErpFilingPacket(controller, s.id, { expectedVersion: s.version, contentHash: s.contentHash as string, acceptedWarnings: [] }))).toEqual(['ok']);
});

describe('two people at one filing', () => {
    async function attempt() {
        const r = await desk.ready();
        const [owner, controller] = await both();
        const a = await prepareErpFilingAttempt(owner, { packetId: r.packetId, authorityId: r.authorityId, ownerUserId: w.user.owner, commandId: t.cmd() });
        const at = (id: string) => prisma.erpFilingAttempt.findUniqueOrThrow({ where: { id } });
        /** The whole history, which has one event for every version and none twice. */
        const history = async () => {
            const [row, events] = [await at(a.id), await prisma.erpFilingAttemptEvent.findMany({ where: { attemptId: a.id }, orderBy: { attemptVersion: 'asc' } })];
            expect(events.map((e) => e.attemptVersion)).toEqual(Array.from({ length: row.version }, (_, i) => i + 1));
            return row;
        };
        return { ...r, owner, controller, a, history };
    }
    const receipt = (ctx: Ctx, a: { id: string; version: number }, incomingNumber: string) =>
        recordErpFilingReceipt(ctx, a.id, { expectedVersion: a.version, commandId: t.cmd(), incomingNumber, receivedAt: new Date().toISOString(), acquisition: 'PORTAL' });
    const handOff = (ctx: Ctx, a: { id: string; version: number }) => handOffErpFilingAttempt(ctx, a.id, { expectedVersion: a.version, commandId: t.cmd() });

    test('attempt: one open attempt for one filing', async () => {
        const r = await desk.ready();
        const [owner, controller] = await both();
        const prepare = (ctx: Ctx) => prepareErpFilingAttempt(ctx, { packetId: r.packetId, authorityId: r.authorityId, ownerUserId: ctx.userId as string, commandId: t.cmd() });
        await race(['ERP_FILING_ATTEMPT_OPEN'], prepare(owner), prepare(controller));
        expect([await prisma.erpFilingAttempt.count({ where: { packetId: r.packetId } }), await prisma.erpFilingObligation.count({ where: { bookId: r.bookId } })]).toEqual([1, 1]);
    });

    test('adding the filing by hand against its first attempt: one filing', async () => {
        const r = await desk.ready();
        const [owner, controller] = await both();
        const seen = await settle(
            createErpFiling(owner, { bookId: r.bookId, service: 'SAF_T', periodLabel: '2026-01', deadline: '2026-02-14' }),
            prepareErpFilingAttempt(controller, { packetId: r.packetId, authorityId: r.authorityId, ownerUserId: w.user.controller, commandId: t.cmd() }),
        );
        expect(seen.filter((s) => s.startsWith('unmapped'))).toEqual([]);
        expect(seen[1]).toBe('ok');
        expect(await prisma.erpFilingObligation.count({ where: { bookId: r.bookId } })).toBe(1);
    });

    test('hand-off: it leaves once, and a cancellation at the same moment never coexists with it', async () => {
        const x = await attempt();
        await race(ATTEMPT_STEP, handOff(x.owner, x.a), handOff(x.controller, x.a));
        expect([(await x.history()).attemptStatus, (await desk.filingOf(x.bookId)).status, await auditOf(x.a.id, 'ERP_FILING_ATTEMPT_HANDED_OFF')]).toEqual(['DISPATCHING', 'HANDED_OFF', 1]);
        for (let i = 0; i < 4; i += 1) {
            const y = await attempt();
            const acts = [() => handOff(y.owner, y.a), () => recordErpFilingNotSent(y.controller, y.a.id, { expectedVersion: y.a.version, code: 'CANCELLED_BEFORE_HANDOFF', commandId: t.cmd() })];
            if (i % 2) acts.reverse();
            await race(ATTEMPT_STEP, ...acts.map((act) => act()));
            const [row, filing] = [await y.history(), await desk.filingOf(y.bookId)];
            expect(['DISPATCHING/HANDED_OFF', 'NOT_SENT/OPEN']).toContain(`${row.attemptStatus}/${filing.status}`);
        }
    });

    test('while the brake is on nobody hands off, and the attempt waits as it was', async () => {
        const x = await attempt();
        stand.dispatch = false;
        expect(await settle(handOff(x.owner, x.a), handOff(x.controller, x.a))).toEqual(['ERP_FILING_DISPATCH_PAUSED', 'ERP_FILING_DISPATCH_PAUSED']);
        expect([(await x.history()).attemptStatus, (await desk.filingOf(x.bookId)).status]).toEqual(['READY', 'OPEN']);
    });

    test('owner: one of two people named at once answers for it', async () => {
        const x = await attempt();
        const name = (ctx: Ctx, ownerUserId: string) => changeErpFilingAttemptOwner(ctx, x.a.id, { expectedVersion: x.a.version, ownerUserId, commandId: t.cmd() });
        await race([...ATTEMPT_STEP, 'replayed', 'ERP_FILING_OWNER_NOT_ELIGIBLE'], name(x.owner, w.user.controller), name(x.controller, w.user.controller));
        expect((await x.history()).ownerUserId).toBe(w.user.controller);
    });

    test('receipt: one number, one accept, and one number never on two filings', async () => {
        const x = await attempt();
        const sent = await handOff(x.owner, x.a);
        await race([...ATTEMPT_STEP, 'replayed'], receipt(x.owner, sent, 'NAP-R-1'), receipt(x.controller, sent, 'NAP-R-2'));
        const got = await x.history();
        expect(got.attemptStatus).toBe('RECEIVED');

        const [y, z] = [await attempt(), await attempt()];
        const [ys, zs] = [await handOff(y.owner, y.a), await handOff(z.owner, z.a)];
        await race(['ERP_TAX_INCOMING_NUMBER_USED'], receipt(y.owner, ys, 'NAP-SAME'), receipt(z.controller, zs, 'NAP-SAME'));
        expect(await prisma.erpFilingAttempt.count({ where: { tenantId: w.T1, incomingNumber: 'NAP-SAME' } })).toBe(1);

        const u = await attempt();
        const us = await handOff(u.owner, u.a);
        const seen = await settle(receipt(u.owner, us, 'NAP-U-1'), recordErpFilingUncertain(u.controller, u.a.id, { expectedVersion: us.version, code: 'PORTAL_NO_ANSWER', commandId: t.cmd() }));
        expect(seen.filter((s) => s === 'ok')).toHaveLength(1);
        await u.history();
    });

    test('decision: the authority accepted it or refused it, and a withdrawn receipt decides nothing', async () => {
        const decide = (ctx: Ctx, a: { id: string; version: number }, outcome: 'ACCEPTED' | 'REJECTED') => recordErpFilingDecision(ctx, a.id, {
            expectedVersion: a.version, commandId: t.cmd(), outcome, decidedAt: new Date().toISOString(), acquisition: 'PORTAL', noticeSha256: SHA, ...(outcome === 'REJECTED' ? { rejectionCodes: ['E101'] } : {}),
        });
        const pairs: string[] = [];
        for (let i = 0; i < 4; i += 1) {
            const x = await attempt();
            const got = await receipt(x.owner, await handOff(x.owner, x.a), `NAP-D-${i}`);
            const acts = [() => decide(x.owner, got, 'ACCEPTED'), () => decide(x.controller, got, 'REJECTED')];
            if (i % 2) acts.reverse();
            await race(ATTEMPT_STEP, ...acts.map((a) => a()));
            const [row, filing, packet] = [await x.history(), await desk.filingOf(x.bookId), await prisma.erpFilingPacket.findUniqueOrThrow({ where: { id: x.packetId } })];
            pairs.push(`${row.attemptStatus}/${packet.settledOutcome}/${filing.status}`);
        }
        for (const pair of pairs) expect(['ACCEPTED/ACCEPTED/FILED', 'REJECTED/REJECTED/HANDED_OFF']).toContain(pair);

        const y = await attempt();
        const got = await receipt(y.owner, await handOff(y.owner, y.a), 'NAP-W-1');
        await race(ATTEMPT_STEP, decide(y.owner, got, 'ACCEPTED'),
            withdrawErpFilingReceipt(y.controller, y.a.id, { expectedVersion: got.version, code: 'ANOTHER_FILING', acquisition: 'PORTAL', evidenceSha256: SHA, commandId: t.cmd() }));
        const row = await y.history();
        const filed = (await desk.filingOf(y.bookId)).status === 'FILED';
        expect(filed).toBe(row.attemptStatus === 'ACCEPTED');
        expect(row.incomingNumber === null).toBe(!filed);
    });

    test('a double click on any step is one step', async () => {
        const x = await attempt();
        const commandId = t.cmd();
        const twice = await Promise.all([1, 2].map(() => handOffErpFilingAttempt(x.owner, x.a.id, { expectedVersion: x.a.version, commandId })));
        expect(twice.map((r) => r.replayed).sort()).toEqual([false, true]);
        expect((await x.history()).version).toBe(x.a.version + 1);
    });
});

describe('two people at one decision about the book', () => {
    const facts = { service: 'SAF_T' as const, foundedYear: 2001, vatRegistered: true, exemptKind: null, leftScopeOn: null, years: [{ year: 2023, size: 'LARGE' as const, netSalesMinor: 20_000_000_000, napReceiptsMinor: null }] };
    const propose = (ctx: Ctx, bookId: string) => proposeErpFilingScope(ctx, {
        bookId, facts, scopeDecision: 'IN_SCOPE', effectiveFrom: '2026-01-01', basisCode: 'SAFT_COHORT_1', proofRef: 'DMS-114', proofSha256: SHA, commandId: t.cmd(),
    });

    test('scope: one proposal waits, and it is decided once', async () => {
        const { bookId } = await desk.newBook();
        const [owner, controller] = await both();
        await race(['ERP_FILING_SCOPE_PROPOSED'], propose(owner, bookId), propose(controller, bookId));
        const p = await prisma.erpFilingScope.findFirstOrThrow({ where: { bookId } });
        // Stated by neither of the two who decide, so both may.
        await prisma.erpFilingScope.deleteMany({ where: { id: p.id } });
        const { id: positionId } = await prisma.erpFilingScope.create({ data: { ...p, scopeFactsJson: p.scopeFactsJson as object, statedByUserId: w.user.clerk } });
        const seen = await settle(decideErpFilingScope(owner, positionId, { expectedVersion: 1, outcome: 'APPROVED' }), decideErpFilingScope(controller, positionId, { expectedVersion: 1, outcome: 'DECLINED' }));
        expect(seen.sort()).toEqual(['ERP_FILING_SCOPE_DECIDED', 'ok']);
        const done = await prisma.erpFilingScope.findUniqueOrThrow({ where: { id: p.id } });
        expect([done.version, await auditOf(p.id, 'ERP_FILING_SCOPE_APPROVED') + await auditOf(p.id, 'ERP_FILING_SCOPE_DECLINED')]).toEqual([2, 1]);
    });

    test('approver setting: one revision, and an approval alone never lands after it is taken back', async () => {
        const { bookId } = await desk.newBook();
        const [owner, controller] = await both();
        const set = (ctx: Ctx, book: string, secondApprover: boolean, expectedRevision: number) => setErpFilingApproverSetting(ctx, { bookId: book, secondApprover, expectedRevision });
        await race(['ERP_STALE_VERSION', 'replayed'], set(owner, bookId, false, 0), set(controller, bookId, false, 0));
        expect(await prisma.erpFilingApproverSetting.count({ where: { bookId } })).toBe(1);
        for (let i = 0; i < 4; i += 1) {
            const b = await desk.open();
            await set(owner, b.bookId, false, 0);
            const d = await f.draft(b.bookId, 'SAF_T', '2026-01');
            const s = await submitErpFilingPacket(owner, d.id, { expectedVersion: d.version });
            const acts = [() => approveErpFilingPacket(owner, s.id, { expectedVersion: s.version, contentHash: s.contentHash as string, acceptedWarnings: [] }), () => set(controller, b.bookId, true, 1)];
            if (i % 2) acts.reverse();
            await settle(...acts.map((a) => a()));
            const row = await prisma.erpFilingPacket.findUniqueOrThrow({ where: { id: d.id } });
            const taken = await prisma.erpFilingApproverSetting.findFirstOrThrow({ where: { bookId: b.bookId, revision: 2 } });
            expect(['APPROVED/true', 'PENDING_APPROVAL/false']).toContain(`${row.packetStatus}/${row.approvedAlone}`);
            if (row.approvedAt) expect(row.approvedAt.getTime()).toBeLessThanOrEqual(taken.createdAt.getTime() + 1000);
        }
    });
});
