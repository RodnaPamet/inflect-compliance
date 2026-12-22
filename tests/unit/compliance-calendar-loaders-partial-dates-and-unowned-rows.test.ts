/**
 * The calendar's per-source loaders over rows that carry only one of their
 * dates, a date outside the window, or no owner: which events each row
 * yields, how a cycle with one bound is drawn, and that an unowned row has no
 * owner rather than a null one.
 */
import {
    loadAuditCycleEvents,
    loadEvidenceEvents,
    loadRiskEvents,
    loadTestPlanEvents,
    loadVendorDocumentEvents,
    loadVendorEvents,
} from '@/app-layer/usecases/compliance-calendar/loaders-core';
import type { PrismaTx } from '@/lib/db-context';
import { makeRequestContext } from '../helpers/make-context';

const ctx = makeRequestContext('ADMIN', { tenantSlug: 'acme' });
const NOW = new Date('2026-06-15T12:00:00Z');
const range = { from: new Date('2026-06-01T00:00:00Z'), to: new Date('2026-07-31T23:59:59Z') };
const PAST_IN_RANGE = new Date('2026-06-03T10:00:00Z');
const FUTURE_IN_RANGE = new Date('2026-07-20T10:00:00Z');
const BEFORE_RANGE = new Date('2026-05-01T10:00:00Z');
const AFTER_RANGE = new Date('2026-09-01T10:00:00Z');

function dbWith(model: string, ...pages: unknown[][]): { db: PrismaTx; findMany: jest.Mock } {
    const findMany = jest.fn();
    for (const page of pages) findMany.mockResolvedValueOnce(page);
    findMany.mockResolvedValue([]);
    return { db: { [model]: { findMany } } as unknown as PrismaTx, findMany };
}

describe('loadEvidenceEvents', () => {
    it('counts a reviewed item as done only while its next review lies ahead', async () => {
        const { db } = dbWith('evidence', [
            { id: 'e1', title: 'Firewall export', nextReviewDate: PAST_IN_RANGE, status: 'APPROVED', ownerUserId: null },
            { id: 'e2', title: 'Access list', nextReviewDate: FUTURE_IN_RANGE, status: 'APPROVED', ownerUserId: 'user-maria' },
        ]);
        const out = await loadEvidenceEvents(db, ctx, range, NOW, 2);
        expect(out.capped).toBe(true);
        expect(out.events.map((e) => [e.entityId, e.status, e.ownerUserId])).toEqual([
            ['e1', 'overdue', undefined],
            ['e2', 'done', 'user-maria'],
        ]);
        expect(out.events[0]).not.toHaveProperty('ownerUserId', null);
        expect(out.events[0].href).toBe('/t/acme/evidence?ev=e1');
    });
});

describe('loadVendorEvents', () => {
    it('emits only the dates of a vendor that fall inside the window', async () => {
        const { db } = dbWith(
            'vendor',
            [{ id: 'v1', name: 'Petar Hosting', nextReviewAt: FUTURE_IN_RANGE, contractRenewalAt: AFTER_RANGE, status: 'ACTIVE', ownerUserId: null }],
            [{ id: 'v2', name: 'Elena Cloud', nextReviewAt: null, contractRenewalAt: FUTURE_IN_RANGE, status: 'OFFBOARDED', ownerUserId: null }],
        );
        const out = await loadVendorEvents(db, ctx, range, NOW, 10);
        expect(out.capped).toBe(false);
        expect(out.events.map((e) => [e.id, e.status, e.ownerUserId])).toEqual([
            ['VENDOR:v1:vendor-review', 'scheduled', undefined],
            ['VENDOR:v2:vendor-renewal', 'done', undefined],
        ]);
        expect(out.events[1].href).toBe('/t/acme/vendors/v2?tab=overview#vendor-contract-renewal');
    });
});

describe('loadVendorDocumentEvents', () => {
    it('gives a document of an unowned vendor no owner', async () => {
        const { db } = dbWith('vendorDocument', [
            { id: 'd1', type: 'SOC2', validTo: FUTURE_IN_RANGE, vendorId: 'v1', vendor: { name: 'Petar Hosting', ownerUserId: null } },
        ]);
        const out = await loadVendorDocumentEvents(db, ctx, range, NOW, 10);
        expect(out.events).toHaveLength(1);
        expect(out.events[0]).toMatchObject({ title: 'SOC2 expires: Petar Hosting', href: '/t/acme/vendors/v1?tab=documents' });
        expect(out.events[0].ownerUserId).toBeUndefined();
    });
});

describe('loadAuditCycleEvents', () => {
    it('draws a cycle with one bound as a single date, and drops a cycle with none', async () => {
        const { db } = dbWith(
            'auditCycle',
            [{ id: 'c1', name: 'Start only', frameworkKey: 'ISO27001', periodStartAt: FUTURE_IN_RANGE, periodEndAt: null, status: 'PLANNED', createdByUserId: 'user-georgi' }],
            [{ id: 'c2', name: 'End only', frameworkKey: 'NIS2', periodStartAt: null, periodEndAt: PAST_IN_RANGE, status: 'IN_PROGRESS', createdByUserId: 'user-georgi' }],
            [{ id: 'c3', name: 'No bounds', frameworkKey: 'NIS2', periodStartAt: null, periodEndAt: null, status: 'PLANNED', createdByUserId: 'user-georgi' }],
        );
        const out = await loadAuditCycleEvents(db, ctx, range, NOW, 10);
        expect(out.events.map((e) => e.entityId)).toEqual(['c1', 'c2']);
        const [startOnly, endOnly] = out.events;
        expect(startOnly).toMatchObject({ date: FUTURE_IN_RANGE.toISOString(), status: 'scheduled', detail: 'ISO27001' });
        expect(startOnly.end).toBeUndefined();
        expect(endOnly).toMatchObject({ date: PAST_IN_RANGE.toISOString(), status: 'overdue' });
        expect(endOnly.end).toBeUndefined();
    });
});

describe('loadTestPlanEvents', () => {
    it('emits a plan at its earliest clock, and skips one already due before the window', async () => {
        const { db } = dbWith(
            'controlTestPlan',
            [{ id: 'p1', name: 'Quarterly restore', nextDueAt: FUTURE_IN_RANGE, nextRunAt: null, controlId: 'ctl-1', ownerUserId: null, control: { name: 'Backups' } }],
            [{ id: 'p2', name: 'Cron scan', nextDueAt: BEFORE_RANGE, nextRunAt: PAST_IN_RANGE, controlId: 'ctl-2', ownerUserId: 'user-elena', control: { name: 'Scanning' } }],
        );
        const out = await loadTestPlanEvents(db, ctx, range, NOW, 10);
        expect(out.events).toHaveLength(1);
        expect(out.events[0]).toMatchObject({
            id: 'CONTROL_TEST_PLAN:p1:control-test-due',
            date: FUTURE_IN_RANGE.toISOString(),
            href: '/t/acme/controls/ctl-1/tests/p1',
            detail: 'Backups',
        });
        expect(out.events[0].ownerUserId).toBeUndefined();
    });
});

describe('loadRiskEvents', () => {
    it('emits only the mitigation target of a risk with no review date, unowned', async () => {
        const { db } = dbWith(
            'risk',
            [],
            [{ id: 'r1', title: 'Supplier outage', nextReviewAt: null, targetDate: FUTURE_IN_RANGE, status: 'OPEN', ownerUserId: null }],
        );
        const out = await loadRiskEvents(db, ctx, range, NOW, 10);
        expect(out.events).toHaveLength(1);
        expect(out.events[0]).toMatchObject({ id: 'RISK:r1:risk-target', href: '/t/acme/risks/r1?tab=assessment', status: 'scheduled' });
        expect(out.events[0].ownerUserId).toBeUndefined();
    });

    it('drops a review date outside the window', async () => {
        const { db } = dbWith(
            'risk',
            [],
            [{ id: 'r2', title: 'Late review', nextReviewAt: AFTER_RANGE, targetDate: PAST_IN_RANGE, status: 'OPEN', ownerUserId: 'user-petar' }],
        );
        const out = await loadRiskEvents(db, ctx, range, NOW, 10);
        expect(out.events.map((e) => e.type)).toEqual(['risk-target']);
    });
});
