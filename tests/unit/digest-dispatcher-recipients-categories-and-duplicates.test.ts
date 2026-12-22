/**
 * Digest dispatch: who a digest reaches and how the outbox's answer is read.
 * Pins that a member without an address is unroutable, that a tenant with
 * both owned and unowned items is counted once, that each digest category
 * renders, and that a duplicate (P2002 or a "Unique constraint" message) is
 * skipped while any other outbox failure is thrown.
 */

const mockLogger = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
    fatal: jest.fn(),
    child: jest.fn().mockReturnThis(),
};
const mockOutboxCreate = jest.fn();
const mockMembershipFindMany = jest.fn();
const mockTenantFindMany = jest.fn();
const mockTenantFindUnique = jest.fn();
const mockSettingsFindUnique = jest.fn();

jest.mock('@/lib/observability/logger', () => ({ logger: mockLogger }));

jest.mock('@/lib/prisma', () => ({
    prisma: {
        tenantMembership: { findMany: (...a: unknown[]) => mockMembershipFindMany(...a) },
        tenant: {
            findMany: (...a: unknown[]) => mockTenantFindMany(...a),
            findUnique: (...a: unknown[]) => mockTenantFindUnique(...a),
        },
        notificationOutbox: { create: (...a: unknown[]) => mockOutboxCreate(...a) },
        tenantNotificationSettings: { findUnique: (...a: unknown[]) => mockSettingsFindUnique(...a) },
    },
}));

import type { DueItem } from '../../src/app-layer/jobs/types';
import {
    buildDigestDedupeKey,
    dispatchDigest,
} from '../../src/app-layer/notifications/digest-dispatcher';

function ownedItem(overrides: Partial<DueItem> = {}): DueItem {
    return {
        entityType: 'CONTROL',
        entityId: 'ctrl-1',
        tenantId: 'tenant-a',
        name: 'Firewall review',
        reason: 'Testing overdue by 2 day(s)',
        urgency: 'OVERDUE',
        dueDate: '2026-12-01T00:00:00Z',
        daysRemaining: -2,
        ownerUserId: 'user-petar',
        ...overrides,
    };
}

function unownedItem(overrides: Partial<DueItem> = {}): DueItem {
    const item = ownedItem({ entityId: 'ctrl-2', name: 'Backup test', ...overrides });
    delete item.ownerUserId;
    return item;
}

const NOW = new Date('2026-12-21T09:00:00Z');

beforeEach(() => {
    jest.clearAllMocks();
    mockTenantFindMany.mockImplementation((args: { where: { id: { in: string[] } } }) =>
        Promise.resolve(args.where.id.in.map(id => ({ id, slug: `slug-${id}` }))),
    );
    mockTenantFindUnique.mockResolvedValue(null);
    mockSettingsFindUnique.mockResolvedValue(null);
    mockOutboxCreate.mockResolvedValue({ id: 'outbox-1' });
});

afterEach(() => {
    jest.useRealTimers();
});

describe('buildDigestDedupeKey', () => {
    test('defaults to today and the owned scope', () => {
        jest.useFakeTimers({ now: new Date('2026-03-04T23:00:00Z') });
        expect(buildDigestDedupeKey('tenant-a', 'DEADLINE_DIGEST', 'maria@example.com')).toBe(
            'tenant-a:DEADLINE_DIGEST:maria@example.com:digest:2026-03-04',
        );
    });
});

describe('dispatchDigest recipients', () => {
    test('an active member with no email address is counted unroutable', async () => {
        mockMembershipFindMany.mockResolvedValueOnce([
            { tenantId: 'tenant-a', user: { id: 'user-petar', email: '', name: 'Petar' } },
        ]);

        const result = await dispatchDigest({ category: 'DEADLINE_DIGEST', items: [ownedItem()], now: NOW });

        expect(result.unroutable).toBe(1);
        expect(result.enqueued).toBe(0);
        expect(mockOutboxCreate).not.toHaveBeenCalled();
        expect(mockLogger.info).toHaveBeenCalledWith(
            'digest recipients dropped — no active membership',
            expect.objectContaining({ requested: 1, resolved: 0, dropped: 1 }),
        );
    });

    test('a recipient with no name is addressed by the local part of the email', async () => {
        mockMembershipFindMany.mockResolvedValueOnce([
            { tenantId: 'tenant-a', user: { id: 'user-petar', email: 'petar@example.com', name: null } },
        ]);

        await dispatchDigest({ category: 'DEADLINE_DIGEST', items: [ownedItem()], now: NOW });

        expect(mockOutboxCreate).toHaveBeenCalledTimes(1);
        const data = mockOutboxCreate.mock.calls[0][0].data;
        expect(data.toEmail).toBe('petar@example.com');
        expect(data.bodyText).toContain('petar');
        expect(data.dedupeKey).toBe('tenant-a:DEADLINE_DIGEST:petar@example.com:digest:2026-12-21');
    });

    test('owned and unowned items of one tenant are tallied into one tenant entry', async () => {
        mockMembershipFindMany
            .mockResolvedValueOnce([
                { tenantId: 'tenant-a', user: { id: 'user-petar', email: 'petar@example.com', name: 'Petar' } },
            ])
            .mockResolvedValueOnce([
                { user: { id: 'user-maria', email: 'maria@example.com', name: null } },
                { user: { id: 'user-elena', email: '', name: 'Elena' } },
            ]);

        const result = await dispatchDigest({
            category: 'DEADLINE_DIGEST',
            items: [ownedItem(), unownedItem(), unownedItem({ entityId: 'ctrl-3' })],
            now: NOW,
        });

        expect(result.enqueued).toBe(2);
        expect(result.tenants['tenant-a']).toEqual({ enqueued: 2, skipped: 0 });
        const keys = mockOutboxCreate.mock.calls.map(c => c[0].data.dedupeKey);
        expect(keys).toEqual([
            'tenant-a:DEADLINE_DIGEST:petar@example.com:digest:2026-12-21',
            'tenant-a:DEADLINE_DIGEST:maria@example.com:unowned:2026-12-21',
        ]);
    });
});

describe('dispatchDigest categories', () => {
    test.each(['EVIDENCE_EXPIRY_DIGEST', 'VENDOR_RENEWAL_DIGEST'] as const)(
        '%s renders and enqueues an email of that type',
        async category => {
            mockMembershipFindMany.mockResolvedValueOnce([
                { tenantId: 'tenant-a', user: { id: 'user-petar', email: 'petar@example.com', name: 'Petar' } },
            ]);

            const result = await dispatchDigest({ category, items: [ownedItem()], now: NOW });

            expect(result.enqueued).toBe(1);
            const data = mockOutboxCreate.mock.calls[0][0].data;
            expect(data.type).toBe(category);
            expect(data.subject.length).toBeGreaterThan(0);
            expect(data.bodyHtml).toContain('Firewall review');
        },
    );
});

describe('dispatchDigest outbox failures', () => {
    function oneRecipient() {
        mockMembershipFindMany.mockResolvedValueOnce([
            { tenantId: 'tenant-a', user: { id: 'user-petar', email: 'petar@example.com', name: 'Petar' } },
        ]);
    }

    test('a P2002 code is a duplicate and is skipped', async () => {
        oneRecipient();
        mockOutboxCreate.mockRejectedValueOnce({ code: 'P2002' });

        const result = await dispatchDigest({ category: 'DEADLINE_DIGEST', items: [ownedItem()], now: NOW });

        expect(result.skipped).toBe(1);
        expect(result.tenants['tenant-a']).toEqual({ enqueued: 0, skipped: 1 });
        expect(mockLogger.debug).toHaveBeenCalledWith(
            'digest skipped — duplicate',
            expect.objectContaining({ dedupeKey: 'tenant-a:DEADLINE_DIGEST:petar@example.com:digest:2026-12-21' }),
        );
    });

    test('an error whose message names a unique constraint is skipped', async () => {
        oneRecipient();
        mockOutboxCreate.mockRejectedValueOnce(new Error('Unique constraint failed on dedupeKey'));

        const result = await dispatchDigest({ category: 'DEADLINE_DIGEST', items: [ownedItem()], now: NOW });

        expect(result.skipped).toBe(1);
        expect(result.enqueued).toBe(0);
    });

    test('a duplicate on the admin fallback is skipped for that admin', async () => {
        mockMembershipFindMany.mockResolvedValueOnce([
            { user: { id: 'user-maria', email: 'maria@example.com', name: 'Maria' } },
            { user: { id: 'user-georgi', email: 'georgi@example.com', name: 'Georgi' } },
        ]);
        mockOutboxCreate
            .mockRejectedValueOnce({ code: 'P2002' })
            .mockResolvedValueOnce({ id: 'outbox-2' });

        const result = await dispatchDigest({ category: 'DEADLINE_DIGEST', items: [unownedItem()], now: NOW });

        expect(result.tenants['tenant-a']).toEqual({ enqueued: 1, skipped: 1 });
    });

    test('any other failure is thrown', async () => {
        oneRecipient();
        mockOutboxCreate.mockRejectedValueOnce(new Error('connection lost'));

        await expect(
            dispatchDigest({ category: 'DEADLINE_DIGEST', items: [ownedItem()], now: NOW }),
        ).rejects.toThrow('connection lost');
    });

    test('a thrown non-object value is rethrown as is', async () => {
        oneRecipient();
        mockOutboxCreate.mockRejectedValueOnce('boom');

        await expect(
            dispatchDigest({ category: 'DEADLINE_DIGEST', items: [ownedItem()], now: NOW }),
        ).rejects.toBe('boom');
    });
});
