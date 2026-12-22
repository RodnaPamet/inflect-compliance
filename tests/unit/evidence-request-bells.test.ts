/**
 * #6040 — the evidence request bell's pure parts and its write:
 *   • each kind rings the side its sentence speaks to, never the actor, each
 *     person once;
 *   • step keys name the act's instant; due keys name the window and the day;
 *   • the label is the number and title, nothing encrypted;
 *   • rows are written with skipDuplicates and only inserted rows are published;
 *   • a Client is linked to a page it can open: its request, or, for one that
 *     was cancelled, its request list (4UH).
 */
jest.mock('@/lib/notifications/notification-bus', () => ({ publishNotificationEvent: jest.fn() }));

import { publishNotificationEvent } from '@/lib/notifications/notification-bus';
import {
    EVIDENCE_REQUEST_AUDIENCE,
    EVIDENCE_REQUEST_DUE_KIND,
    buildEvidenceRequestDueDedupeKey,
    buildEvidenceRequestStepDedupeKey,
    createEvidenceRequestNotifications,
    evidenceRequestBellLabel,
    evidenceRequestRecipients,
} from '@/app-layer/notifications/evidence-request';
import { STOCK_NOTIFICATIONS } from '@/lib/notifications/stock-notifications';

const requesters = ['auditor', 'auditor2'];
const requestees = ['client', 'client2'];

describe('who hears what', () => {
    it.each([
        ['EVIDENCE_REQUEST_OPENED', 'auditor', ['client', 'client2']],
        ['EVIDENCE_REQUEST_RETURNED', 'auditor', ['client', 'client2']],
        ['EVIDENCE_REQUEST_REOPENED', 'auditor2', ['client', 'client2']],
        ['EVIDENCE_REQUEST_SUBMITTED', 'client', ['auditor', 'auditor2']],
        ['EVIDENCE_REQUEST_ACCEPTED', 'auditor', ['auditor2', 'client', 'client2']],
        ['EVIDENCE_REQUEST_CANCELLED', 'auditor2', ['auditor', 'client', 'client2']],
    ] as const)('%s by %s rings %j', (kind, actor, expected) => {
        expect(evidenceRequestRecipients(kind, requesters, requestees, actor)).toEqual(expected);
    });

    it('a due reminder rings both sides, each once', () => {
        expect(evidenceRequestRecipients('EVIDENCE_REQUEST_DUE_DAY', ['a', 'b'], ['b', 'c'], null)).toEqual(['a', 'b', 'c']);
    });

    it('every kind has an audience and a stock sentence of the bell type', () => {
        for (const kind of Object.keys(EVIDENCE_REQUEST_AUDIENCE) as Array<keyof typeof EVIDENCE_REQUEST_AUDIENCE>) {
            expect(STOCK_NOTIFICATIONS[kind].type).toBe('EVIDENCE_REQUEST_UPDATE');
        }
        expect(Object.values(EVIDENCE_REQUEST_DUE_KIND).sort()).toEqual([
            'EVIDENCE_REQUEST_DUE_DAY',
            'EVIDENCE_REQUEST_DUE_TODAY',
            'EVIDENCE_REQUEST_DUE_WEEK',
        ]);
    });
});

describe('dedupe keys and the label', () => {
    it('a step key names the act; a due key names the window and the local day', () => {
        const at = new Date('2026-12-10T09:30:00.000Z');
        expect(buildEvidenceRequestStepDedupeKey('t1', 'EVIDENCE_REQUEST_RETURNED', 'r1', 'u1', at)).toBe(
            't1:EVIDENCE_REQUEST_RETURNED:r1:u1:2026-12-10T09:30:00.000Z',
        );
        // 23:30 UTC is already the next day in Sofia.
        expect(buildEvidenceRequestDueDedupeKey('t1', 'day', 'r1', 'u1', new Date('2026-12-10T23:30:00Z'), 'Europe/Sofia')).toBe(
            't1:EVIDENCE_REQUEST_DUE:day:r1:u1:2026-12-11',
        );
    });

    it('the label is the number and the title', () => {
        expect(evidenceRequestBellLabel({ number: 3, title: 'Leaver list' })).toBe('R-3 "Leaver list"');
    });
});

describe('writing the rows', () => {
    beforeEach(() => jest.mocked(publishNotificationEvent).mockClear());

    function fakeDb(count: number, inserted: Array<{ id: string; dedupeKey: string }>, clients: string[] = []) {
        return {
            notification: {
                createMany: jest.fn(async () => ({ count })),
                findMany: jest.fn(async () => inserted.map((r) => ({ ...r, createdAt: new Date('2026-12-10T09:00:00Z') }))),
            },
            // Which recipients are Clients, whose links go to the client area (3e).
            tenantMembership: { findMany: jest.fn(async () => clients.map((userId) => ({ userId }))) },
        };
    }

    it('writes one row per recipient with skipDuplicates and publishes only what was inserted', async () => {
        const db = fakeDb(1, [{ id: 'n1', dedupeKey: 'k:u1' }]);
        const out = await createEvidenceRequestNotifications(
            db as never,
            'EVIDENCE_REQUEST_SUBMITTED',
            { tenantId: 't1', tenantSlug: 'acme', requestId: 'r1', number: 3, title: 'Leaver list' },
            ['u1', 'u2'],
            (userId) => `k:${userId}`,
        );
        expect(out.created).toBe(1);
        const call = db.notification.createMany.mock.calls[0] as unknown as [{ data: Array<Record<string, unknown>>; skipDuplicates: boolean }];
        expect(call[0].skipDuplicates).toBe(true);
        expect(call[0].data).toHaveLength(2);
        expect(call[0].data[0]).toMatchObject({
            type: 'EVIDENCE_REQUEST_UPDATE',
            title: 'Evidence submitted',
            message: 'R-3 "Leaver list" was submitted for your review.',
            linkUrl: '/t/acme/audits/requests/r1',
            dedupeKey: 'k:u1',
        });
        expect(publishNotificationEvent).toHaveBeenCalledTimes(1);
        expect(jest.mocked(publishNotificationEvent).mock.calls[0][1]).toBe('u1');
    });

    it.each([
        ['EVIDENCE_REQUEST_OPENED', '/t/acme/client/requests/r1'],
        ['EVIDENCE_REQUEST_ACCEPTED', '/t/acme/client/requests/r1'],
        // The request a Client may no longer read answers "not found" to it.
        ['EVIDENCE_REQUEST_CANCELLED', '/t/acme/client'],
    ] as const)('%s links a Client to %s, and an auditor to the request', async (kind, clientLink) => {
        const db = fakeDb(0, [], ['client']);
        await createEvidenceRequestNotifications(
            db as never,
            kind,
            { tenantId: 't1', tenantSlug: 'acme', requestId: 'r1', number: 3, title: 'Leaver list' },
            ['auditor', 'client'],
            (userId) => `k:${userId}`,
        );
        const call = db.notification.createMany.mock.calls[0] as unknown as [{ data: Array<{ userId: string; linkUrl: string }> }];
        expect(call[0].data.map((r) => [r.userId, r.linkUrl])).toEqual([
            ['auditor', '/t/acme/audits/requests/r1'],
            ['client', clientLink],
        ]);
    });

    it('nobody to ring writes nothing', async () => {
        const db = fakeDb(0, []);
        expect(
            await createEvidenceRequestNotifications(
                db as never,
                'EVIDENCE_REQUEST_OPENED',
                { tenantId: 't1', tenantSlug: 'acme', requestId: 'r1', number: 1, title: 'x' },
                [],
                (u) => u,
            ),
        ).toEqual({ created: 0 });
        expect(db.notification.createMany).not.toHaveBeenCalled();
    });
});
