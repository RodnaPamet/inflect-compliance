/**
 * What every step of a filing attempt asks before it writes (P19): the step is
 * one the attempt may take, a stated time is plausible, and a repeated command
 * is the same command by the same person.
 */
import {
    assertAttemptStep, assertAttemptVersion, attemptCommand, attemptView, cleanMomentAfter, cleanSha256, isOpenAttempt, type AttemptRow,
} from '@/app-layer/usecases/erp/filing/attempt-support';
import { ATTEMPT_STEPS, ERP_ATTEMPT_STATUSES } from '@/lib/erp/filing/contract';
import { ATTEMPT_ANSWER_GRACE_MS } from '@/lib/erp/filing/attempt-rules';
import { makeRequestContext } from '../../helpers/make-context';

const NOW = new Date('2027-06-10T10:00:00.000Z');
const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);

const attempt = (over: Partial<AttemptRow> = {}): AttemptRow => ({
    id: 'a1', bookId: 'b1', filingId: 'f1', packetId: 'p1', packetHash: 'a'.repeat(64), filingService: 'NAP_CIT_ANNUAL', adapterCode: 'NAP_CIT_PORTAL/1', attemptChannel: 'MANUAL_PORTAL',
    attemptNo: 1, attemptStatus: 'READY', ownerUserId: 'u1', authorityId: null, dispatchedAt: null, dispatchedByUserId: null, incomingNumber: null, receivedAt: null, settledAt: null,
    correctionDueDay: null, replacesAttemptId: null, version: 3, createdByUserId: 'u1', createdAt: NOW, packet: { periodLabel: '2026', revision: 1 }, ...over,
} as AttemptRow);

const reasonOf = (fn: () => unknown): unknown => {
    try { fn(); } catch (e) { return (e as { details?: { reason?: string } }).details?.reason; }
    return 'NOT_REFUSED';
};

describe('a step an attempt may take', () => {
    it('admits a step from exactly the statuses the contract lists', () => {
        for (const kind of Object.keys(ATTEMPT_STEPS) as (keyof typeof ATTEMPT_STEPS)[]) {
            for (const attemptStatus of ERP_ATTEMPT_STATUSES) {
                const refused = reasonOf(() => assertAttemptStep(attempt({ attemptStatus }), kind));
                expect([kind, attemptStatus, refused]).toEqual([kind, attemptStatus, ATTEMPT_STEPS[kind].from.includes(attemptStatus) ? 'NOT_REFUSED' : 'ERP_FILING_ATTEMPT_STATE']);
            }
        }
    });

    it('counts an attempt as open until it is accepted, rejected or not sent', () => {
        expect(ERP_ATTEMPT_STATUSES.filter((s) => !isOpenAttempt(s)).sort()).toEqual(['ACCEPTED', 'NOT_SENT', 'REJECTED']);
    });

    it('refuses a page that read an earlier version', () => {
        expect(reasonOf(() => assertAttemptVersion(attempt(), 3, NOW))).toBe('NOT_REFUSED');
        expect(reasonOf(() => assertAttemptVersion(attempt(), 2, NOW))).toBe('ERP_STALE_VERSION');
    });
});

describe('what a person states about a step', () => {
    it('takes a time after the step before it, and never one to come', () => {
        expect(cleanMomentAfter(minutes(-10).toISOString(), minutes(-20), NOW)).toEqual(minutes(-10));
        expect(reasonOf(() => cleanMomentAfter(minutes(-30).toISOString(), minutes(-20), NOW))).toBe('ERP_FILING_EVENT_TIME');
        expect(reasonOf(() => cleanMomentAfter(minutes(6).toISOString(), null, NOW))).toBe('ERP_FILING_EVENT_TIME');
        expect(reasonOf(() => cleanMomentAfter('yesterday', null, NOW))).toBe('ERP_FIELD_INVALID');
    });

    it('takes a whole lower-case SHA-256 or nothing', () => {
        expect(cleanSha256(undefined, 'noticeSha256')).toBeNull();
        expect(cleanSha256('b'.repeat(64), 'noticeSha256')).toBe('b'.repeat(64));
        for (const bad of ['b'.repeat(63), 'B'.repeat(64), `${'b'.repeat(64)}\n`]) expect(reasonOf(() => cleanSha256(bad, 'noticeSha256'))).toBe('ERP_FIELD_INVALID');
    });

    it('fingerprints a command by what it asks and who asks it', () => {
        const id = 'cmd-attempt-0001';
        const one = attemptCommand(makeRequestContext('ADMIN', { userId: 'u1' }), id, { step: 'HANDED_OFF' });
        expect(attemptCommand(makeRequestContext('ADMIN', { userId: 'u1' }), id, { step: 'HANDED_OFF' })).toEqual(one);
        expect(attemptCommand(makeRequestContext('ADMIN', { userId: 'u2' }), id, { step: 'HANDED_OFF' }).commandHash).not.toBe(one.commandHash);
        expect(attemptCommand(makeRequestContext('ADMIN', { userId: 'u1' }), id, { step: 'NOT_SENT' }).commandHash).not.toBe(one.commandHash);
    });
});

it('an attempt whose sender never came back reads as unknown, not as still sending', () => {
    const sent = attempt({ attemptStatus: 'DISPATCHING', attemptChannel: 'APPROVED_API', dispatchedAt: NOW } as Partial<AttemptRow>);
    expect(attemptView(sent, minutes(0)).status).toBe('DISPATCHING');
    expect(attemptView(sent, new Date(NOW.getTime() + ATTEMPT_ANSWER_GRACE_MS + 1)).status).toBe('UNKNOWN');
});
