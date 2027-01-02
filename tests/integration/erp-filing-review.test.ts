/**
 * The filings of a small company followed to the tax office's answer
 * (Inflect Business P19), against the real database and with the real
 * packets: what is refused by default, what an uncertain answer is worth, and
 * what a receipt is not. No channel here is real; where one is needed, it is a
 * stand-in inside this file.
 */
import { createHash } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { months, saftWorld } from '../helpers/erp-saft-world';
import { reasonOf } from '../helpers/erp-ledger-fixture';
import { saftProfile } from '../helpers/erp-saft-files';
import type { AssetBook } from '../helpers/erp-assets-fixture';
import { activateNapAuthority, createErpFiling, handOffErpFiling, recordErpFilingOutcome, requestNapAuthority } from '@/app-layer/usecases/erp/filings';
import { closeErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { changeErpFilingAttemptOwner, handOffErpFilingAttempt, prepareErpFilingAttempt } from '@/app-layer/usecases/erp/filing/attempts';
import {
    recordErpFilingDecision, recordErpFilingNotSent, recordErpFilingReceipt, recordErpFilingSigningRefusal,
} from '@/app-layer/usecases/erp/filing/attempt-outcomes';
import { getErpFilingAttempt, listUnresolvedErpFilingAttempts } from '@/app-layer/usecases/erp/filing/attempt-reads';
import { getErpFilingPacket } from '@/app-layer/usecases/erp/filing/packets';
import { getErpFilingCalendar } from '@/app-layer/usecases/erp/filing/register';
import type { FilingTransport } from '@/app-layer/usecases/erp/filing/transport';
import { saveErpSaftProfile } from '@/app-layer/usecases/erp/saft/profile';
import { recordErpTaxReceipt } from '@/app-layer/usecases/erp/tax-filings';
import { FILING_ADAPTERS, filingAdapterFor } from '@/lib/erp/filing/adapters';
import type { ErpPacketService } from '@/lib/erp/filing/contract';

/** The two switches start where the product ships them. */
const stand = { dispatch: false, validator: 'UNRESOLVED', send: null as FilingTransport['send'] | null };
jest.mock('@/lib/erp/filing/brake', () => Object.defineProperties({ ...jest.requireActual('@/lib/erp/filing/brake') }, {
    ERP_FILING_DISPATCH_ACTIVE: { enumerable: true, get: () => stand.dispatch },
    SAFT_VALIDATOR_STATUS: { enumerable: true, get: () => stand.validator },
}));
jest.mock('@/app-layer/usecases/erp/filing/transport', () => ({ approvedTransportFor: (service: ErpPacketService) => (stand.send ? { service, send: stand.send } : null) }));
jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { ...actual, scanBuffer: async () => ({ status: 'CLEAN', engine: 'test', durationMs: 1 }) };
});

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(600_000);
const s = saftWorld(prisma, 'erpfilrev');
const { t, f } = s;
const SHA = 'd'.repeat(64);
const sha256Hex = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const PORTAL_WAIT_MS = 30_000;
const DAY = 86_400_000;
const day = (offset: number) => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);
const allowed = () => Object.assign(stand, { dispatch: true, validator: 'VERIFIED' });
let numbers = 5000;
const incoming = () => `2200-${++numbers}`;

type Moved = { id: string; version: number };
type Packet = Awaited<ReturnType<typeof f.approved>>;

/** A month with nothing in it, closed the plain way after its VAT return. */
async function closeQuietMonth(book: AssetBook, periodCode: string) {
    await t.approved(book, 'VAT_RETURN', periodCode);
    const p = await prisma.erpFiscalPeriod.findFirstOrThrow({ where: { bookId: book.bookId, periodCode } });
    await closeErpFiscalPeriod(await t.as('controller'), p.id, { expectedVersion: p.version });
}

/** A company with money in January and quiet months after it. */
async function company(code: string, taxpayerId: string, count: number) {
    const book = await s.openBook(code, taxpayerId, months(2026, count));
    await s.post(book, '2026-01-02', [{ accountCode: '503', side: 'DEBIT', amount: '5000.00' }, { accountCode: '101', side: 'CREDIT', amount: '5000.00' }]);
    await s.describeCompany(book);
    await s.mapCodes(book);
    await s.closeMonth(book, '2026-01');
    for (const m of months(2026, count).slice(1)) await closeQuietMonth(book, m);
    return book;
}

async function authorityFor(taxpayerId: string, services: string[]) {
    const { authority, activationCode } = await requestNapAuthority(await t.as('owner'), {
        taxpayerId, representativeRef: 'REP-1', services, credentialKind: 'KEP', secretRef: 'vault://synthetic/nap', delegationEvidenceRef: 'DEL-1', validFrom: day(-1), validTo: day(30),
    } as Parameters<typeof requestNapAuthority>[1]);
    return activateNapAuthority(await t.as('controller'), authority.id, { activationCode, expectedVersion: 1 });
}

const prepare = async (packet: Moved, authorityId: string, person: 'owner' | 'controller' = 'owner') => {
    const ctx = await t.as(person);
    return prepareErpFilingAttempt(ctx, { packetId: packet.id, authorityId, ownerUserId: ctx.userId as string, commandId: t.cmd() });
};
const handOff = async (a: Moved, person: 'owner' | 'controller' = 'owner') => handOffErpFilingAttempt(await t.as(person), a.id, { expectedVersion: a.version, commandId: t.cmd() });
const receive = async (a: Moved, incomingNumber = incoming()) =>
    recordErpFilingReceipt(await t.as('owner'), a.id, { expectedVersion: a.version, incomingNumber, receivedAt: new Date().toISOString(), acquisition: 'PORTAL', noticeSha256: SHA, commandId: t.cmd() });
const decide = async (a: Moved, outcome: 'ACCEPTED' | 'REJECTED', over: { rejectionCodes?: string[] } = {}) =>
    recordErpFilingDecision(await t.as('owner'), a.id, { expectedVersion: a.version, outcome, decidedAt: new Date().toISOString(), acquisition: 'PORTAL', noticeSha256: SHA, commandId: t.cmd(), ...over });
const events = (attemptId: string) => prisma.erpFilingAttemptEvent.findMany({ where: { attemptId }, orderBy: { attemptVersion: 'asc' } });
const obligation = (bookId: string, service: 'SAF_T' | 'VAT_RETURN', periodLabel: string) => prisma.erpFilingObligation.findFirstOrThrow({ where: { bookId, service, periodLabel } });
const calendarRow = async (bookId: string, periodLabel: string, service = 'SAF_T') =>
    (await getErpFilingCalendar(await t.as('owner'), { bookId, year: 2026 })).rows.find((r) => r.service === service && r.periodLabel === periodLabel);
/** The file as the database holds it, not as the product serves it. */
const storedFile = async (packetId: string) => {
    const part = await prisma.erpFilingPacketPart.findFirstOrThrow({ where: { packetId, partKind: 'SAFT_XML' } });
    return { sha256: part.partSha256, length: part.byteLength, bytes: await s.fileOf(packetId) };
};

let book: AssetBook;
let authority: { id: string };
const packets = new Map<string, Packet>();
const packetOf = (month: string) => packets.get(month) as Packet;

beforeAll(async () => {
    await s.w.setUp();
    book = await company('FR1', '999999995', 8);
    authority = await authorityFor('999999995', ['SAF_T']);
    for (const month of months(2026, 8).slice(1)) packets.set(month, await f.approved(book.bookId, 'SAF_T', month));
});
afterAll(async () => {
    await s.tearDown();
    await prisma.$disconnect();
});
beforeEach(() => { Object.assign(stand, { dispatch: false, validator: 'UNRESOLVED', send: null }); });
afterEach(() => { jest.restoreAllMocks(); });

describe('as the product ships', () => {
    it('files nothing by itself: the switch is off, the check is unconfirmed and no channel is approved', async () => {
        const shipped = jest.requireActual('@/lib/erp/filing/brake');
        const channels = jest.requireActual('@/app-layer/usecases/erp/filing/transport');
        expect({ dispatch: shipped.ERP_FILING_DISPATCH_ACTIVE, validator: shipped.SAFT_VALIDATOR_STATUS }).toEqual({ dispatch: false, validator: 'UNRESOLVED' });
        expect([channels.approvedTransportFor('SAF_T'), channels.approvedTransportFor('CIT_ANNUAL_RETURN')]).toEqual([null, null]);

        const a = await prepare(packetOf('2026-02'), authority.id);
        stand.send = jest.fn(async () => ({ sent: true as const, incomingNumber: 'NEVER' }));
        expect(await reasonOf(handOff(a))).toBe('ERP_FILING_DISPATCH_PAUSED');
        // Turning the switch on is not enough: the SAF-T check itself is unconfirmed.
        stand.dispatch = true;
        expect(await reasonOf(handOff(a))).toBe('ERP_SAFT_VALIDATOR_UNVERIFIED');
        // And a confirmed check does not turn the switch on.
        Object.assign(stand, { dispatch: false, validator: 'VERIFIED' });
        expect(await reasonOf(handOff(a))).toBe('ERP_FILING_DISPATCH_PAUSED');
        expect(stand.send).not.toHaveBeenCalled();
        expect(await prisma.erpFilingAttempt.findUniqueOrThrow({ where: { id: a.id } })).toMatchObject({ attemptStatus: 'READY', version: 1, dispatchedAt: null, incomingNumber: null });
        expect(await obligation(book.bookId, 'SAF_T', '2026-02')).toMatchObject({ status: 'OPEN', handedOffAt: null });
    });

    it('takes no signing key, certificate or PIN where a reference to one belongs', async () => {
        const count = () => prisma.erpNapAuthority.count({ where: { tenantId: s.w.T1 } });
        const [owner, before] = [await t.as('owner'), await count()];
        const ask = (over: Record<string, string>) => reasonOf(requestNapAuthority(owner, {
            taxpayerId: '999999995', representativeRef: 'REP-1', services: ['SAF_T'], credentialKind: 'KEP', secretRef: 'vault://synthetic/nap', delegationEvidenceRef: 'DEL-1', validFrom: day(-1), validTo: day(30), ...over,
        } as Parameters<typeof requestNapAuthority>[1]));
        const marker = (kind: string) => `-----BEGIN ${kind}-----\nMIIB\n-----END ${kind}-----`;
        for (const pasted of [marker('CERTIFICATE'), marker('ENCRYPTED PRIVATE KEY')]) {
            expect(await ask({ secretRef: pasted })).toBe('ERP_SECRET_REFUSED');
            expect(await ask({ delegationEvidenceRef: pasted })).toMatch(/^ERP_(?:SECRET_REFUSED|FIELD_INVALID)$/);
        }
        for (const pasted of ['482913', 'PIN 482913', 'https://portal.example.test/key']) expect(await ask({ secretRef: pasted })).toBe('ERP_FIELD_INVALID');
        expect(await count()).toBe(before);
    });

    it('keeps every file, hash and receipt readable while sending is paused', async () => {
        const [month, packet] = ['2026-03', packetOf('2026-03')];
        const before = await storedFile(packet.id);
        allowed();
        const received = await receive(await handOff(await prepare(packet, authority.id)), '2200-PAUSE');
        Object.assign(stand, { dispatch: false, validator: 'UNRESOLVED' });

        const after = await storedFile(packet.id);
        expect(after.bytes.equals(before.bytes)).toBe(true);
        expect(sha256Hex(after.bytes)).toBe(before.sha256);
        expect(after.length).toBe(after.bytes.length);
        const auditor = await t.as('reader');
        expect((await getErpFilingPacket(auditor, packet.id)).packet).toMatchObject({ packetHash: packet.packetHash, contentHash: packet.contentHash });
        const read = await getErpFilingAttempt(auditor, received.id);
        expect(read.attempt).toMatchObject({ status: 'RECEIVED', incomingNumber: '2200-PAUSE' });
        expect(read.events.map((e) => e.eventKind)).toEqual((await events(received.id)).map((e) => e.eventKind));
        // The answer that comes while sending is paused is still recorded.
        expect(await decide(received, 'ACCEPTED')).toMatchObject({ status: 'ACCEPTED' });
        expect(await calendarRow(book.bookId, month)).toMatchObject({ settled: true, filing: { status: 'FILED', filingReference: '2200-PAUSE' } });
    });
});

describe('an answer nobody can be sure of', () => {
    it('leaves a signature that was refused as something not sent, and the filing owed', async () => {
        allowed();
        const month = '2026-02';
        const open = await prisma.erpFilingAttempt.findFirstOrThrow({ where: { packetId: packetOf(month).id } });
        const away = await handOff(open);
        const refusal = { expectedVersion: away.version, code: 'SIGNER_DECLINED' as const, commandId: t.cmd() };
        expect(await reasonOf(recordErpFilingSigningRefusal(await t.as('owner'), away.id, refusal))).toBe('ERP_FILING_EVIDENCE_REQUIRED');
        expect(await recordErpFilingSigningRefusal(await t.as('owner'), away.id, { ...refusal, evidenceSha256: SHA })).toMatchObject({ status: 'NOT_SENT', incomingNumber: null });
        expect(await calendarRow(book.bookId, month)).toMatchObject({ settled: false, overdue: true, nextStep: 'PREPARE_ATTEMPT', filing: { filingReference: null } });
        expect(await reasonOf(receive({ id: away.id, version: away.version + 1 }))).toBe('ERP_FILING_ATTEMPT_STATE');
    });

    const uncertain = async (month: string) => {
        const packet = packetOf(month);
        const a = await prepare(packet, authority.id);
        const click = { expectedVersion: a.version, commandId: t.cmd() };
        const owner = await t.as('owner');
        const first = await handOffErpFilingAttempt(owner, a.id, click);
        // The same click, another click and another attempt: none sends again.
        const again = await handOffErpFilingAttempt(owner, a.id, click);
        const refusals = [await reasonOf(handOff(first)), await reasonOf(prepare(packet, authority.id)), await reasonOf(prepare(packet, authority.id, 'controller'))];
        return { a, first, again, refusals };
    };
    const asUnknown = { status: 'UNKNOWN', incomingNumber: null, nextStep: 'FIND_OUT' };

    it('sends once when the connection breaks', async () => {
        allowed();
        const send = jest.fn(async (): Promise<{ sent: false }> => { throw new Error('socket hang up'); });
        stand.send = send;
        const { a, first, again, refusals } = await uncertain('2026-04');
        expect([first, again]).toEqual([expect.objectContaining(asUnknown), expect.objectContaining({ ...asUnknown, replayed: true })]);
        expect(refusals).toEqual(['ERP_FILING_ATTEMPT_STATE', 'ERP_FILING_ATTEMPT_OPEN', 'ERP_FILING_ATTEMPT_OPEN']);
        expect(send).toHaveBeenCalledTimes(1);
        expect((await events(a.id)).at(-1)).toMatchObject({ toStatus: 'UNKNOWN', outcomeCodes: ['NO_ANSWER'], incomingNumber: null });
        // Only looking in the portal settles it; then a new attempt may leave.
        const owner = await t.as('owner');
        const looked = { expectedVersion: first.version, code: 'NOT_IN_PORTAL' as const, commandId: t.cmd() };
        expect(await reasonOf(recordErpFilingNotSent(owner, a.id, looked))).toBe('ERP_FILING_EVIDENCE_REQUIRED');
        expect(await recordErpFilingNotSent(owner, a.id, { ...looked, evidenceSha256: SHA })).toMatchObject({ status: 'NOT_SENT' });
        expect(await prepare(packetOf('2026-04'), authority.id)).toMatchObject({ attemptNo: 2, status: 'READY' });
        expect(send).toHaveBeenCalledTimes(1);
    });

    it('sends once when the office answers after the wait is over, and never takes that number from the wire', async () => {
        allowed();
        const real = global.setTimeout;
        jest.spyOn(global, 'setTimeout').mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => real(fn, ms === PORTAL_WAIT_MS ? 20 : ms, ...rest)) as typeof setTimeout);
        let answered: Promise<unknown> = Promise.resolve();
        const send = jest.fn(() => {
            const late = new Promise<{ sent: true; incomingNumber: string }>((resolve) => { real(() => resolve({ sent: true, incomingNumber: '2200-LATE' }), 400); });
            answered = late;
            return late;
        });
        stand.send = send;
        const { a, first, refusals } = await uncertain('2026-05');
        expect(first).toMatchObject(asUnknown);
        await answered;
        await new Promise((resolve) => real(resolve, 50));
        expect(refusals).toEqual(['ERP_FILING_ATTEMPT_STATE', 'ERP_FILING_ATTEMPT_OPEN', 'ERP_FILING_ATTEMPT_OPEN']);
        expect(send).toHaveBeenCalledTimes(1);
        expect(await prisma.erpFilingAttempt.findUniqueOrThrow({ where: { id: a.id } })).toMatchObject({ attemptStatus: 'UNKNOWN', incomingNumber: null, settledAt: null });
        expect(await obligation(book.bookId, 'SAF_T', '2026-05')).toMatchObject({ filingReference: null, filedOn: null });
        // A person who finds the number in the portal records it, and it is a receipt.
        expect(await receive(first, '2200-LATE')).toMatchObject({ status: 'RECEIVED', incomingNumber: '2200-LATE' });
    });
});

describe('one owner for every attempt that is still open', () => {
    it('names one, still names them after they leave, and lets another person take it over', async () => {
        allowed();
        const a = await prepare(packetOf('2026-06'), authority.id, 'controller');
        const [owner, controller] = [await t.as('owner'), await t.as('controller')];
        const membership = await prisma.tenantMembership.findFirstOrThrow({ where: { tenantId: s.w.T1, userId: controller.userId as string } });
        const setStatus = (status: 'ACTIVE' | 'DEACTIVATED') => prisma.tenantMembership.update({ where: { id: membership.id }, data: { status } });
        await setStatus('DEACTIVATED');
        try {
            const { rows, truncated } = await listUnresolvedErpFilingAttempts(owner, { bookId: book.bookId });
            const waiting = await prisma.$queryRaw<{ id: string; ownerUserId: string }[]>`
                SELECT a."id", a."ownerUserId" FROM "ErpFilingAttempt" a
                WHERE a."bookId" = ${book.bookId} AND a."attemptStatus" <> 'ACCEPTED'
                  AND NOT EXISTS (SELECT 1 FROM "ErpFilingAttempt" b WHERE b."filingId" = a."filingId" AND b."attemptNo" > a."attemptNo")`;
            expect(waiting.length).toBeGreaterThan(2);
            expect(truncated).toBe(false);
            expect(rows.map((r) => [r.id, r.ownerUserId]).sort()).toEqual(waiting.map((r) => [r.id, r.ownerUserId]).sort());
            expect(rows.find((r) => r.id === a.id)?.ownerUserId).toBe(controller.userId);
            expect((await calendarRow(book.bookId, '2026-06'))?.ownerUserId).toBe(controller.userId);

            // It does not leave in the name of a person who has gone, nor go to one.
            expect(await reasonOf(handOffErpFilingAttempt(owner, a.id, { expectedVersion: a.version, commandId: t.cmd() }))).toBe('ERP_FILING_OWNER_NOT_ELIGIBLE');
            const taken = await changeErpFilingAttemptOwner(owner, a.id, { expectedVersion: a.version, ownerUserId: owner.userId as string, commandId: t.cmd() });
            expect(taken).toMatchObject({ ownerUserId: owner.userId, status: 'READY' });
            expect(await reasonOf(changeErpFilingAttemptOwner(owner, a.id, { expectedVersion: taken.version, ownerUserId: controller.userId as string, commandId: t.cmd() }))).toBe('ERP_FILING_OWNER_NOT_ELIGIBLE');
            expect(await handOff(taken)).toMatchObject({ status: 'DISPATCHING' });
        } finally {
            await setStatus('ACTIVE');
        }
        expect((await events(a.id)).map((e) => e.ownerUserId)).toEqual([controller.userId, owner.userId, owner.userId]);
    });
});

describe('a file the office took in, turned down and took again', () => {
    it('is accepted only by its decision, and both versions stay as they were filed', async () => {
        const other = await company('FR2', '200000842', 1);
        const rights = await authorityFor('200000842', ['SAF_T']);
        const month = '2026-01';
        allowed();
        const first = await f.approved(other.bookId, 'SAF_T', month);
        const firstFile = await storedFile(first.id);
        const sent = await handOff(await prepare(first, rights.id));
        const received = await receive(sent, '2200-FIRST');

        // A receipt is a receipt, wherever it is read.
        const auditor = await t.as('reader');
        const packetNow = await getErpFilingPacket(auditor, first.id);
        expect(packetNow.packet).toMatchObject({ packetStatus: 'APPROVED', settledOutcome: null });
        expect(received).toMatchObject({ status: 'RECEIVED', settledAt: null, nextStep: 'RECORD_DECISION' });
        expect(await calendarRow(other.bookId, month)).toMatchObject({ settled: false, nextStep: 'RECORD_DECISION', filing: { status: 'HANDED_OFF', filingReference: null } });
        expect(await obligation(other.bookId, 'SAF_T', month)).toMatchObject({ status: 'HANDED_OFF', filingReference: null, filedOn: null });
        expect(await reasonOf(recordErpFilingOutcome(await t.as('owner'), (await obligation(other.bookId, 'SAF_T', month)).id, {
            outcome: 'FILED', filingReference: '2200-FIRST', filedOn: day(0), expectedVersion: (await obligation(other.bookId, 'SAF_T', month)).version,
        }))).toBe('ERP_FILING_NEEDS_PROCESSING_DECISION');
        expect(JSON.stringify([packetNow, received, await calendarRow(other.bookId, month)])).not.toMatch(/"(?:ACCEPTED|FILED)"/);

        const refused = await decide(received, 'REJECTED', { rejectionCodes: ['HEADER-07'] });
        expect(refused).toMatchObject({ status: 'REJECTED', nextStep: 'CORRECT_REJECTION' });
        expect(await calendarRow(other.bookId, month)).toMatchObject({ settled: false, filing: { filingReference: null } });

        await saveErpSaftProfile(await t.as('clerk'), { bookId: other.bookId, expectedRevision: 1, profile: saftProfile({ companyName: 'Поправено име ЕООД' }) });
        const second = await f.approved(other.bookId, 'SAF_T', month, first.id);
        const secondFile = await storedFile(second.id);
        expect(secondFile.bytes.equals(firstFile.bytes)).toBe(false);
        const resent = await prepare(second, rights.id);
        expect(resent).toMatchObject({ attemptNo: 2, packetId: second.id });
        expect(await prisma.erpFilingAttempt.findUniqueOrThrow({ where: { id: resent.id } })).toMatchObject({ replacesAttemptId: sent.id });
        const taken = await decide(await receive(await handOff(resent), '2200-SECOND'), 'ACCEPTED');
        expect(taken).toMatchObject({ status: 'ACCEPTED', incomingNumber: '2200-SECOND', nextStep: 'NONE' });
        expect(await calendarRow(other.bookId, month)).toMatchObject({ settled: true, filing: { status: 'FILED', filingReference: '2200-SECOND' } });

        for (const [packetId, was] of [[first.id, firstFile], [second.id, secondFile]] as const) {
            const now = await storedFile(packetId);
            expect(now.bytes.equals(was.bytes)).toBe(true);
            expect([now.sha256, sha256Hex(now.bytes)]).toEqual([was.sha256, was.sha256]);
        }
        const rows = await prisma.erpFilingPacket.findMany({ where: { bookId: other.bookId }, orderBy: { revision: 'asc' }, select: { packetHash: true, settledOutcome: true } });
        expect(rows).toEqual([{ packetHash: first.packetHash, settledOutcome: 'REJECTED' }, { packetHash: second.packetHash, settledOutcome: 'ACCEPTED' }]);
        expect((await prisma.erpFilingAttempt.findMany({ where: { bookId: other.bookId }, orderBy: { attemptNo: 'asc' } })).map((x) => [x.attemptStatus, x.incomingNumber]))
            .toEqual([['REJECTED', '2200-FIRST'], ['ACCEPTED', '2200-SECOND']]);
    });
});

describe('three channels that never share anything', () => {
    const vat = async (month: string) => {
        await t.handOff(book, 'VAT_RETURN', month, `${month.slice(0, 5)}12-14`);
        return prisma.erpTaxPackage.findFirstOrThrow({ where: { bookId: book.bookId, taxService: 'VAT_RETURN', periodCode: month, packageStatus: 'APPROVED' } });
    };
    const receiveVat = async (p: { id: string; version: number }, incomingNumber: string) => recordErpTaxReceipt(await t.as('owner'), p.id, {
        expectedVersion: p.version, incomingNumber, receivedAt: new Date().toISOString(), acquisition: 'PORTAL', commandId: t.cmd(),
    });

    it('refuses one incoming number for a VAT return and a SAF-T file, whichever came first', async () => {
        allowed();
        const [june, july] = [await vat('2026-06'), await vat('2026-07')];
        const attempt = await receive(await handOff(await prepare(packetOf('2026-07'), authority.id)), '2200-SAFT');
        expect(await reasonOf(receiveVat(june, '2200-SAFT'))).toBe('ERP_TAX_INCOMING_NUMBER_USED');
        expect(await receiveVat(june, '2200-VAT')).toMatchObject({ incomingNumber: '2200-VAT' });
        const next = await handOff(await prepare(packetOf('2026-08'), authority.id));
        expect(await reasonOf(receive(next, '2200-VAT'))).toBe('ERP_TAX_INCOMING_NUMBER_USED');
        expect(await prisma.erpFilingAttempt.findUniqueOrThrow({ where: { id: next.id } })).toMatchObject({ attemptStatus: 'DISPATCHING', incomingNumber: null });
        expect(await receiveVat(july, '2200-VAT-2')).toMatchObject({ incomingNumber: '2200-VAT-2' });
        expect(attempt.incomingNumber).toBe('2200-SAFT');
        // The VAT return's receipt settles neither filing.
        expect(await obligation(book.bookId, 'VAT_RETURN', '2026-06')).toMatchObject({ status: 'HANDED_OFF', filingReference: null });
        expect(await obligation(book.bookId, 'SAF_T', '2026-07')).toMatchObject({ status: 'HANDED_OFF', filingReference: null });
    });

    it('holds each filing to its own authority and its own way of leaving', async () => {
        const forVat = await authorityFor('999999995', ['VAT_RETURN']);
        const forCit = await authorityFor('999999995', ['CIT_ANNUAL_RETURN']);
        for (const wrong of [forVat, forCit]) {
            const fresh = await prisma.erpFilingAttempt.findFirstOrThrow({ where: { packetId: packetOf('2026-04').id, attemptStatus: 'READY' } });
            const owner = await t.as('owner');
            await recordErpFilingNotSent(owner, fresh.id, { expectedVersion: fresh.version, code: 'CANCELLED_BEFORE_HANDOFF', commandId: t.cmd() });
            expect(await reasonOf(prepare(packetOf('2026-04'), wrong.id))).toBe('ERP_NAP_AUTHORITY_SERVICE');
            await prepare(packetOf('2026-04'), authority.id);
        }
        const owner = await t.as('owner');
        const own = await createErpFiling(owner, { bookId: book.bookId, service: 'SAF_T', periodLabel: '2026-09', deadline: '2026-10-14' });
        expect(await reasonOf(handOffErpFiling(owner, own.id, { authorityId: authority.id, expectedVersion: own.version }))).toBe('ERP_FILING_NEEDS_ATTEMPT');
        for (const service of ['SAF_T', 'CIT_ANNUAL_RETURN', 'VAT_RETURN'] as const) {
            const asked = createErpFiling(owner, { bookId: book.bookId, service, periodLabel: service === 'CIT_ANNUAL_RETURN' ? '2027' : '2027-01', deadline: '2028-01-14', channel: 'NAP_DIRECT' });
            expect(await reasonOf(asked)).toBe('ERP_FILING_CHANNEL_NOT_VERIFIED');
        }
        const kinds = await prisma.$queryRaw<{ filingService: string; adapterCode: string }[]>`
            SELECT DISTINCT "filingService", "adapterCode" FROM "ErpFilingAttempt" WHERE "bookId" = ${book.bookId}`;
        expect(kinds).toEqual([{ filingService: 'SAF_T', adapterCode: 'NAP_SAFT_PORTAL/1' }]);
        expect(await prisma.erpFilingPacket.count({ where: { bookId: book.bookId, filingService: { not: 'SAF_T' } } })).toBe(0);
        expect(await prisma.erpTaxPackage.count({ where: { bookId: book.bookId, taxService: { not: 'VAT_RETURN' } } })).toBe(0);
        // The audit file of Annex 38 is a fourth duty; Inflect files nothing for it, under its own name or another's.
        expect(Object.keys(FILING_ADAPTERS).map((service) => filingAdapterFor(service)?.adapterCode).sort()).toEqual(['NAP_CIT_PORTAL/1', 'NAP_SAFT_PORTAL/1']);
        for (const none of ['VAT_RETURN', 'VIES_RETURN', 'SOCIAL_INSURANCE_DECLARATION', 'ANNEX_38']) expect(filingAdapterFor(none)).toBeNull();
        const annex = createErpFiling(owner, { bookId: book.bookId, service: 'ANNEX_38' as 'SAF_T', periodLabel: '2026-01', deadline: '2026-02-15' });
        expect(await reasonOf(annex)).toBe('ERP_FIELD_INVALID');
    });

    /** A filing no package or packet stands behind: a person files it and types its number. */
    const byHand = async (periodLabel: string, filingReference: string) => {
        const owner = await t.as('owner');
        const rights = await authorityFor('999999995', ['SOCIAL_INSURANCE_DECLARATION']);
        const filing = await createErpFiling(owner, { bookId: book.bookId, service: 'SOCIAL_INSURANCE_DECLARATION', periodLabel, deadline: '2026-12-25' });
        const gone = await handOffErpFiling(owner, filing.id, { authorityId: rights.id, expectedVersion: filing.version });
        return recordErpFilingOutcome(owner, filing.id, { outcome: 'FILED', filingReference, filedOn: day(0), expectedVersion: gone.version });
    };

    it('refuses an attempt the number of a filing recorded by hand', async () => {
        allowed();
        await byHand('2026-02', '2200-HAND');
        const waiting = await prisma.erpFilingAttempt.findFirstOrThrow({ where: { packetId: packetOf('2026-08').id } });
        expect(await reasonOf(receive(waiting, '2200-HAND'))).toBe('ERP_TAX_INCOMING_NUMBER_USED');
    });

    it('refuses a VAT return the number of a filing recorded by hand', async () => {
        const may = await vat('2026-05');
        await byHand('2026-03', '2200-HAND-VAT');
        expect(await reasonOf(receiveVat(may, '2200-HAND-VAT'))).toBe('ERP_TAX_INCOMING_NUMBER_USED');
    });

    it('refuses a filing recorded by hand the number of an attempt', async () => {
        expect(await reasonOf(byHand('2026-04', '2200-SAFT'))).toBe('ERP_TAX_INCOMING_NUMBER_USED');
    });
});

describe('a company the duty does not reach', () => {
    it('has nothing prepared, nothing sent and nothing overdue', async () => {
        allowed();
        const waiting = await prisma.erpFilingAttempt.findFirstOrThrow({ where: { packetId: packetOf('2026-04').id, attemptStatus: 'READY' } });
        await f.approveScope(book.bookId, 'SAF_T', 'OUT_OF_SCOPE');
        expect(await reasonOf(f.draft(book.bookId, 'SAF_T', '2026-01'))).toBe('ERP_FILING_OUT_OF_SCOPE');
        expect(await reasonOf(handOff(waiting))).toBe('ERP_FILING_OUT_OF_SCOPE');
        expect(await calendarRow(book.bookId, '2026-01')).toMatchObject({ position: 'OUT_OF_SCOPE', overdue: false, settled: true });
        // The VAT return is another duty and is still owed.
        expect(await calendarRow(book.bookId, '2026-08', 'VAT_RETURN')).toMatchObject({ position: 'IN_SCOPE', settled: false });
    });
});
