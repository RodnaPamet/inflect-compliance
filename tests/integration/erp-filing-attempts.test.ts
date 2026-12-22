/**
 * Attempts to file an approved packet (Inflect Business P19), against the real
 * database: what is refused before anything leaves, what an uncertain answer
 * means, and what settles a filing. No channel here is real, and the packet's
 * own content is a stand-in tested with the two services.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { taxWorld } from '../helpers/erp-tax-fixture';
import { filingWorld } from '../helpers/erp-filing-fixture';
import { activateNapAuthority, createErpFiling, handOffErpFiling, recordErpFilingOutcome, requestNapAuthority, revokeNapAuthority } from '@/app-layer/usecases/erp/filings';
import { changeErpFilingAttemptOwner, handOffErpFilingAttempt, prepareErpFilingAttempt } from '@/app-layer/usecases/erp/filing/attempts';
import {
    recordErpFilingDecision, recordErpFilingNotSent, recordErpFilingReceipt, recordErpFilingSigningRefusal, recordErpFilingUncertain,
} from '@/app-layer/usecases/erp/filing/attempt-outcomes';
import { getErpFilingAttempt, listErpFilingAttempts, listUnresolvedErpFilingAttempts } from '@/app-layer/usecases/erp/filing/attempt-reads';
import type { FilingPacketService } from '@/app-layer/usecases/erp/filing/packet-service';
import type { FilingTransport } from '@/app-layer/usecases/erp/filing/transport';
import type { ErpPacketService } from '@/lib/erp/filing/contract';

const stand = {
    dispatch: true, source: 'b'.repeat(64), refusal: null as { reason: string; message: string } | null, send: null as FilingTransport['send'] | null,
    corrections: [] as number[],
};
const mockServiceOf = (service: ErpPacketService): FilingPacketService => ({
    service,
    rulesOf: () => ({ version: 'stand-in/1', hash: 'c'.repeat(64) }),
    readSourceHash: async () => stand.source,
    buildStep: async (_db, _ctx, _book, { periodLabel }) => ({
        done: true, parts: [{ partKind: service === 'SAF_T' ? 'SAFT_XML' : 'CIT_SCHEDULE', partNo: 1, bytes: Buffer.from(periodLabel), recordCount: 1 }], content: { periodLabel }, findings: [], contributorUserIds: [],
    }),
    correctionBasis: (_period, _today, corrections) => {
        stand.corrections.push(corrections);
        return 'STATUTORY_CORRECTION';
    },
    handoffRefusal: () => stand.refusal,
    fileOf: (book, periodLabel) => ({ fileName: `${book.taxpayerId}_${periodLabel}.xml`, contentType: 'application/xml' }),
});
jest.mock('@/app-layer/usecases/erp/filing/services', () => ({ packetServiceOf: (s: ErpPacketService) => mockServiceOf(s) }));
jest.mock('@/app-layer/usecases/erp/filing/transport', () => ({ approvedTransportFor: (service: ErpPacketService) => (stand.send ? { service, send: stand.send } : null) }));
jest.mock('@/lib/erp/filing/brake', () => Object.defineProperty({ ...jest.requireActual('@/lib/erp/filing/brake') }, 'ERP_FILING_DISPATCH_ACTIVE', { enumerable: true, get: () => stand.dispatch }));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erpfilatt');
const t = taxWorld(prisma, w);
const f = filingWorld(prisma, w, t);

const SHA = 'd'.repeat(64);
const DAY = 86_400_000;
const day = (offset: number) => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);
const later = (ms: number) => new Date(Date.now() + ms);
let numbers = 1000;
const incoming = () => `1600-${++numbers}`;

async function authorityFor(taxpayerId: string, services: ErpPacketService[]) {
    const { authority, activationCode } = await requestNapAuthority(await t.as('owner'), {
        taxpayerId, representativeRef: 'REP-1', services, secretRef: 'vault://synthetic/nap', delegationEvidenceRef: 'DEL-1', validFrom: day(-1), validTo: day(30),
    } as Parameters<typeof requestNapAuthority>[1]);
    return activateNapAuthority(await t.as('controller'), authority.id, { activationCode, expectedVersion: 1 });
}

let books = 0;
/** A book with an approved packet, a live authority and the person who files. */
async function ready(service: ErpPacketService = 'SAF_T', periodLabel = service === 'SAF_T' ? '2026-01' : '2025') {
    const book = await t.openTaxBook(`FA${++books}`, `2000009${String(books).padStart(2, '0')}`, ['2026-01'], { reviewed: false });
    await f.approveScope(book.bookId, service);
    await f.approveRules(book.bookId, service, periodLabel);
    const packet = await f.approved(book.bookId, service, periodLabel);
    const authority = await authorityFor(book.taxpayerId, [service]);
    const owner = await t.as('owner');
    const input = { packetId: packet.id, authorityId: authority.id, ownerUserId: owner.userId as string };
    return {
        ...book, service, periodLabel, packet, authority, owner, input,
        prepare: (packetId = packet.id) => prepareErpFilingAttempt(owner, { ...input, packetId, commandId: t.cmd() }),
        filing: () => prisma.erpFilingObligation.findFirstOrThrow({ where: { tenantId: w.T1, bookId: book.bookId, service, periodLabel } }),
    };
}
type Ready = Awaited<ReturnType<typeof ready>>;
type Attempt = { id: string; version: number };
const handOff = async (r: Ready, a: Attempt, now?: Date) => handOffErpFilingAttempt(r.owner, a.id, { expectedVersion: a.version, commandId: t.cmd() }, now);
const sent = async (r: Ready, packetId?: string) => handOff(r, await r.prepare(packetId));
const receipt = (r: Ready, a: Attempt, incomingNumber = incoming()) =>
    recordErpFilingReceipt(r.owner, a.id, { expectedVersion: a.version, incomingNumber, receivedAt: new Date().toISOString(), acquisition: 'PORTAL', commandId: t.cmd() });
const decide = (r: Ready, a: Attempt, over: Partial<Parameters<typeof recordErpFilingDecision>[2]> = {}) =>
    recordErpFilingDecision(r.owner, a.id, {
        expectedVersion: a.version, outcome: 'ACCEPTED', decidedAt: new Date().toISOString(), acquisition: 'PORTAL', noticeSha256: SHA, commandId: t.cmd(), ...over,
    });
const kinds = async (attemptId: string) =>
    (await prisma.erpFilingAttemptEvent.findMany({ where: { attemptId }, orderBy: { attemptVersion: 'asc' }, select: { eventKind: true } })).map((e) => e.eventKind);

beforeAll(w.setUp);
afterAll(async () => {
    await w.tearDown(f.tables());
    await prisma.$disconnect();
});
beforeEach(() => Object.assign(stand, { dispatch: true, source: 'b'.repeat(64), refusal: null, send: null }));

describe('before anything leaves', () => {
    it('starts one attempt, however many people ask at once, and answers a repeated command with it', async () => {
        const r = await ready();
        const controller = await t.as('controller');
        const [mine, theirs] = await Promise.allSettled([r.prepare(), prepareErpFilingAttempt(controller, { ...r.input, commandId: t.cmd() })]);
        expect([mine.status, theirs.status].sort()).toEqual(['fulfilled', 'rejected']);
        const lost = (mine.status === 'rejected' ? mine : theirs) as PromiseRejectedResult;
        expect(lost.reason.details.reason).toBe('ERP_FILING_ATTEMPT_OPEN');
        expect(await prisma.erpFilingAttempt.count({ where: { packetId: r.packet.id } })).toBe(1);
        expect(await r.filing()).toMatchObject({ status: 'OPEN', deadline: new Date('2026-03-02') });

        const s = await ready();
        const command = { ...s.input, commandId: t.cmd() };
        const first = await prepareErpFilingAttempt(s.owner, command);
        expect(first).toMatchObject({ attemptNo: 1, status: 'READY', nextStep: 'HAND_OFF', adapterCode: 'NAP_SAFT_PORTAL/1', attemptChannel: 'PORTAL_HANDOFF', replayed: false });
        expect(await prepareErpFilingAttempt(s.owner, command)).toMatchObject({ id: first.id, replayed: true });
        expect(await reasonOf(prepareErpFilingAttempt(s.owner, { ...command, ownerUserId: controller.userId as string }))).toBe('ERP_COMMAND_REUSED');
        expect(await reasonOf(prepareErpFilingAttempt(controller, command))).toBe('ERP_COMMAND_REUSED');
    });

    it('refuses a person who may not file, an owner who may not, and an authority for something else', async () => {
        const r = await ready();
        const clerk = await t.as('clerk');
        expect(await reasonOf(prepareErpFilingAttempt(clerk, { ...r.input, commandId: t.cmd() }))).toBe('ERP_FILINGS_MANAGE_REQUIRED');
        expect(await reasonOf(prepareErpFilingAttempt({ ...r.owner, apiKeyId: 'key' }, { ...r.input, commandId: t.cmd() }))).toBeTruthy();
        expect(await reasonOf(prepareErpFilingAttempt(r.owner, { ...r.input, ownerUserId: clerk.userId as string, commandId: t.cmd() }))).toBe('ERP_FILING_OWNER_NOT_ELIGIBLE');
        const other = await authorityFor(r.taxpayerId, ['CIT_ANNUAL_RETURN']);
        expect(await reasonOf(prepareErpFilingAttempt(r.owner, { ...r.input, authorityId: other.id, commandId: t.cmd() }))).toBe('ERP_NAP_AUTHORITY_SERVICE');
        const stranger = await authorityFor('200000999', ['SAF_T']);
        expect(await reasonOf(prepareErpFilingAttempt(r.owner, { ...r.input, authorityId: stranger.id, commandId: t.cmd() }))).toBe('ERP_NAP_AUTHORITY_TAXPAYER');
        await expect(prepareErpFilingAttempt(await t.as('owner2'), { ...r.input, commandId: t.cmd() })).rejects.toMatchObject({ status: 404 });
        expect(await prisma.erpFilingAttempt.count({ where: { packetId: r.packet.id } })).toBe(0);
    });

    it('hands nothing off while the switch is off, and leaves the attempt as it was', async () => {
        const r = await ready();
        const a = await r.prepare();
        stand.dispatch = false;
        expect(await reasonOf(handOff(r, a))).toBe('ERP_FILING_DISPATCH_PAUSED');
        const read = await getErpFilingAttempt(r.owner, a.id);
        expect(read).toMatchObject({ handoffStopped: 'ERP_FILING_DISPATCH_PAUSED', can: { handOff: false, recordNotSent: true }, attempt: { status: 'READY', version: 1 } });
        expect(await r.filing()).toMatchObject({ status: 'OPEN' });
        // The recovery stays open: an attempt that never left is closed.
        const command = { expectedVersion: 1, code: 'CANCELLED_BEFORE_HANDOFF' as const, commandId: t.cmd() };
        expect(await recordErpFilingNotSent(r.owner, a.id, command)).toMatchObject({ status: 'NOT_SENT', nextStep: 'PREPARE_ATTEMPT' });
        expect(await r.filing()).toMatchObject({ status: 'OPEN' });
    });

    it('hands nothing off that the service holds back, or whose records, scope or authority changed', async () => {
        const r = await ready();
        const a = await r.prepare();
        stand.refusal = { reason: 'ERP_SAFT_VALIDATOR_UNVERIFIED', message: 'Not verified.' };
        expect(await reasonOf(handOff(r, a))).toBe('ERP_SAFT_VALIDATOR_UNVERIFIED');
        expect((await getErpFilingAttempt(r.owner, a.id)).handoffStopped).toBe('ERP_SAFT_VALIDATOR_UNVERIFIED');
        stand.refusal = null;
        stand.source = 'e'.repeat(64);
        expect(await reasonOf(handOff(r, a))).toBe('ERP_FILING_SOURCE_CHANGED');
        stand.source = 'b'.repeat(64);
        await revokeNapAuthority(r.owner, r.authority.id, { revocationCode: 'MANDATE_ENDED', expectedVersion: r.authority.version });
        expect(await reasonOf(handOff(r, a))).toBe('ERP_NAP_AUTHORITY_REVOKED');
        await f.approveScope(r.bookId, 'SAF_T', 'OUT_OF_SCOPE');
        expect(await reasonOf(handOff(r, a))).toBe('ERP_FILING_OUT_OF_SCOPE');
        expect(await kinds(a.id)).toEqual(['PREPARED']);
    });

    it('never files one service through the adapter of the other', async () => {
        const r = await ready();
        const { id: _id, ...row } = await prisma.erpFilingAttempt.findFirstOrThrow({ where: { id: (await r.prepare()).id } });
        // The database holds the pairing too, so no other writer can make one.
        await expect(prisma.erpFilingAttempt.create({ data: { ...row, commandId: t.cmd(), attemptNo: 2, replacesAttemptId: _id, filingService: 'CIT_ANNUAL_RETURN' } })).rejects.toThrow();
    });
});

describe('handing off', () => {
    it('takes a double click and two people as one handoff, and refuses a stale page', async () => {
        const r = await ready();
        const a = await r.prepare();
        const click = { expectedVersion: 1, commandId: t.cmd(), signedSha256: SHA };
        const both = await Promise.all([handOffErpFilingAttempt(r.owner, a.id, click), handOffErpFilingAttempt(r.owner, a.id, click)]);
        expect(both.map((b) => b.replayed).sort()).toEqual([false, true]);
        expect(both[0]).toMatchObject({ status: 'DISPATCHING', nextStep: 'RECORD_RECEIPT', version: 2 });
        const controller = await t.as('controller');
        expect(await reasonOf(handOffErpFilingAttempt(controller, a.id, { expectedVersion: 1, commandId: t.cmd() }))).toBe('ERP_FILING_ATTEMPT_STATE');
        expect(await kinds(a.id)).toEqual(['PREPARED', 'HANDED_OFF']);
        expect(await r.filing()).toMatchObject({ status: 'HANDED_OFF', authorityId: r.authority.id });

        const s = await ready();
        const b = await s.prepare();
        const race = await Promise.allSettled([handOff(s, b), handOffErpFilingAttempt(controller, b.id, { expectedVersion: 1, commandId: t.cmd() })]);
        expect(race.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
        const moved = await changeErpFilingAttemptOwner(s.owner, b.id, { expectedVersion: 2, ownerUserId: controller.userId as string, commandId: t.cmd() });
        expect(moved).toMatchObject({ version: 3, ownerUserId: controller.userId, status: 'DISPATCHING' });
        expect(await reasonOf(receipt(s, { id: b.id, version: 2 }))).toBe('ERP_STALE_VERSION');
        expect(await reasonOf(changeErpFilingAttemptOwner(s.owner, b.id, { expectedVersion: 3, ownerUserId: (await t.as('reader')).userId as string, commandId: t.cmd() }))).toBe('ERP_FILING_OWNER_NOT_ELIGIBLE');
    });

    it('reads as unknown after a day of silence, is never sent again, and closes only on what the portal shows', async () => {
        const r = await ready();
        const a = await sent(r);
        const tomorrow = later(DAY + 60_000);
        const { rows } = await listUnresolvedErpFilingAttempts(r.owner, { bookId: r.bookId }, tomorrow);
        expect(rows).toMatchObject([{ id: a.id, status: 'UNKNOWN', nextStep: 'FIND_OUT', ageDays: 1, ownerUserId: r.owner.userId, open: true }]);
        expect(await reasonOf(handOff(r, a, tomorrow))).toBe('ERP_FILING_ATTEMPT_STATE');
        expect(await reasonOf(r.prepare())).toBe('ERP_FILING_ATTEMPT_OPEN');
        expect(await reasonOf(recordErpFilingSigningRefusal(r.owner, a.id, { expectedVersion: 2, code: 'SIGNER_DECLINED', commandId: t.cmd() }, tomorrow))).toBe('ERP_FILING_ATTEMPT_UNCERTAIN');
        const close = (code: 'NOT_SUBMITTED' | 'NOT_IN_PORTAL', evidenceSha256?: string) =>
            recordErpFilingNotSent(r.owner, a.id, { expectedVersion: 2, code, evidenceSha256, commandId: t.cmd() }, tomorrow);
        expect(await reasonOf(close('NOT_SUBMITTED', SHA))).toBe('ERP_FILING_NOT_SENT_CODE');
        expect(await reasonOf(close('NOT_IN_PORTAL'))).toBe('ERP_FILING_EVIDENCE_REQUIRED');
        expect(await close('NOT_IN_PORTAL', SHA)).toMatchObject({ status: 'NOT_SENT' });
        // The filing keeps its first handoff, and the next attempt carries on from there.
        expect(await r.filing()).toMatchObject({ status: 'HANDED_OFF' });
        const again = await r.prepare();
        expect(again).toMatchObject({ attemptNo: 2, replacesAttemptId: a.id });
        const done = await decide(r, await receipt(r, await handOff(r, again)));
        expect(done).toMatchObject({ status: 'ACCEPTED' });
        expect(await r.filing()).toMatchObject({ status: 'FILED' });
    });

    it('closes a refused signature as nothing sent, and lets the filing be tried again', async () => {
        const r = await ready();
        const a = await sent(r);
        const command = { expectedVersion: 2, code: 'CERTIFICATE_EXPIRED' as const, commandId: t.cmd() };
        expect(await recordErpFilingSigningRefusal(r.owner, a.id, command)).toMatchObject({ status: 'NOT_SENT', replayed: false });
        expect(await recordErpFilingSigningRefusal(r.owner, a.id, command)).toMatchObject({ status: 'NOT_SENT', replayed: true });
        expect(await r.prepare()).toMatchObject({ attemptNo: 2 });
    });

    it('keeps an attempt a person is unsure of open until a receipt turns up', async () => {
        const r = await ready();
        const a = await sent(r);
        const unsure = await recordErpFilingUncertain(r.owner, a.id, { expectedVersion: 2, code: 'PORTAL_NO_ANSWER', commandId: t.cmd() });
        expect(unsure).toMatchObject({ status: 'UNKNOWN', notSentCodes: ['NOT_IN_PORTAL'] });
        expect(await reasonOf(handOff(r, unsure))).toBe('ERP_FILING_ATTEMPT_STATE');
        expect(await receipt(r, unsure)).toMatchObject({ status: 'RECEIVED' });
    });
});

describe('a direct channel, were one approved', () => {
    it.each([
        ['the connection breaks', async () => { throw new Error('socket hang up'); }, 'UNKNOWN', ['PREPARED', 'HANDED_OFF', 'UNCERTAIN'], ['NO_ANSWER']],
        ['it answers with a number', async () => ({ sent: true as const, incomingNumber: '1600-X' }), 'UNKNOWN', ['PREPARED', 'HANDED_OFF', 'UNCERTAIN'], ['ANSWERED_UNCONFIRMED']],
        ['nothing left', async () => ({ sent: false as const }), 'NOT_SENT', ['PREPARED', 'HANDED_OFF', 'NOT_SENT'], ['NOT_SUBMITTED']],
    ])('is asked once, after the handoff is on record: %s', async (_what, answer, status, history, codes) => {
        const r = await ready();
        const seen: unknown[] = [];
        stand.send = async (filing) => {
            // A connection of its own sees the handoff: it was committed before anything left.
            seen.push(await prisma.erpFilingAttempt.findFirst({ where: { id: filing.attemptId }, select: { attemptStatus: true, version: true } }));
            return answer();
        };
        const a = await r.prepare();
        expect(a.attemptChannel).toBe('APPROVED_API');
        const click = { expectedVersion: 1, commandId: t.cmd() };
        expect(await handOffErpFilingAttempt(r.owner, a.id, click)).toMatchObject({ status, incomingNumber: null });
        expect(await handOffErpFilingAttempt(r.owner, a.id, click)).toMatchObject({ status, replayed: true });
        expect(seen).toEqual([{ attemptStatus: 'DISPATCHING', version: 2 }]);
        expect(await kinds(a.id)).toEqual(history);
        expect((await getErpFilingAttempt(r.owner, a.id)).events.at(-1)?.outcomeCodes).toEqual(codes);
        expect((await r.filing()).status).toBe('HANDED_OFF');
    });

    it('lets nobody say nothing was sent while its answer is awaited, and a receipt read meanwhile stands', async () => {
        const r = await ready();
        const reasons: unknown[] = [];
        const number = incoming();
        stand.send = async (filing) => {
            const at = { id: filing.attemptId, version: 2 };
            reasons.push(await reasonOf(recordErpFilingNotSent(r.owner, at.id, { expectedVersion: 2, code: 'NOT_SUBMITTED', evidenceSha256: SHA, commandId: t.cmd() })));
            await receipt(r, at, number);
            throw new Error('timeout');
        };
        expect(await sent(r)).toMatchObject({ status: 'RECEIVED', incomingNumber: number });
        expect(reasons).toEqual(['ERP_FILING_ATTEMPT_IN_FLIGHT']);
    });

    it('does not take over an attempt prepared for it once it is gone', async () => {
        const r = await ready();
        stand.send = async () => ({ sent: false });
        const a = await r.prepare();
        stand.send = null;
        expect(await reasonOf(handOff(r, a))).toBe('ERP_FILING_CHANNEL_NOT_VERIFIED');
    });
});

describe('what the authority answers', () => {
    it('leaves the filing open on a receipt, and closes it only on an acceptance', async () => {
        const r = await ready('CIT_ANNUAL_RETURN');
        const a = await sent(r);
        expect(await reasonOf(decide(r, a))).toBe('ERP_FILING_ATTEMPT_STATE');
        const number = incoming();
        const received = await receipt(r, a, number);
        expect(received).toMatchObject({ status: 'RECEIVED', nextStep: 'RECORD_DECISION', incomingNumber: number });
        expect(await r.filing()).toMatchObject({ status: 'HANDED_OFF', filingReference: null });
        const filing = await r.filing();
        const claim = { outcome: 'FILED' as const, filingReference: number, filedOn: day(0), expectedVersion: filing.version };
        expect(await reasonOf(recordErpFilingOutcome(r.owner, filing.id, claim))).toBe('ERP_FILING_NEEDS_PROCESSING_DECISION');
        expect(await reasonOf(decide(r, received, { noticeSha256: '' }))).toBe('ERP_FILING_EVIDENCE_REQUIRED');
        expect(await reasonOf(decide(r, received, { rejectionCodes: ['E1'] }))).toBe('ERP_FIELD_INVALID');
        const command = { expectedVersion: received.version, commandId: t.cmd(), decidedAt: new Date().toISOString() };
        expect(await decide(r, received, command)).toMatchObject({ status: 'ACCEPTED', nextStep: 'NONE', correctionDueDay: null, replayed: false });
        expect(await decide(r, received, command)).toMatchObject({ status: 'ACCEPTED', replayed: true });
        expect(await r.filing()).toMatchObject({ status: 'FILED', filingReference: number });
        expect(await prisma.erpFilingPacket.findFirst({ where: { id: r.packet.id } })).toMatchObject({ packetStatus: 'APPROVED', settledOutcome: 'ACCEPTED' });
        expect((await listUnresolvedErpFilingAttempts(r.owner, { bookId: r.bookId })).rows).toEqual([]);
        expect(await reasonOf(r.prepare())).toBeTruthy();
    });

    it('gives one incoming number to one submission, also when two are recorded at once', async () => {
        const [r, s] = [await ready(), await ready('CIT_ANNUAL_RETURN')];
        const [a, b] = [await sent(r), await sent(s)];
        const number = incoming();
        const race = await Promise.allSettled([receipt(r, a, number), receipt(s, b, number)]);
        expect(race.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
        expect((race.find((x) => x.status === 'rejected') as PromiseRejectedResult).reason.details.reason).toBe('ERP_TAX_INCOMING_NUMBER_USED');
        const at = (receivedAt: string) => recordErpFilingReceipt(r.owner, a.id, { expectedVersion: 2, incomingNumber: incoming(), receivedAt, acquisition: 'PORTAL', commandId: t.cmd() });
        if (race[0].status === 'rejected') expect(await reasonOf(at(later(-DAY).toISOString()))).toBe('ERP_FILING_EVENT_TIME');
    });

    it('asks for a corrected file after a rejection, with a day to file it by, and files that one', async () => {
        const r = await ready();
        const received = await receipt(r, await sent(r));
        expect(await reasonOf(decide(r, received, { outcome: 'REJECTED' }))).toBe('ERP_FIELD_INVALID');
        const refused = await decide(r, received, { outcome: 'REJECTED', rejectionCodes: ['SAFT-104', 'SAFT-104', 'SAFT-007'] });
        expect(refused).toMatchObject({ status: 'REJECTED', nextStep: 'CORRECT_REJECTION' });
        expect(refused.correctionDueDay && refused.correctionDueDay >= day(7)).toBe(true);
        expect((await getErpFilingAttempt(r.owner, received.id)).events.at(-1)).toMatchObject({ eventKind: 'REJECTED', outcomeCodes: ['SAFT-007', 'SAFT-104'], noticeSha256: SHA });
        expect((await listUnresolvedErpFilingAttempts(r.owner, { bookId: r.bookId })).rows).toMatchObject([{ id: received.id, nextStep: 'CORRECT_REJECTION', open: false }]);
        // The refused packet is never sent again: a new one is.
        expect(await reasonOf(r.prepare())).toBe('ERP_FILING_PACKET_STATE');
        const corrected = await f.approved(r.bookId, 'SAF_T', r.periodLabel);
        expect(corrected).toMatchObject({ amendsPacketId: r.packet.id, amendmentBasis: 'REJECTED_BY_AUTHORITY' });
        expect((await listUnresolvedErpFilingAttempts(r.owner, { bookId: r.bookId })).rows).toMatchObject([{ id: received.id, nextStep: 'PREPARE_ATTEMPT' }]);
        const second = await sent(r, corrected.id);
        expect(second).toMatchObject({ attemptNo: 2, replacesAttemptId: received.id });
        const number = incoming();
        await decide(r, await receipt(r, second, number));
        expect(await r.filing()).toMatchObject({ status: 'FILED', filingReference: number });

        // A correction of what was accepted leaves the filing closed under its first number.
        const third = await sent(r, (await f.approved(r.bookId, 'SAF_T', r.periodLabel, corrected.id)).id);
        expect(await decide(r, await receipt(r, third))).toMatchObject({ status: 'ACCEPTED', attemptNo: 3 });
        expect(await r.filing()).toMatchObject({ status: 'FILED', filingReference: number });
        // A file that replaced a rejected first one used up no statutory correction; the third one did.
        await f.draft(r.bookId, 'SAF_T', r.periodLabel, third.packetId);
        expect(stand.corrections).toEqual([0, 1]);
        const { rows } = await listErpFilingAttempts(await t.as('reader'), { bookId: r.bookId });
        expect(rows.map((x) => [x.attemptNo, x.status])).toEqual([[3, 'ACCEPTED'], [2, 'ACCEPTED'], [1, 'REJECTED']]);
    });

    it('takes a rejection before any number, and the day the notice names', async () => {
        const r = await ready('CIT_ANNUAL_RETURN');
        const a = await sent(r);
        const unsure = await recordErpFilingUncertain(r.owner, a.id, { expectedVersion: 2, code: 'PORTAL_NO_ANSWER', commandId: t.cmd() });
        expect(await reasonOf(decide(r, unsure, { outcome: 'REJECTED', rejectionCodes: ['E1'], correctionDueDay: day(-3) }))).toBe('ERP_FIELD_INVALID');
        expect(await decide(r, unsure, { outcome: 'REJECTED', rejectionCodes: ['E1'], correctionDueDay: day(20) })).toMatchObject({ status: 'REJECTED', correctionDueDay: day(20), incomingNumber: null });
    });
});

describe('the register', () => {
    it('hands off and closes a packet service only by its attempt, and waves it away only when that was approved', async () => {
        const r = await ready();
        const filing = await createErpFiling(r.owner, { bookId: r.bookId, service: 'SAF_T', periodLabel: '2026-02', deadline: '2026-03-31' });
        expect(await reasonOf(handOffErpFiling(r.owner, filing.id, { authorityId: r.authority.id, expectedVersion: 1 }))).toBe('ERP_FILING_NEEDS_ATTEMPT');
        const waive = () => recordErpFilingOutcome(r.owner, filing.id, { outcome: 'NOT_REQUIRED', expectedVersion: 1 });
        expect(await reasonOf(waive())).toBe('ERP_FILING_SCOPE_NOT_APPROVED');
        await f.approveScope(r.bookId, 'SAF_T', 'OUT_OF_SCOPE', '2026-02-01');
        expect(await waive()).toMatchObject({ status: 'NOT_REQUIRED' });
    });

    it('needs the day НАП named before a file it asked for is filed', async () => {
        const r = await ready('SAF_T', '2026-01-01..2026-01-20');
        expect(await reasonOf(r.prepare())).toBe('ERP_FILING_DEADLINE_NEEDED');
        await createErpFiling(r.owner, { bookId: r.bookId, service: 'SAF_T', periodLabel: r.periodLabel, deadline: day(5) });
        expect(await r.prepare()).toMatchObject({ status: 'READY', periodLabel: r.periodLabel });
    });
});

it('writes no name, address or secret into the history of an attempt', async () => {
    const rows = await prisma.auditLog.findMany({ where: { tenantId: w.T1, entity: 'ErpFilingAttempt' }, select: { action: true, detailsJson: true, details: true } });
    const steps = ['PREPARED', 'HANDED_OFF', 'NOT_SENT', 'OWNER_CHANGED', 'SIGNING_REFUSED', 'UNCERTAIN', 'RECEIPT', 'ACCEPTED', 'REJECTED'];
    expect(rows.map((x) => x.action)).toEqual(expect.arrayContaining(steps.map((step) => `ERP_FILING_ATTEMPT_${step}`)));
    expect(JSON.stringify(rows)).not.toMatch(/@|vault:\/\/|Подател/);
});
