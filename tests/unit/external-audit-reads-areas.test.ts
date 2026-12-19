/**
 * The External auditor's reads, area by area, through the two dispatchers the
 * namespace's routes call: what each list and detail read asks the database
 * for, how it shapes the row, and that an id outside the scope is a 404.
 * `external-audit-reads.test.ts` holds the projections and the grant; this
 * file holds the reads themselves.
 */
jest.mock('@/lib/audit', () => ({
    ...jest.requireActual('@/lib/audit'),
    appendAuditEntryOrQueue: jest.fn(async () => undefined),
}));

const fn = () => jest.fn();
const db = {
    control: { findMany: fn(), findFirst: fn() },
    evidence: { findMany: fn(), findFirst: fn(), count: fn() },
    policy: { findMany: fn(), findFirst: fn() },
    risk: { findMany: fn(), findFirst: fn() },
    asset: { findMany: fn(), findFirst: fn() },
    vendor: { findMany: fn(), findFirst: fn() },
    controlTestPlan: { findMany: fn(), findFirst: fn() },
    controlTestRun: { findMany: fn() },
    finding: { findMany: fn(), findFirst: fn() },
    audit: { findMany: fn(), findFirst: fn() },
    auditPack: { findMany: fn(), findFirst: fn() },
    tenant: { findFirst: fn() },
    externalAuditorGrant: { findFirst: fn() },
    user: { findFirst: fn() },
    auditCycle: { findMany: fn() },
};
jest.mock('@/lib/db-context', () => ({
    ...jest.requireActual('@/lib/db-context'),
    runInTenantContext: jest.fn(async (_ctx: unknown, run: (tx: unknown) => unknown) => run(db)),
}));

const mockBuildSharedPackView = jest.fn();
jest.mock('@/app-layer/usecases/audit-readiness/sharing', () => ({
    buildSharedPackView: (...args: unknown[]) => mockBuildSharedPackView(...args),
}));

type Gate = (tx: unknown, chosen: unknown, live: { id: string }[]) => Promise<void>;
const mockServe = jest.fn();
jest.mock('@/app-layer/usecases/evidence', () => ({
    serveEvidenceFileInTx: (...args: unknown[]) => mockServe(...args),
}));

import * as reads from '@/app-layer/usecases/external-audit-reads';
import {
    downloadExternalAuditEvidenceFile,
    getExternalAuditOverview,
    readExternalAuditArea,
    readExternalAuditRecord,
} from '@/app-layer/usecases/external-audit-reads';
import { EXTERNAL_AUDIT_AREAS, type ExternalAuditAreaName } from '@/lib/external-audit/areas';
import type { ExternalAuditAuthority } from '@/lib/external-audit/authority';
import { DEFAULT_LIMIT, encodeCursor } from '@/lib/pagination';
import { makeRequestContext } from '../helpers/make-context';

const LATER = new Date(Date.now() + 30 * 24 * 3600 * 1000);
const CYCLES = { mode: 'CYCLES' as const, cycleIds: ['c1'], frameworkIds: ['fw1'] };

function authority(scope: ExternalAuditAuthority['scope'] = { mode: 'WORKSPACE' }): ExternalAuditAuthority {
    return {
        grantId: 'g1',
        expiresAt: LATER,
        areas: Object.fromEntries(
            EXTERNAL_AUDIT_AREAS.map((a) => [a, { view: true, download: a === 'EVIDENCE' }]),
        ) as ExternalAuditAuthority['areas'],
        scope,
    };
}
const ctxWith = (a: ExternalAuditAuthority = authority()) =>
    makeRequestContext('EXTERNAL_AUDITOR', { tenantId: 't1', externalAudit: a });

const at = (day: number) => new Date(Date.UTC(2026, 0, day));

beforeEach(() => {
    for (const model of Object.values(db)) for (const f of Object.values(model)) (f as jest.Mock).mockReset();
    mockBuildSharedPackView.mockReset();
    mockServe.mockReset();
});

/** The `where` the area's list read was given. */
function listWhere(model: { findMany: jest.Mock }): { AND: unknown[] } {
    return model.findMany.mock.calls[0][0].where;
}

describe('a list page narrows by cursor and search on the area\'s own field', () => {
    const cases: [ExternalAuditAreaName, { findMany: jest.Mock }, string][] = [
        ['POLICIES', db.policy, 'title'],
        ['RISKS', db.risk, 'title'],
        ['ASSETS', db.asset, 'name'],
        ['AUDITS', db.audit, 'title'],
        ['AUDIT_PACKS', db.auditPack, 'name'],
        ['EVIDENCE', db.evidence, 'title'],
        ['TESTS', db.controlTestPlan, 'name'],
    ];

    it.each(cases)('%s', async (area, model, field) => {
        model.findMany.mockResolvedValue([]);
        const cursor = encodeCursor({ createdAt: at(3).toISOString(), id: 'row-3' });

        const out = await readExternalAuditArea(ctxWith(), area, { cursor, q: '  access  ', limit: 10 });

        expect(out).toEqual({ items: [], pageInfo: { nextCursor: undefined, hasNextPage: false } });
        const where = listWhere(model);
        expect(where.AND).toHaveLength(3);
        // The cursor's keyset condition.
        expect(where.AND[1]).toMatchObject({ OR: expect.any(Array) });
        // The search is trimmed and case-insensitive on the area's field.
        expect(where.AND[2]).toEqual({ [field]: { contains: 'access', mode: 'insensitive' } });
        expect(model.findMany.mock.calls[0][0].take).toBe(11);
    });

    it('a blank search and an unreadable cursor add nothing', async () => {
        db.policy.findMany.mockResolvedValue([]);

        await readExternalAuditArea(ctxWith(), 'POLICIES', { cursor: '%%%not-a-cursor', q: '   ' });

        expect(listWhere(db.policy).AND).toHaveLength(1);
    });

    it('takes the default query when none is given', async () => {
        db.audit.findMany.mockResolvedValue([]);

        await readExternalAuditArea(ctxWith(), 'AUDITS');

        expect(listWhere(db.audit).AND).toHaveLength(1);
    });
});

describe('each list, called directly, reads the first page', () => {
    const lists: [keyof typeof reads, { findMany: jest.Mock }][] = [
        ['listExternalAuditControls', db.control],
        ['listExternalAuditEvidence', db.evidence],
        ['listExternalAuditPolicies', db.policy],
        ['listExternalAuditRisks', db.risk],
        ['listExternalAuditAssets', db.asset],
        ['listExternalAuditVendors', db.vendor],
        ['listExternalAuditTests', db.controlTestPlan],
        ['listExternalAuditFindings', db.finding],
        ['listExternalAuditAudits', db.audit],
        ['listExternalAuditPacks', db.auditPack],
    ];

    it.each(lists)('%s', async (name, model) => {
        model.findMany.mockResolvedValue([]);
        const list = reads[name] as (ctx: ReturnType<typeof ctxWith>) => Promise<unknown>;

        await expect(list(ctxWith())).resolves.toEqual({ items: [], pageInfo: { nextCursor: undefined, hasNextPage: false } });
        // No cursor, no search: the scope alone, and the default page size plus one.
        expect(listWhere(model).AND).toHaveLength(1);
        expect(model.findMany.mock.calls[0][0].take).toBe(DEFAULT_LIMIT + 1);
    });
});

describe('list shaping', () => {
    it('controls list each framework once, read only from the frameworks a CYCLES grant reaches', async () => {
        const fw = { key: 'ISO27001', name: 'ISO 27001' };
        db.control.findMany.mockResolvedValue([
            {
                id: 'k1',
                createdAt: at(2),
                requirementLinks: [{ requirement: { framework: fw } }, { requirement: { framework: fw } }],
            },
        ]);

        const page = await readExternalAuditArea(ctxWith(authority(CYCLES)), 'CONTROLS');

        expect(page.items).toEqual([{ id: 'k1', createdAt: at(2), frameworks: [fw] }]);
        const select = db.control.findMany.mock.calls[0][0].select;
        expect(select.requirementLinks.where).toEqual({ requirement: { frameworkId: { in: ['fw1'] } } });
    });

    it('a WORKSPACE grant reads every framework mapping', async () => {
        db.control.findMany.mockResolvedValue([]);

        await readExternalAuditArea(ctxWith(), 'CONTROLS');

        expect(db.control.findMany.mock.calls[0][0].select.requirementLinks.where).toEqual({});
    });

    it('a test plan carries its latest run, or none', async () => {
        db.controlTestPlan.findMany.mockResolvedValue([
            { id: 'p1', createdAt: at(5), runs: [{ id: 'r9', result: 'PASS' }] },
            { id: 'p2', createdAt: at(4), runs: [] },
        ]);

        const page = await readExternalAuditArea(ctxWith(), 'TESTS');

        expect(page.items).toEqual([
            { id: 'p1', createdAt: at(5), lastRun: { id: 'r9', result: 'PASS' } },
            { id: 'p2', createdAt: at(4), lastRun: null },
        ]);
    });

    it('rows past the page are dropped and the next cursor named', async () => {
        db.risk.findMany.mockResolvedValue([
            { id: 'r1', createdAt: at(9) },
            { id: 'r2', createdAt: at(8) },
            { id: 'r3', createdAt: at(7) },
        ]);

        const page = await readExternalAuditArea(ctxWith(), 'RISKS', { limit: 2 });

        expect(page.items.map((r) => r.id)).toEqual(['r1', 'r2']);
        expect(page.pageInfo).toEqual({
            hasNextPage: true,
            nextCursor: encodeCursor({ createdAt: at(8).toISOString(), id: 'r2' }),
        });
    });

    it('findings name a control, audit and cycle only in scope, and read no control when none is linked', async () => {
        db.finding.findMany.mockResolvedValue([
            {
                id: 'f1',
                createdAt: at(6),
                controlId: null,
                auditId: null,
                auditCycleId: null,
                control: null,
                audit: null,
                auditCycle: null,
            },
            {
                id: 'f2',
                createdAt: at(5),
                controlId: 'k1',
                auditId: 'a1',
                // An audit row the read could not return.
                auditCycleId: 'c1',
                control: { code: 'A.1', name: 'Access' },
                audit: null,
                auditCycle: { name: 'FY26' },
            },
        ]);
        db.control.findMany.mockResolvedValue([{ id: 'k1' }]);

        const page = await readExternalAuditArea(ctxWith(authority(CYCLES)), 'FINDINGS');

        expect(page.items).toEqual([
            { id: 'f1', createdAt: at(6), control: null, audit: null, auditCycle: null },
            { id: 'f2', createdAt: at(5), control: { code: 'A.1', name: 'Access' }, audit: null, auditCycle: { name: 'FY26' } },
        ]);
        expect(db.control.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 1 }));
    });

    it('a finding list with no linked control asks for no control', async () => {
        db.finding.findMany.mockResolvedValue([
            { id: 'f1', createdAt: at(6), controlId: null, auditId: null, auditCycleId: null, control: null, audit: null, auditCycle: null },
        ]);

        await readExternalAuditArea(ctxWith(), 'FINDINGS');

        expect(db.control.findMany).not.toHaveBeenCalled();
    });

    it('a WORKSPACE grant sees every cycle', async () => {
        db.finding.findFirst.mockResolvedValue({
            id: 'f1',
            controlId: null,
            auditId: 'a1',
            auditCycleId: 'c-any',
            control: null,
            audit: { title: 'Audit', auditCycleId: 'c-any' },
            auditCycle: { name: 'Any' },
        });

        const row = await readExternalAuditRecord(ctxWith(), 'FINDINGS', 'f1');

        expect(row).toMatchObject({ audit: { title: 'Audit' }, auditCycle: { name: 'Any' } });
    });
});

describe('vendors are reached through their in-scope controls', () => {
    it('a WORKSPACE grant reads the workspace\'s live vendors', async () => {
        db.vendor.findMany.mockResolvedValue([]);

        await readExternalAuditArea(ctxWith(), 'VENDORS', { q: 'acme' });

        expect(listWhere(db.vendor).AND).toEqual([
            { tenantId: 't1', deletedAt: null },
            { name: { contains: 'acme', mode: 'insensitive' } },
        ]);
        expect(db.control.findMany).not.toHaveBeenCalled();
    });

    it('a CYCLES grant reads the vendors linked to its controls', async () => {
        db.control.findMany.mockResolvedValue([{ id: 'k1' }, { id: 'k2' }]);
        db.vendor.findFirst.mockResolvedValue({ id: 'v1', name: 'Vendor' });

        const row = await readExternalAuditRecord(ctxWith(authority(CYCLES)), 'VENDORS', 'v1');

        expect(row).toEqual({ id: 'v1', name: 'Vendor' });
        expect(db.vendor.findFirst.mock.calls[0][0].where).toEqual({
            AND: [
                { id: 'v1' },
                {
                    tenantId: 't1',
                    deletedAt: null,
                    links: { some: { entityType: 'CONTROL', entityId: { in: ['k1', 'k2'] } } },
                },
            ],
        });
    });
});

describe('detail reads', () => {
    it('a control lists its requirements', async () => {
        db.control.findFirst.mockResolvedValue({
            id: 'k1',
            name: 'Access',
            requirementLinks: [{ requirement: { code: '5.15', title: 'Access control', framework: { name: 'ISO 27001' } } }],
        });

        const row = await readExternalAuditRecord(ctxWith(), 'CONTROLS', 'k1');

        expect(row).toEqual({
            id: 'k1',
            name: 'Access',
            requirements: [{ code: '5.15', title: 'Access control', framework: 'ISO 27001' }],
        });
    });

    it.each([
        ['POLICIES', db.policy, 'controlLinks'],
        ['RISKS', db.risk, 'controls'],
        ['ASSETS', db.asset, 'controls'],
    ] as const)('%s lists its in-scope controls', async (area, model, key) => {
        model.findFirst.mockResolvedValue({ id: 'x1', [key]: [{ control: { code: 'A.1', name: 'Access' } }] });

        const row = await readExternalAuditRecord(ctxWith(), area, 'x1');

        expect(row).toEqual({ id: 'x1', controls: [{ code: 'A.1', name: 'Access' }] });
        // The linked controls are read through the control scope.
        expect(model.findFirst.mock.calls[0][0].select[key]).toMatchObject({ where: { control: expect.any(Object) } });
    });

    it('a test plan carries its in-scope runs and its latest one', async () => {
        db.controlTestPlan.findFirst.mockResolvedValue({ id: 'p1', name: 'Plan', runs: [{ id: 'r2' }] });
        db.controlTestRun.findMany.mockResolvedValue([{ id: 'r2' }, { id: 'r1' }]);

        const row = await readExternalAuditRecord(ctxWith(), 'TESTS', 'p1');

        expect(row).toEqual({ id: 'p1', name: 'Plan', lastRun: { id: 'r2' }, runs: [{ id: 'r2' }, { id: 'r1' }] });
        expect(db.controlTestRun.findMany.mock.calls[0][0].where.AND[0]).toEqual({ testPlanId: 'p1' });
    });

    it('a test plan that has never run has no latest run', async () => {
        db.controlTestPlan.findFirst.mockResolvedValue({ id: 'p1', runs: [] });
        db.controlTestRun.findMany.mockResolvedValue([]);

        const row = await readExternalAuditRecord(ctxWith(), 'TESTS', 'p1');

        expect(row).toMatchObject({ lastRun: null, runs: [] });
    });

    it('evidence lists its in-scope controls', async () => {
        db.evidence.findFirst.mockResolvedValue({
            id: 'e1',
            type: 'LINK',
            content: 'https://example.test/doc',
            evidenceControlLinks: [{ control: { code: 'A.1', name: 'Access' } }],
        });

        const row = await readExternalAuditRecord(ctxWith(), 'EVIDENCE', 'e1');

        expect(row).toEqual({
            id: 'e1',
            type: 'LINK',
            content: 'https://example.test/doc',
            controls: [{ code: 'A.1', name: 'Access' }],
        });
    });

    it('an audit is returned with its counts as read', async () => {
        db.audit.findFirst.mockResolvedValue({ id: 'a1', _count: { checklist: 3, findings: 1 } });

        await expect(readExternalAuditRecord(ctxWith(), 'AUDITS', 'a1')).resolves.toEqual({
            id: 'a1',
            _count: { checklist: 3, findings: 1 },
        });
    });

    it.each([
        ['CONTROLS', db.control, 'Control not found'],
        ['POLICIES', db.policy, 'Policy not found'],
        ['RISKS', db.risk, 'Risk not found'],
        ['ASSETS', db.asset, 'Asset not found'],
        ['VENDORS', db.vendor, 'Vendor not found'],
        ['TESTS', db.controlTestPlan, 'Test plan not found'],
        ['FINDINGS', db.finding, 'Finding not found'],
        ['AUDITS', db.audit, 'Audit not found'],
    ] as const)('%s outside the scope is a 404', async (area, model, message) => {
        model.findFirst.mockResolvedValue(null);

        await expect(readExternalAuditRecord(ctxWith(), area, 'nope')).rejects.toMatchObject({ status: 404, message });
        expect(db.controlTestRun.findMany).not.toHaveBeenCalled();
    });
});

describe('the pack view', () => {
    it('is the share page\'s view, without people', async () => {
        db.auditPack.findFirst.mockResolvedValue({ id: 'p1' });
        mockBuildSharedPackView.mockResolvedValue({ pack: { name: 'Pack' }, items: [] });

        const view = await readExternalAuditRecord(ctxWith(), 'AUDIT_PACKS', 'p1');

        expect(view).toEqual({ pack: { name: 'Pack' }, items: [] });
        expect(mockBuildSharedPackView).toHaveBeenCalledWith(db, 't1', 'p1', { omitPeople: true });
    });

    it('a pack the view cannot build is a 404', async () => {
        db.auditPack.findFirst.mockResolvedValue({ id: 'p1' });
        mockBuildSharedPackView.mockResolvedValue(null);

        await expect(readExternalAuditRecord(ctxWith(), 'AUDIT_PACKS', 'p1')).rejects.toMatchObject({ status: 404 });
    });
});

describe('the evidence download', () => {
    /** Run the download, letting the member gate call our scope check with `live`. */
    async function download(live: { id: string }[]) {
        mockServe.mockImplementation(async (tx: unknown, _ctx: unknown, fileId: string, mode: string, gate: Gate) => {
            expect([fileId, mode]).toEqual(['file-1', 'download']);
            await gate(tx, null, live);
            return { stream: 'bytes' };
        });
        return downloadExternalAuditEvidenceFile(ctxWith(), 'file-1');
    }

    it('serves a file some in-scope evidence holds', async () => {
        db.evidence.count.mockResolvedValue(1);

        await expect(download([{ id: 'e1' }, { id: 'e2' }])).resolves.toEqual({ stream: 'bytes' });
        expect(db.evidence.count.mock.calls[0][0].where.AND[0]).toEqual({ id: { in: ['e1', 'e2'] } });
    });

    it('a file no in-scope evidence holds reads as missing', async () => {
        db.evidence.count.mockResolvedValue(0);

        await expect(download([{ id: 'e1' }])).rejects.toMatchObject({ status: 404, message: 'File not found' });
    });

    it('a file no live record holds reads as missing, with no count', async () => {
        await expect(download([])).rejects.toMatchObject({ status: 404 });
        expect(db.evidence.count).not.toHaveBeenCalled();
    });
});

describe('the grant overview', () => {
    it('a workspace with no name reads as an empty name', async () => {
        db.tenant.findFirst.mockResolvedValue(null);

        await expect(getExternalAuditOverview(makeRequestContext('EXTERNAL_AUDITOR', { tenantId: 't1' }))).resolves.toEqual({
            granted: false,
            workspaceName: '',
        });
    });

    it('an authority with no grant id shares nothing', async () => {
        db.tenant.findFirst.mockResolvedValue({ name: 'Acme' });

        await expect(getExternalAuditOverview(ctxWith({ ...authority(), grantId: '' }))).resolves.toEqual({
            granted: false,
            workspaceName: 'Acme',
        });
        expect(db.externalAuditorGrant.findFirst).not.toHaveBeenCalled();
    });

    it('a grant row that is gone, or a blank name, names no granter', async () => {
        db.tenant.findFirst.mockResolvedValue({ name: 'Acme' });
        db.externalAuditorGrant.findFirst.mockResolvedValueOnce(null);

        await expect(getExternalAuditOverview(ctxWith())).resolves.toMatchObject({ granted: true, grantedBy: null });
        expect(db.user.findFirst).not.toHaveBeenCalled();

        db.externalAuditorGrant.findFirst.mockResolvedValueOnce({ createdByUserId: 'u1' });
        db.user.findFirst.mockResolvedValueOnce({ name: '   ' });

        await expect(getExternalAuditOverview(ctxWith())).resolves.toMatchObject({ granted: true, grantedBy: null });
    });
});
