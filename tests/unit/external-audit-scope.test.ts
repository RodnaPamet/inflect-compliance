/**
 * #6042 — the External auditor's scope core: the area assert and the
 * where-builders, over an authority built in the test (no database).
 */
const appended: Array<Record<string, unknown>> = [];
jest.mock('@/lib/audit', () => ({
    ...jest.requireActual('@/lib/audit'),
    appendAuditEntryOrQueue: jest.fn(async (entry: Record<string, unknown>) => {
        appended.push(entry);
    }),
}));

import {
    EXTERNAL_AUDIT_REFUSAL,
    MAX_VENDOR_SCOPE_CONTROLS,
    assertCanReadExternalAuditArea,
    externalAuditAssetWhere,
    externalAuditAuditWhere,
    externalAuditControlWhere,
    externalAuditEvidenceWhere,
    externalAuditFindingWhere,
    externalAuditPackWhere,
    externalAuditPolicyWhere,
    externalAuditRiskWhere,
    externalAuditTestPlanWhere,
    externalAuditTestRunWhere,
    externalAuditVendorWhere,
} from '@/app-layer/policies/external-audit-scope';
import { EXTERNAL_AUDIT_AREAS, type ExternalAuditAreaName } from '@/lib/external-audit/areas';
import {
    EMPTY_EXTERNAL_AUDIT_AUTHORITY,
    type ExternalAuditAuthority,
} from '@/lib/external-audit/authority';
import { makeRequestContext } from '../helpers/make-context';

const NOW = new Date('2026-12-02T12:00:00Z');
const LATER = new Date('2027-03-02T12:00:00Z');
const NOTHING = { id: { in: [] } };

function areas(
    granted: Partial<Record<ExternalAuditAreaName, { view: boolean; download: boolean }>>,
): ExternalAuditAuthority['areas'] {
    return Object.fromEntries(
        EXTERNAL_AUDIT_AREAS.map((a) => [a, granted[a] ?? { view: false, download: false }]),
    ) as ExternalAuditAuthority['areas'];
}

const ALL_VIEW = areas(Object.fromEntries(EXTERNAL_AUDIT_AREAS.map((a) => [a, { view: true, download: false }])));

function authority(over: Partial<ExternalAuditAuthority> = {}): ExternalAuditAuthority {
    return { grantId: 'g1', expiresAt: LATER, areas: ALL_VIEW, scope: { mode: 'WORKSPACE' }, ...over };
}

function ctxWith(a: ExternalAuditAuthority | undefined) {
    return makeRequestContext('EXTERNAL_AUDITOR', { tenantId: 't1', externalAudit: a });
}

const CYCLES = { mode: 'CYCLES' as const, cycleIds: ['c1', 'c2'], frameworkIds: ['f1'] };
const IN_SCOPE_CONTROLS = {
    tenantId: 't1',
    deletedAt: null,
    requirementLinks: { some: { requirement: { frameworkId: { in: ['f1'] } } } },
};

beforeEach(() => {
    appended.length = 0;
});

describe('assertCanReadExternalAuditArea', () => {
    async function refusal(a: ExternalAuditAuthority | undefined, area: ExternalAuditAreaName, mode: 'view' | 'download') {
        await expect(assertCanReadExternalAuditArea(ctxWith(a), area, mode, NOW)).rejects.toMatchObject({
            status: 403,
        });
        expect(appended).toHaveLength(1);
        const row = appended[0] as { action: string; entity: string; entityId: string; detailsJson: { reason: string } };
        expect(row.action).toBe('AUTHZ_DENIED');
        expect(row.entity).toBe('ExternalAuditArea');
        expect(row.entityId).toBe(area);
        return row.detailsJson.reason;
    }

    it('refuses a context with no authority', async () => {
        expect(await refusal(undefined, 'CONTROLS', 'view')).toBe(EXTERNAL_AUDIT_REFUSAL.NO_GRANT);
    });

    it('refuses the empty authority', async () => {
        expect(await refusal(EMPTY_EXTERNAL_AUDIT_AUTHORITY, 'CONTROLS', 'view')).toBe(EXTERNAL_AUDIT_REFUSAL.NO_GRANT);
    });

    it('re-checks expiry at use, not only when the context was built', async () => {
        const expired = authority({ expiresAt: new Date(NOW.getTime() - 1) });
        expect(await refusal(expired, 'CONTROLS', 'view')).toBe(EXTERNAL_AUDIT_REFUSAL.GRANT_EXPIRED);
        const atTheInstant = authority({ expiresAt: NOW });
        appended.length = 0;
        expect(await refusal(atTheInstant, 'CONTROLS', 'view')).toBe(EXTERNAL_AUDIT_REFUSAL.GRANT_EXPIRED);
    });

    it('refuses an area the grant does not name', async () => {
        const a = authority({ areas: areas({ CONTROLS: { view: true, download: false } }) });
        expect(await refusal(a, 'RISKS', 'view')).toBe(EXTERNAL_AUDIT_REFUSAL.AREA_NOT_GRANTED);
    });

    it.each(EXTERNAL_AUDIT_AREAS.filter((a) => a !== 'EVIDENCE'))(
        'refuses a download of %s even when the authority claims one',
        async (area) => {
            const a = authority({ areas: areas({ [area]: { view: true, download: true } }) });
            expect(await refusal(a, area, 'download')).toBe(EXTERNAL_AUDIT_REFUSAL.DOWNLOAD_NOT_GRANTED);
        },
    );

    it('refuses an evidence download the grant does not carry', async () => {
        const a = authority({ areas: areas({ EVIDENCE: { view: true, download: false } }) });
        expect(await refusal(a, 'EVIDENCE', 'download')).toBe(EXTERNAL_AUDIT_REFUSAL.DOWNLOAD_NOT_GRANTED);
    });

    it('admits a granted view and an evidence download, writing nothing', async () => {
        const a = authority({ areas: areas({ EVIDENCE: { view: true, download: true } }) });
        await expect(assertCanReadExternalAuditArea(ctxWith(a), 'EVIDENCE', 'view', NOW)).resolves.toBe(a);
        await expect(assertCanReadExternalAuditArea(ctxWith(a), 'EVIDENCE', 'download', NOW)).resolves.toBe(a);
        expect(appended).toHaveLength(0);
    });
});

const BUILDERS = {
    controls: externalAuditControlWhere,
    evidence: externalAuditEvidenceWhere,
    policies: externalAuditPolicyWhere,
    risks: externalAuditRiskWhere,
    assets: externalAuditAssetWhere,
    testPlans: externalAuditTestPlanWhere,
    findings: externalAuditFindingWhere,
    audits: externalAuditAuditWhere,
    packs: externalAuditPackWhere,
} as const;

describe('where-builders', () => {
    it.each(Object.entries(BUILDERS))('%s reads nothing without a live grant', (_name, build) => {
        expect(build({ tenantId: 't1' }, NOW)).toEqual(NOTHING);
        expect(build({ tenantId: 't1', externalAudit: EMPTY_EXTERNAL_AUDIT_AUTHORITY }, NOW)).toEqual(NOTHING);
        expect(build({ tenantId: 't1', externalAudit: authority({ expiresAt: NOW }) }, NOW)).toEqual(NOTHING);
        expect(
            build({ tenantId: 't1', externalAudit: authority({ scope: { mode: 'CYCLES', cycleIds: [], frameworkIds: ['f1'] } }) }, NOW),
        ).toEqual(NOTHING);
    });

    it('test runs read nothing without a live grant', () => {
        expect(externalAuditTestRunWhere({ tenantId: 't1' }, NOW)).toEqual(NOTHING);
    });

    it.each(Object.entries(BUILDERS))('%s is tenant-bound in WORKSPACE mode', (_name, build) => {
        const where = build({ tenantId: 't1', externalAudit: authority() }, NOW) as Record<string, unknown>;
        expect(where.tenantId).toBe('t1');
        expect(where.deletedAt).toBeNull();
    });

    it('a draft pack is never read, in either mode', () => {
        const ws = externalAuditPackWhere({ tenantId: 't1', externalAudit: authority() }, NOW);
        expect(ws.status).toEqual({ in: ['FROZEN', 'EXPORTED'] });
        const cy = externalAuditPackWhere({ tenantId: 't1', externalAudit: authority({ scope: CYCLES }) }, NOW);
        expect(cy).toMatchObject({ status: { in: ['FROZEN', 'EXPORTED'] }, auditCycleId: { in: ['c1', 'c2'] } });
    });

    describe('CYCLES', () => {
        const ctx = { tenantId: 't1', externalAudit: authority({ scope: CYCLES }) };

        it('controls are those mapped to the frameworks, applicability unfiltered', () => {
            const where = externalAuditControlWhere(ctx, NOW);
            expect(where).toEqual(IN_SCOPE_CONTROLS);
            expect(JSON.stringify(where)).not.toMatch(/applicab/i);
        });

        it('linked areas go through the in-scope controls', () => {
            expect(externalAuditEvidenceWhere(ctx, NOW)).toEqual({
                tenantId: 't1',
                deletedAt: null,
                evidenceControlLinks: { some: { control: IN_SCOPE_CONTROLS } },
            });
            expect(externalAuditPolicyWhere(ctx, NOW)).toMatchObject({ controlLinks: { some: { control: IN_SCOPE_CONTROLS } } });
            expect(externalAuditRiskWhere(ctx, NOW)).toMatchObject({ controls: { some: { control: IN_SCOPE_CONTROLS } } });
            expect(externalAuditAssetWhere(ctx, NOW)).toMatchObject({ controls: { some: { control: IN_SCOPE_CONTROLS } } });
            expect(externalAuditTestPlanWhere(ctx, NOW)).toMatchObject({ control: IN_SCOPE_CONTROLS });
            expect(externalAuditTestRunWhere(ctx, NOW)).toMatchObject({ testPlan: { control: IN_SCOPE_CONTROLS } });
        });

        it('findings: linked to an in-scope control, or attached to the cycle or its audits', () => {
            expect(externalAuditFindingWhere(ctx, NOW)).toEqual({
                tenantId: 't1',
                deletedAt: null,
                OR: [
                    { control: IN_SCOPE_CONTROLS },
                    { compensatingControl: IN_SCOPE_CONTROLS },
                    { auditCycleId: { in: ['c1', 'c2'] } },
                    { audit: { auditCycleId: { in: ['c1', 'c2'] }, deletedAt: null } },
                ],
            });
        });

        it('with no framework, control-linked areas read nothing but cycle-attached ones still read', () => {
            const noFw = { tenantId: 't1', externalAudit: authority({ scope: { ...CYCLES, frameworkIds: [] } }) };
            for (const build of [
                externalAuditControlWhere,
                externalAuditEvidenceWhere,
                externalAuditPolicyWhere,
                externalAuditRiskWhere,
                externalAuditAssetWhere,
                externalAuditTestPlanWhere,
            ]) {
                expect(build(noFw, NOW)).toEqual(NOTHING);
            }
            expect(externalAuditFindingWhere(noFw, NOW)).toEqual({
                tenantId: 't1',
                deletedAt: null,
                OR: [
                    { auditCycleId: { in: ['c1', 'c2'] } },
                    { audit: { auditCycleId: { in: ['c1', 'c2'] }, deletedAt: null } },
                ],
            });
            expect(externalAuditAuditWhere(noFw, NOW)).toMatchObject({ auditCycleId: { in: ['c1', 'c2'] } });
        });
    });
});

describe('externalAuditVendorWhere', () => {
    function db(ids: string[]) {
        const findMany = jest.fn(async () => ids.map((id) => ({ id })));
        return { db: { control: { findMany } } as never, findMany };
    }

    it('workspace mode reads no controls', async () => {
        const { db: d, findMany } = db([]);
        expect(await externalAuditVendorWhere(d, { tenantId: 't1', externalAudit: authority() }, NOW)).toEqual({
            tenantId: 't1',
            deletedAt: null,
        });
        expect(findMany).not.toHaveBeenCalled();
    });

    it('cycles mode links vendors to the in-scope control ids', async () => {
        const { db: d, findMany } = db(['k1', 'k2']);
        const where = await externalAuditVendorWhere(d, { tenantId: 't1', externalAudit: authority({ scope: CYCLES }) }, NOW);
        expect(where).toEqual({
            tenantId: 't1',
            deletedAt: null,
            links: { some: { entityType: 'CONTROL', entityId: { in: ['k1', 'k2'] } } },
        });
        expect(findMany).toHaveBeenCalledWith(
            expect.objectContaining({ where: IN_SCOPE_CONTROLS, take: MAX_VENDOR_SCOPE_CONTROLS + 1 }),
        );
    });

    it('reads nothing past the bound, and nothing with no in-scope control', async () => {
        const over = Array.from({ length: MAX_VENDOR_SCOPE_CONTROLS + 1 }, (_, i) => `k${i}`);
        const ctx = { tenantId: 't1', externalAudit: authority({ scope: CYCLES }) };
        expect(await externalAuditVendorWhere(db(over).db, ctx, NOW)).toEqual(NOTHING);
        expect(await externalAuditVendorWhere(db([]).db, ctx, NOW)).toEqual(NOTHING);
    });
});
