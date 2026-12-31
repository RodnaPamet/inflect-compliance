/**
 * Vendor continuous-monitoring (integration) — the posture-change → action
 * contract against a real DB with RLS live:
 *   - an EXPIRED parsed attestation flips the assessment stale
 *     (vendor.nextReviewAt → now) + records the timeline + triggers
 *     reassessment;
 *   - a NEW breach signal records the timeline + (opt-in) materialises an
 *     idempotent vendor Finding + notifies the owner;
 *   - re-running the monitor is idempotent (no duplicate events / findings /
 *     notifications).
 */
import * as dotenv from 'dotenv';
import path from 'node:path';

dotenv.config({ path: path.resolve(__dirname, '../../.env.test') });

import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient } from '../helpers/db';
import type { PrismaClient } from '@prisma/client';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';
import { getPermissionsForRole } from '@/lib/permissions';
import type { RequestContext } from '@/app-layer/types';
import {
    runVendorMonitor,
    updateVendorMonitor,
    getVendorPosture,
    VENDOR_BREACH_KIND,
    VENDOR_ATTESTATION_EXPIRED_KIND,
    VENDOR_REPORT_COVERAGE_GAP_KIND,
} from '@/app-layer/usecases/vendor-monitoring';
import type { BreachSignal } from '@/app-layer/services/vendor-monitoring/types';

jest.setTimeout(30_000);
const describeFn = DB_AVAILABLE ? describe : describe.skip;

function ctxFor(tenantId: string, userId: string): RequestContext {
    return {
        requestId: `vmon-${Date.now()}`,
        userId,
        tenantId,
        role: 'ADMIN',
        permissions: { canRead: true, canWrite: true, canAdmin: true, canAudit: true, canExport: true },
        appPermissions: getPermissionsForRole('ADMIN'),
    };
}

const NOW = new Date('2026-07-01T00:00:00.000Z');
const breachSig: BreachSignal = {
    source: 'stub',
    breached: true,
    latestBreachAt: '2026-06-15',
    breaches: [{ name: 'Acme exposure', date: '2026-06-15' }],
};
const cleanTls = { source: 'stub', outcome: 'GRADED' as const, grade: 'A', checkedAt: NOW.toISOString(), presentHeaders: [], missingHeaders: [] };

describeFn('vendor continuous-monitoring (integration)', () => {
    let prisma: PrismaClient;
    let tenantId: string;
    let tenantSlug: string;
    let userId: string;
    let ctx: RequestContext;
    let vendorId: string;

    beforeAll(async () => {
        prisma = prismaTestClient();
        await prisma.$connect();
        const suffix = `vmon-${Date.now()}`;
        const tenant = await createTenantWithDek({ name: 'VMon Co', slug: suffix });
        tenantId = tenant.id;
        tenantSlug = tenant.slug;
        const user = await prisma.user.create({ data: { email: `u-${suffix}@example.com`, name: 'Owner' } });
        userId = user.id;
        ctx = ctxFor(tenantId, userId);
        vendorId = (
            await prisma.vendor.create({
                data: { tenantId, name: `Acme ${suffix}`, domain: 'acme.example', ownerUserId: userId },
            })
        ).id;
        // A SOC 2 whose period has already ended → an expired attestation.
        await prisma.vendorDocExtraction.create({
            data: {
                tenantId, vendorId,
                documentId: (await prisma.vendorDocument.create({ data: { tenantId, vendorId, type: 'SOC2', uploadedByUserId: userId } })).id,
                status: 'EXTRACTED', reportType: 'SOC2_TYPE2',
                auditPeriodEnd: new Date('2026-05-01T00:00:00.000Z'),
                createdByUserId: userId,
            },
        });
        // Opt into findings so the breach/attestation escalation materialises.
        await updateVendorMonitor(ctx, vendorId, { materializeFindings: true });
    });

    afterAll(async () => {
        try {
            // Guarded: on a failed `beforeAll` this bare `let` is still
            // undefined, and Prisma DROPS an undefined filter value rather
            // than rejecting it, so the unguarded form is an unpredicated
            // DELETE — see the teardown note in ./db-helper.ts.
            if (tenantId) {
                await prisma.vendorPostureEvent.deleteMany({ where: { tenantId } });
                await prisma.vendorMonitor.deleteMany({ where: { tenantId } });
            }
        } catch { /* best-effort */ }
    });

    it('expired attestation flips the assessment stale + triggers reassessment + records timeline', async () => {
        const res = await runVendorMonitor(ctx, { vendorId, now: NOW, breachSignal: { source: 'stub', breached: false, breaches: [] }, tlsSignal: cleanTls });
        expect(res.ran).toBe(true);
        expect(res.attestationStatus).toBe('EXPIRED');
        expect(res.reassessmentTriggered).toBe(true);

        // Vendor flipped into reassessment-due (nextReviewAt === now).
        const vendor = await prisma.vendor.findFirst({ where: { id: vendorId } });
        expect(vendor!.nextReviewAt?.getTime()).toBe(NOW.getTime());

        // Timeline carries the attestation + reassessment events.
        const { events } = await getVendorPosture(ctx, vendorId);
        const types = events.map((e) => e.eventType);
        expect(types).toContain('ATTESTATION_EXPIRED');
        expect(types).toContain('REASSESSMENT_TRIGGERED');

        // Opt-in finding materialised with the vendor provenance tag.
        const finding = await prisma.finding.findFirst({ where: { tenantId, sourceKind: VENDOR_ATTESTATION_EXPIRED_KIND } });
        expect(finding).not.toBeNull();
    });

    it('a new breach records the timeline + materialises an idempotent finding + notifies the owner', async () => {
        const res = await runVendorMonitor(ctx, { vendorId, now: NOW, breachSignal: breachSig, tlsSignal: cleanTls });
        expect(res.breachDetected).toBe(true);

        const { events } = await getVendorPosture(ctx, vendorId);
        expect(events.map((e) => e.eventType)).toContain('BREACH_DETECTED');

        const breachFindings = await prisma.finding.count({ where: { tenantId, sourceKind: VENDOR_BREACH_KIND } });
        expect(breachFindings).toBe(1);

        const notifs = await prisma.notification.count({ where: { tenantId, userId, type: 'VENDOR_POSTURE_ALERT' } });
        expect(notifs).toBeGreaterThan(0);

        // Inside the workspace (#4128). `ctx` carries no slug, like the sweep's
        // system context, so this also covers the slug lookup.
        const alert = await prisma.notification.findFirst({ where: { tenantId, userId, type: 'VENDOR_POSTURE_ALERT' } });
        expect(alert?.linkUrl).toBe(`/t/${tenantSlug}/vendors/${vendorId}`);
    });

    it('re-running the monitor is idempotent (no duplicate events / findings / notifications)', async () => {
        const eventsBefore = await prisma.vendorPostureEvent.count({ where: { tenantId } });
        const findingsBefore = await prisma.finding.count({ where: { tenantId, sourceKind: { in: [VENDOR_BREACH_KIND, VENDOR_ATTESTATION_EXPIRED_KIND] } } });
        const notifsBefore = await prisma.notification.count({ where: { tenantId, type: 'VENDOR_POSTURE_ALERT' } });

        await runVendorMonitor(ctx, { vendorId, now: NOW, breachSignal: breachSig, tlsSignal: cleanTls });

        expect(await prisma.vendorPostureEvent.count({ where: { tenantId } })).toBe(eventsBefore);
        expect(await prisma.finding.count({ where: { tenantId, sourceKind: { in: [VENDOR_BREACH_KIND, VENDOR_ATTESTATION_EXPIRED_KIND] } } })).toBe(findingsBefore);
        expect(await prisma.notification.count({ where: { tenantId, type: 'VENDOR_POSTURE_ALERT' } })).toBe(notifsBefore);
    });

    it('a refused TLS fetch keeps the grade, records the refusal and marks the grade stale', async () => {
        const graded = await prisma.vendorMonitor.findFirst({ where: { tenantId, vendorId } });
        expect(graded).toMatchObject({ tlsGrade: 'A', tlsCheckedAt: NOW, tlsFetchOutcome: 'GRADED' });
        const tlsEventsBefore = await prisma.vendorPostureEvent.count({ where: { tenantId, eventType: 'TLS_GRADE' } });

        const refusedAt = '2026-07-02T02:00:00.000Z';
        const refused = { source: 'header-grade', outcome: 'REFUSED' as const, refusalReason: 'ROBOTS' as const, grade: null, checkedAt: refusedAt, presentHeaders: [], missingHeaders: [] };
        const res = await runVendorMonitor(ctx, { vendorId, now: new Date(refusedAt), breachSignal: breachSig, tlsSignal: refused });
        expect(res.tlsGrade).toBe('A');

        const after = await prisma.vendorMonitor.findFirst({ where: { tenantId, vendorId } });
        expect(after).toMatchObject({
            tlsGrade: 'A',
            tlsCheckedAt: NOW,
            tlsFetchOutcome: 'REFUSED',
            tlsFetchOutcomeAt: new Date(refusedAt),
            tlsRefusalReason: 'ROBOTS',
        });
        expect((await getVendorPosture(ctx, vendorId)).tlsGradeStale).toBe(true);
        expect(await prisma.vendorPostureEvent.count({ where: { tenantId, eventType: 'TLS_GRADE' } })).toBe(tlsEventsBefore);

        // The next fetch that grades clears it.
        await runVendorMonitor(ctx, { vendorId, now: NOW, breachSignal: breachSig, tlsSignal: cleanTls });
        const cleared = await getVendorPosture(ctx, vendorId);
        expect(cleared.tlsGradeStale).toBe(false);
        expect(cleared.monitor?.tlsRefusalReason).toBeNull();
    });

    it('stores only a refusal reason the monitor can state', async () => {
        await expect(
            prisma.vendorMonitor.updateMany({ where: { tenantId, vendorId }, data: { tlsRefusalReason: 'BECAUSE' } }),
        ).rejects.toThrow(/VendorMonitor_tlsRefusalReason_known/);
    });

    it('disabling the monitor short-circuits the run', async () => {
        await updateVendorMonitor(ctx, vendorId, { enabled: false });
        const res = await runVendorMonitor(ctx, { vendorId, now: NOW, breachSignal: breachSig, tlsSignal: cleanTls });
        expect(res.ran).toBe(false);
        await updateVendorMonitor(ctx, vendorId, { enabled: true });
    });
});

/**
 * Report coverage (#6017, ISA 402): the workspace's financial year end against
 * a vendor's SOC 1 Type 2 period. A gap records one timeline event and, with
 * findings on, one finding per vendor per year; a re-run adds nothing; a
 * bridge letter that closes the gap is a new event, never a second finding.
 * The Tenant CHECK holds the year-end rule below the usecase.
 */
describeFn('vendor report coverage (integration)', () => {
    let prisma: PrismaClient;
    let tenantId: string;
    let userId: string;
    let ctx: RequestContext;
    let vendorId: string;
    // Year end 31 December, judged on 15 March 2026: the year is 2025.
    const RUN_AT = new Date('2026-03-15T09:00:00.000Z');
    const quiet = { source: 'stub', breached: false, breaches: [] };

    beforeAll(async () => {
        prisma = prismaTestClient();
        await prisma.$connect();
        const suffix = `vcov-${Date.now()}`;
        const tenant = await createTenantWithDek({ name: 'VCov Co', slug: suffix });
        tenantId = tenant.id;
        const user = await prisma.user.create({ data: { email: `u-${suffix}@example.com`, name: 'Owner' } });
        userId = user.id;
        ctx = ctxFor(tenantId, userId);
        vendorId = (
            await prisma.vendor.create({ data: { tenantId, name: `Payroll ${suffix}`, ownerUserId: userId } })
        ).id;
        await updateVendorMonitor(ctx, vendorId, { materializeFindings: true, checkTls: false });
    });

    afterAll(async () => {
        try {
            if (tenantId) {
                await prisma.vendorPostureEvent.deleteMany({ where: { tenantId } });
                await prisma.vendorMonitor.deleteMany({ where: { tenantId } });
            }
        } catch { /* best-effort */ }
    });

    it('with no year end set the gap is not measured and nothing is raised', async () => {
        await prisma.vendorDocument.create({
            data: {
                tenantId, vendorId, type: 'SOC1_TYPE2', uploadedByUserId: userId,
                validFrom: new Date('2024-10-01T00:00:00.000Z'), validTo: new Date('2025-09-30T00:00:00.000Z'),
            },
        });
        const res = await runVendorMonitor(ctx, { vendorId, now: RUN_AT, breachSignal: quiet });
        expect(res.reportCoverage).toBe('NOT_MEASURED');
        expect(await prisma.finding.count({ where: { tenantId, sourceKind: VENDOR_REPORT_COVERAGE_GAP_KIND } })).toBe(0);
        expect((await getVendorPosture(ctx, vendorId)).reportCoverage.grade).toBe('NOT_MEASURED');
    });

    it('a gap records a MEDIUM event and one finding, and a re-run adds nothing', async () => {
        await prisma.tenant.update({ where: { id: tenantId }, data: { financialYearEndMonth: 12, financialYearEndDay: 31 } });
        const res = await runVendorMonitor(ctx, { vendorId, now: RUN_AT, breachSignal: quiet });
        expect(res.reportCoverage).toBe('GAP');
        // A coverage gap neither flips the vendor into reassessment nor notifies.
        expect(res.reassessmentTriggered).toBe(false);
        expect(res.notified).toBe(0);

        const events = await prisma.vendorPostureEvent.findMany({ where: { tenantId, eventType: 'REPORT_COVERAGE_GAP' } });
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({ severity: 'MEDIUM' });
        expect(events[0].detailsJson).toMatchObject({ grade: 'GAP', yearEnd: '2025-12-31', coveredUntil: '2025-09-30', gapDays: 92 });

        const finding = await prisma.finding.findFirst({ where: { tenantId, sourceKind: VENDOR_REPORT_COVERAGE_GAP_KIND } });
        expect(finding).toMatchObject({ severity: 'MEDIUM', sourceRef: `report-coverage:${vendorId}:2025-12-31` });

        await runVendorMonitor(ctx, { vendorId, now: RUN_AT, breachSignal: quiet });
        expect(await prisma.vendorPostureEvent.count({ where: { tenantId, eventType: 'REPORT_COVERAGE_GAP' } })).toBe(1);
        expect(await prisma.finding.count({ where: { tenantId, sourceKind: VENDOR_REPORT_COVERAGE_GAP_KIND } })).toBe(1);

        // Read at the run's own date: on the real clock another financial year
        // is complete from 31 December 2026, and this report is not about it.
        const view = (await getVendorPosture(ctx, vendorId, RUN_AT)).reportCoverage;
        expect(view).toMatchObject({ grade: 'GAP', coveredUntil: '2025-09-30', yearEnd: '2025-12-31' });
    });

    it('a bridge letter to the year end covers it, and raises nothing new', async () => {
        await prisma.vendorDocument.create({
            data: {
                tenantId, vendorId, type: 'BRIDGE_LETTER', uploadedByUserId: userId,
                validFrom: new Date('2025-10-01T00:00:00.000Z'), validTo: new Date('2025-12-31T00:00:00.000Z'),
            },
        });
        const res = await runVendorMonitor(ctx, { vendorId, now: RUN_AT, breachSignal: quiet });
        expect(res.reportCoverage).toBe('COVERED');
        expect(await prisma.vendorPostureEvent.count({ where: { tenantId, eventType: 'REPORT_COVERAGE_GAP' } })).toBe(1);
        expect(await prisma.finding.count({ where: { tenantId, sourceKind: VENDOR_REPORT_COVERAGE_GAP_KIND } })).toBe(1);
    });

    it.each([
        ['month 13', { financialYearEndMonth: 13, financialYearEndDay: 1 }],
        ['31 April', { financialYearEndMonth: 4, financialYearEndDay: 31 }],
        ['29 February', { financialYearEndMonth: 2, financialYearEndDay: 29 }],
        ['a month without a day', { financialYearEndMonth: 6, financialYearEndDay: null }],
    ])('the database refuses %s', async (_label, data) => {
        await expect(prisma.tenant.update({ where: { id: tenantId }, data })).rejects.toThrow(
            /Tenant_financial_year_end_valid/,
        );
    });
});
