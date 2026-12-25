/** What an attempt reads as, what a filing needs next, and which filings a year asks for (Inflect Business P19). */
import { ATTEMPT_ANSWER_GRACE_MS, attemptNextStep, attemptWaitingSince, decidingPacket, effectiveAttemptStatus, filingNextStep, notSentCodesFor, owedDespiteRegister, type FilingStanding } from '@/lib/erp/filing/attempt-rules';
import { ERP_ATTEMPT_STATUSES } from '@/lib/erp/filing/contract';
import { expectedFilings, positionOf, type ScopeSpan } from '@/lib/erp/filing/register-rules';

const at = new Date('2027-02-01T09:00:00Z');
const after = (ms: number) => new Date(at.getTime() + ms);

describe('an attempt', () => {
    it('reads as unknown once nobody has reported on it for a day, and never as not sent', () => {
        const a = { attemptStatus: 'DISPATCHING', dispatchedAt: at };
        expect(effectiveAttemptStatus(a, after(ATTEMPT_ANSWER_GRACE_MS))).toBe('DISPATCHING');
        expect(effectiveAttemptStatus(a, after(ATTEMPT_ANSWER_GRACE_MS + 1))).toBe('UNKNOWN');
        for (const s of ERP_ATTEMPT_STATUSES.filter((x) => x !== 'DISPATCHING')) expect(effectiveAttemptStatus({ attemptStatus: s, dispatchedAt: at }, after(10 ** 10))).toBe(s);
    });

    it('is closed as not sent only for a reason that proves it from where it stands', () => {
        expect(notSentCodesFor('READY')).toEqual(['CANCELLED_BEFORE_HANDOFF']);
        expect(notSentCodesFor('UNKNOWN')).toEqual(['NOT_IN_PORTAL']);
        for (const s of ['RECEIVED', 'ACCEPTED', 'REJECTED', 'NOT_SENT'] as const) expect(notSentCodesFor(s)).toEqual([]);
    });

    it('waits since the last thing that happened to it', () => {
        const base = { attemptStatus: 'READY', createdAt: at, dispatchedAt: null, receivedAt: null, settledAt: null };
        expect(attemptWaitingSince(base)).toEqual(at);
        expect(attemptWaitingSince({ ...base, dispatchedAt: after(1), receivedAt: after(2) })).toEqual(after(2));
        expect(attemptWaitingSince({ ...base, dispatchedAt: after(1), receivedAt: after(2), settledAt: after(3) })).toEqual(after(3));
    });
});

describe('the next step', () => {
    const s = (over: Partial<FilingStanding> = {}): FilingStanding => ({ position: 'IN_SCOPE', periodEnded: true, packet: null, attemptStatus: null, ...over });
    const p = (packetStatus: string, settledOutcome: string | null = null) => ({ packet: { packetStatus, settledOutcome, amendmentBasis: null } });
    const notice = (packetStatus: string, settledOutcome: string | null = null) => ({ packet: { packetStatus, settledOutcome, amendmentBasis: 'WRITTEN_NOTICE' } });
    it.each([
        [s({ position: 'UNDECIDED' }), 'DECIDE_SCOPE'],
        [s({ position: 'OUT_OF_SCOPE' }), 'NONE'],
        [s({ periodEnded: false }), 'WAIT_FOR_PERIOD_END'],
        [s(), 'PREPARE_PACKET'],
        [s(p('BUILDING')), 'CONTINUE_PACKET'],
        [s({ ...p('BUILDING'), periodEnded: false }), 'CONTINUE_PACKET'],
        [s(p('DRAFT')), 'SUBMIT_PACKET'],
        [s({ ...p('DRAFT'), periodEnded: false }), 'WAIT_FOR_PERIOD_END'],
        [s(p('PENDING_APPROVAL')), 'APPROVE_PACKET'],
        [s(p('APPROVED')), 'PREPARE_ATTEMPT'],
        [s({ ...p('APPROVED'), attemptStatus: 'NOT_SENT' }), 'PREPARE_ATTEMPT'],
        [s({ ...p('APPROVED'), attemptStatus: 'READY' }), 'HAND_OFF'],
        [s({ ...p('APPROVED'), attemptStatus: 'UNKNOWN' }), 'FIND_OUT'],
        // Something that may have arrived is followed up whatever was decided since.
        [s({ ...p('APPROVED'), attemptStatus: 'UNKNOWN', position: 'OUT_OF_SCOPE' }), 'FIND_OUT'],
        [s({ ...p('APPROVED'), attemptStatus: 'RECEIVED' }), 'RECORD_DECISION'],
        [s({ ...p('APPROVED', 'REJECTED'), attemptStatus: 'REJECTED' }), 'CORRECT_REJECTION'],
        [s({ ...p('APPROVED', 'ACCEPTED'), attemptStatus: 'ACCEPTED' }), 'NONE'],
        [s(p('INVALIDATED')), 'PREPARE_PACKET'],
        [s(notice('DRAFT')), 'SUBMIT_PACKET'],
        [s(notice('APPROVED')), 'TELL_NAP_IN_WRITING'],
    ])('%j → %s', (standing, step) => expect(filingNextStep(standing)).toBe(step));

    it('comes from the newest filing НАП decided once what followed it was taken back', () => {
        const row = (id: string, packetStatus: string, settledOutcome: string | null = null) => ({ id, packetStatus, settledOutcome });
        const filed = row('filed', 'APPROVED', 'ACCEPTED');
        for (const s2 of ['WITHDRAWN', 'INVALIDATED']) expect(decidingPacket(row('next', s2), filed)?.id).toBe('filed');
        for (const s2 of ['BUILDING', 'DRAFT', 'PENDING_APPROVAL', 'APPROVED']) expect(decidingPacket(row('next', s2), filed)?.id).toBe('next');
        expect(decidingPacket(row('only', 'WITHDRAWN'), null)?.id).toBe('only');
        expect(decidingPacket(null, null)).toBeNull();
    });

    it('is to open a filing again only when it was marked not required and is owed', () => {
        expect(owedDespiteRegister('NOT_REQUIRED', 'IN_SCOPE')).toBe(true);
        for (const [status, position] of [['NOT_REQUIRED', 'OUT_OF_SCOPE'], ['NOT_REQUIRED', 'UNDECIDED'], ['OPEN', 'IN_SCOPE'], ['FILED', 'IN_SCOPE']] as const) {
            expect(owedDespiteRegister(status, position)).toBe(false);
        }
        expect(owedDespiteRegister(undefined, 'IN_SCOPE')).toBe(false);
    });

    it('is named for every state of an attempt', () => {
        expect(ERP_ATTEMPT_STATUSES.map(attemptNextStep)).toEqual(['HAND_OFF', 'RECORD_RECEIPT', 'FIND_OUT', 'RECORD_DECISION', 'NONE', 'CORRECT_REJECTION', 'PREPARE_ATTEMPT']);
    });
});

describe('what a year asks for', () => {
    it('lists the return, the annual file and each month from the book\'s first day, with their days', () => {
        const all = expectedFilings(2026, '2026-10-01', ['2026-03-01..2026-04-15', '2026-11-01..2026-11-05', '2026-11-01..2026-11-05']);
        expect(all.map((e) => `${e.service} ${e.periodLabel} ${e.deadline?.dueDay ?? '-'}`)).toEqual([
            'CIT_ANNUAL_RETURN 2026 2027-06-30', 'SAF_T 2026 2027-06-30', 'SAF_T 2026-10 2026-11-30', 'SAF_T 2026-11 2026-12-31', 'SAF_T 2026-12 2027-02-01',
            'SAF_T 2026-11-01..2026-11-05 -',
        ]);
        expect(expectedFilings(2026, null, [])).toHaveLength(14);
    });

    it('takes the newest decision covering the period\'s first day', () => {
        const span = (revision: number, scopeDecision: ScopeSpan['scopeDecision'], effectiveFrom: string, effectiveTo: string | null = null): ScopeSpan => ({ revision, service: 'SAF_T', scopeDecision, effectiveFrom, effectiveTo });
        const spans = [span(1, 'OUT_OF_SCOPE', '2026-01-01'), span(2, 'IN_SCOPE', '2027-01-01', '2027-06-30')];
        expect(['2025-12', '2026-05', '2027-06', '2027-07', '2027'].map((l) => positionOf(spans, 'SAF_T', l))).toEqual(['UNDECIDED', 'OUT_OF_SCOPE', 'IN_SCOPE', 'OUT_OF_SCOPE', 'IN_SCOPE']);
        expect(positionOf(spans, 'CIT_ANNUAL_RETURN', '2027')).toBe('UNDECIDED');
    });
});
