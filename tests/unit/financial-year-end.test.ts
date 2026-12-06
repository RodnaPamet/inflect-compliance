/**
 * The workspace financial year end (#6017, ISA 402): the date rule, the PUT
 * body, its one writer, and the route gate.
 */
jest.mock('@/lib/db-context', () => ({ runInTenantContext: jest.fn() }));
jest.mock('../../src/app-layer/events/audit', () => ({ logEvent: jest.fn() }));

import { getFinancialYearEnd, setFinancialYearEnd } from '@/app-layer/usecases/financial-year-end';
import { UpdateFinancialYearEndInput } from '@/app-layer/schemas/financial-year-end.schemas';
import {
    financialYearEndOf,
    financialYearStart,
    isValidFinancialYearEnd,
    latestCompletedYearEnd,
} from '@/lib/financial-year-end';
import { runInTenantContext } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { resolveRoutePermission } from '@/lib/security/route-permissions';
import { makeRequestContext } from '../helpers/make-context';

const mockRunInTx = runInTenantContext as jest.MockedFunction<typeof runInTenantContext>;
const mockLogEvent = logEvent as jest.MockedFunction<typeof logEvent>;

function withTenant(month: number | null, day: number | null) {
    const db = {
        tenant: {
            findUnique: jest.fn().mockResolvedValue({ financialYearEndMonth: month, financialYearEndDay: day }),
            update: jest.fn().mockResolvedValue({}),
        },
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    mockRunInTx.mockImplementation(async (_c: any, fn: any) => fn(db));
    return db;
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

beforeEach(() => jest.clearAllMocks());

describe('the date rule', () => {
    it('accepts a day that exists in that month every year, and nothing else', () => {
        expect(isValidFinancialYearEnd(12, 31)).toBe(true);
        expect(isValidFinancialYearEnd(2, 28)).toBe(true);
        expect(isValidFinancialYearEnd(2, 29)).toBe(false);
        expect(isValidFinancialYearEnd(4, 31)).toBe(false);
        expect(isValidFinancialYearEnd(13, 1)).toBe(false);
        expect(isValidFinancialYearEnd(0, 1)).toBe(false);
        expect(isValidFinancialYearEnd(6, 0)).toBe(false);
        expect(isValidFinancialYearEnd(6, 1.5)).toBe(false);
    });

    it('reads a half-set or invalid stored pair as not set', () => {
        expect(financialYearEndOf(6, 30)).toEqual({ month: 6, day: 30 });
        expect(financialYearEndOf(6, null)).toBeNull();
        expect(financialYearEndOf(null, 30)).toBeNull();
        expect(financialYearEndOf(2, 30)).toBeNull();
    });

    it('judges the last COMPLETED year: the year end itself counts as completed', () => {
        const dec = { month: 12, day: 31 };
        expect(iso(latestCompletedYearEnd(dec, new Date('2026-03-15T10:00:00Z')))).toBe('2025-12-31');
        expect(iso(latestCompletedYearEnd(dec, new Date('2026-12-31T23:59:00Z')))).toBe('2026-12-31');
        const jun = { month: 6, day: 30 };
        expect(iso(latestCompletedYearEnd(jun, new Date('2026-03-15T00:00:00Z')))).toBe('2025-06-30');
        expect(iso(latestCompletedYearEnd(jun, new Date('2026-07-01T00:00:00Z')))).toBe('2026-06-30');
    });

    it('starts the year the day after the previous year end', () => {
        expect(iso(financialYearStart(new Date('2025-12-31T00:00:00Z')))).toBe('2025-01-01');
        expect(iso(financialYearStart(new Date('2025-06-30T00:00:00Z')))).toBe('2024-07-01');
        // A 28 February year end: the year before ended 28 Feb 2024, so in a
        // leap year the next one starts on the 29th.
        expect(iso(financialYearStart(new Date('2025-02-28T00:00:00Z')))).toBe('2024-02-29');
        expect(iso(financialYearStart(new Date('2026-02-28T00:00:00Z')))).toBe('2025-03-01');
    });
});

describe('the PUT body', () => {
    it('takes both parts or neither, and only a day that always exists', () => {
        expect(UpdateFinancialYearEndInput.safeParse({ month: 12, day: 31 }).success).toBe(true);
        expect(UpdateFinancialYearEndInput.safeParse({ month: null, day: null }).success).toBe(true);
        expect(UpdateFinancialYearEndInput.safeParse({ month: 12, day: null }).success).toBe(false);
        expect(UpdateFinancialYearEndInput.safeParse({ month: null, day: 5 }).success).toBe(false);
        expect(UpdateFinancialYearEndInput.safeParse({ month: 2, day: 29 }).success).toBe(false);
        expect(UpdateFinancialYearEndInput.safeParse({ month: 13, day: 1 }).success).toBe(false);
        expect(UpdateFinancialYearEndInput.safeParse({ month: 12, day: 31, extra: 1 }).success).toBe(false);
    });
});

describe('setFinancialYearEnd', () => {
    it('an admin sets it, and the change is audited with both values', async () => {
        const db = withTenant(null, null);
        const ctx = makeRequestContext('ADMIN');
        await expect(setFinancialYearEnd(ctx, { month: 6, day: 30 })).resolves.toEqual({
            financialYearEnd: { month: 6, day: 30 },
        });
        expect(db.tenant.update).toHaveBeenCalledWith({
            where: { id: ctx.tenantId },
            data: { financialYearEndMonth: 6, financialYearEndDay: 30 },
        });
        expect(mockLogEvent).toHaveBeenCalledTimes(1);
        expect(mockLogEvent.mock.calls[0][2]).toMatchObject({
            action: 'FINANCIAL_YEAR_END_CHANGED',
            entityType: 'Tenant',
            entityId: ctx.tenantId,
            detailsJson: {
                category: 'entity_lifecycle',
                before: { financialYearEnd: null },
                after: { financialYearEnd: { month: 6, day: 30 } },
            },
        });
    });

    it('clearing it writes both columns null and is audited', async () => {
        const db = withTenant(12, 31);
        await setFinancialYearEnd(makeRequestContext('OWNER'), { month: null, day: null });
        expect(db.tenant.update).toHaveBeenCalledWith(
            expect.objectContaining({ data: { financialYearEndMonth: null, financialYearEndDay: null } }),
        );
        expect(mockLogEvent.mock.calls[0][2]).toMatchObject({
            detailsJson: { before: { financialYearEnd: { month: 12, day: 31 } }, after: { financialYearEnd: null } },
        });
    });

    it('saving the value already stored writes nothing and audits nothing', async () => {
        const db = withTenant(12, 31);
        await setFinancialYearEnd(makeRequestContext('ADMIN'), { month: 12, day: 31 });
        expect(db.tenant.update).not.toHaveBeenCalled();
        expect(mockLogEvent).not.toHaveBeenCalled();
    });

    it.each(['EDITOR', 'READER', 'AUDITOR'] as const)('refuses a %s before reading or writing anything', async (role) => {
        const db = withTenant(null, null);
        await expect(setFinancialYearEnd(makeRequestContext(role), { month: 12, day: 31 })).rejects.toThrow(
            /Admin or Owner/,
        );
        expect(mockRunInTx).not.toHaveBeenCalled();
        expect(db.tenant.update).not.toHaveBeenCalled();
    });

    it('refuses 29 February', async () => {
        withTenant(null, null);
        await expect(setFinancialYearEnd(makeRequestContext('ADMIN'), { month: 2, day: 29 })).rejects.toThrow();
        expect(mockLogEvent).not.toHaveBeenCalled();
    });
});

describe('getFinancialYearEnd', () => {
    it('reads the stored value for an admin, and null when unset', async () => {
        withTenant(3, 31);
        await expect(getFinancialYearEnd(makeRequestContext('ADMIN'))).resolves.toEqual({
            financialYearEnd: { month: 3, day: 31 },
        });
        withTenant(null, null);
        await expect(getFinancialYearEnd(makeRequestContext('ADMIN'))).resolves.toEqual({ financialYearEnd: null });
    });

    it('refuses a non-admin', async () => {
        withTenant(3, 31);
        await expect(getFinancialYearEnd(makeRequestContext('READER'))).rejects.toThrow(/Admin or Owner/);
    });
});

describe('the route', () => {
    it.each(['GET', 'PUT'])('%s is gated on admin.manage in the route map', (method) => {
        expect(resolveRoutePermission('/api/t/acme/admin/financial-year-end', method)?.permission).toBe('admin.manage');
    });
});
