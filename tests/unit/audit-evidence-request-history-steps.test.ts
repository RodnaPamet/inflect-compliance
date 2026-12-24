/**
 * An evidence request's history, built from the stamps on its row: each stamp
 * present becomes one step, a decision reads as an acceptance only while the
 * request is ACCEPTED (otherwise a return carrying its reason), and the steps
 * come out oldest first, keeping the natural order for equal times.
 */
import { requestHistory, type RequestStamps } from '@/lib/audit-evidence-requests/history';

function stamps(overrides: Partial<RequestStamps>): RequestStamps {
    return {
        status: 'OPEN',
        openedAt: null,
        submittedAt: null,
        submittedByUserId: null,
        decidedAt: null,
        decidedByUserId: null,
        returnReason: null,
        ...overrides,
    };
}

describe('requestHistory', () => {
    it('is empty for a row with no stamps (a client never sees the drafting)', () => {
        expect(requestHistory(stamps({}))).toEqual([]);
    });

    it('lists creation, opening, submission and an acceptance in order, with who took each step', () => {
        expect(
            requestHistory(
                stamps({
                    status: 'ACCEPTED',
                    createdAt: '2026-01-01T09:00:00.000Z',
                    createdByUserId: 'u-maria',
                    openedAt: '2026-01-02T09:00:00.000Z',
                    openedByUserId: 'u-petar',
                    submittedAt: '2026-01-03T09:00:00.000Z',
                    submittedByUserId: 'u-elena',
                    decidedAt: '2026-01-04T09:00:00.000Z',
                    decidedByUserId: 'u-petar',
                    returnReason: 'stale reason from an earlier return',
                }),
            ),
        ).toEqual([
            { step: 'CREATED', at: '2026-01-01T09:00:00.000Z', byUserId: 'u-maria', note: null },
            { step: 'OPENED', at: '2026-01-02T09:00:00.000Z', byUserId: 'u-petar', note: null },
            { step: 'SUBMITTED', at: '2026-01-03T09:00:00.000Z', byUserId: 'u-elena', note: null },
            { step: 'ACCEPTED', at: '2026-01-04T09:00:00.000Z', byUserId: 'u-petar', note: null },
        ]);
    });

    it('records nobody for creation and opening when the row names no one', () => {
        expect(
            requestHistory(stamps({ createdAt: '2026-01-01T09:00:00.000Z', openedAt: '2026-01-02T09:00:00.000Z' })),
        ).toEqual([
            { step: 'CREATED', at: '2026-01-01T09:00:00.000Z', byUserId: null, note: null },
            { step: 'OPENED', at: '2026-01-02T09:00:00.000Z', byUserId: null, note: null },
        ]);
    });

    it('reads a decision on a request that is not accepted as a return, carrying its reason', () => {
        expect(
            requestHistory(
                stamps({
                    status: 'RETURNED',
                    decidedAt: '2026-01-04T09:00:00.000Z',
                    decidedByUserId: 'u-georgi',
                    returnReason: 'The scan is unreadable',
                }),
            ),
        ).toEqual([
            { step: 'RETURNED', at: '2026-01-04T09:00:00.000Z', byUserId: 'u-georgi', note: 'The scan is unreadable' },
        ]);
    });

    it('adds a cancellation with nobody named, sorted by time rather than by kind', () => {
        const history = requestHistory(
            stamps({
                status: 'CANCELLED',
                cancelledAt: '2026-01-01T08:00:00.000Z',
                openedAt: '2026-01-02T09:00:00.000Z',
            }),
        );
        expect(history.map((e) => e.step)).toEqual(['CANCELLED', 'OPENED']);
        expect(history[0]).toEqual({ step: 'CANCELLED', at: '2026-01-01T08:00:00.000Z', byUserId: null, note: null });
    });

    it('keeps the order steps happen in when two stamps carry the same time', () => {
        const at = '2026-01-05T10:00:00.000Z';
        expect(
            requestHistory(
                stamps({ status: 'ACCEPTED', submittedAt: at, submittedByUserId: 'u-elena', decidedAt: at, decidedByUserId: 'u-maria' }),
            ).map((e) => e.step),
        ).toEqual(['SUBMITTED', 'ACCEPTED']);
    });
});
