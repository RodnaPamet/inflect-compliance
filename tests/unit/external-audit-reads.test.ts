/**
 * #6043 — the External auditor's reads: projections name nobody, a FILE's
 * storage key never leaves, an out-of-scope link is not named, and nothing is
 * read before the grant is asked.
 */
const appended: unknown[] = [];
jest.mock('@/lib/audit', () => ({
    ...jest.requireActual('@/lib/audit'),
    appendAuditEntryOrQueue: jest.fn(async (e: unknown) => {
        appended.push(e);
    }),
}));

const db = {
    control: { findMany: jest.fn(), findFirst: jest.fn() },
    evidence: { findMany: jest.fn(), findFirst: jest.fn() },
    finding: { findMany: jest.fn(), findFirst: jest.fn() },
    auditPack: { findFirst: jest.fn() },
    tenant: { findFirst: jest.fn() },
    externalAuditorGrant: { findFirst: jest.fn() },
    user: { findFirst: jest.fn() },
    auditCycle: { findMany: jest.fn() },
};
jest.mock('@/lib/db-context', () => ({
    ...jest.requireActual('@/lib/db-context'),
    runInTenantContext: jest.fn(async (_ctx: unknown, fn: (tx: unknown) => unknown) => fn(db)),
}));

import * as reads from '@/app-layer/usecases/external-audit-reads';
import { EXTERNAL_AUDIT_AREAS, type ExternalAuditAreaName } from '@/lib/external-audit/areas';
import type { ExternalAuditAuthority } from '@/lib/external-audit/authority';
import { makeRequestContext } from '../helpers/make-context';

const LATER = new Date(Date.now() + 30 * 24 * 3600 * 1000);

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
const ctxWith = (a?: ExternalAuditAuthority) =>
    makeRequestContext('EXTERNAL_AUDITOR', { tenantId: 't1', externalAudit: a });

beforeEach(() => {
    appended.length = 0;
    for (const model of Object.values(db)) for (const fn of Object.values(model)) (fn as jest.Mock).mockReset();
});

/** A key that names a person, at any depth of a `select`. */
const PERSON_KEY = /owner|assignee|user|email|createdBy|executedBy|frozenBy|preparedBy|reviewedBy|raisedBy|verifiedBy|auditors|auditees/i;

function personKeys(select: unknown, at = ''): string[] {
    if (!select || typeof select !== 'object') return [];
    return Object.entries(select as Record<string, unknown>).flatMap(([k, v]) => [
        ...(PERSON_KEY.test(k) ? [`${at}${k}`] : []),
        ...personKeys(v, `${at}${k}.`),
    ]);
}

describe('projections', () => {
    const selects = Object.entries(reads).filter(([name]) => /^EXTERNAL_AUDIT_.*_SELECT$/.test(name));

    it('every area has a select constant', () => {
        expect(selects.length).toBeGreaterThanOrEqual(11);
    });

    it.each(selects)('%s names no person', (_name, select) => {
        expect(personKeys(select)).toEqual([]);
    });
});

describe('the grant is asked before anything is read', () => {
    it.each(EXTERNAL_AUDIT_AREAS)('%s: no grant is refused with no read', async (area: ExternalAuditAreaName) => {
        await expect(reads.readExternalAuditArea(ctxWith(undefined), area)).rejects.toMatchObject({ status: 403 });
        await expect(reads.readExternalAuditRecord(ctxWith(undefined), area, 'x')).rejects.toMatchObject({ status: 403 });
        for (const model of Object.values(db)) for (const fn of Object.values(model)) expect(fn).not.toHaveBeenCalled();
    });

    it('a download without the download grant is refused', async () => {
        const a = authority();
        const noDownload = { ...a, areas: { ...a.areas, EVIDENCE: { view: true, download: false } } };
        await expect(reads.downloadExternalAuditEvidenceFile(ctxWith(noDownload), 'f1')).rejects.toMatchObject({
            status: 403,
        });
    });
});

describe('evidence content', () => {
    const base = { id: 'e1', title: 'T', evidenceControlLinks: [] };

    it('a FILE never returns its storage key', async () => {
        db.evidence.findFirst.mockResolvedValue({ ...base, type: 'FILE', content: 'tenants/t1/key' });
        const row = await reads.getExternalAuditEvidence(ctxWith(authority()), 'e1');
        expect(row.content).toBeNull();
    });

    it.each(['TEXT', 'LINK'])('%s returns its content', async (type) => {
        db.evidence.findFirst.mockResolvedValue({ ...base, type, content: 'body' });
        const row = await reads.getExternalAuditEvidence(ctxWith(authority()), 'e1');
        expect(row.content).toBe('body');
    });

    it('an out-of-scope id is a 404', async () => {
        db.evidence.findFirst.mockResolvedValue(null);
        await expect(reads.getExternalAuditEvidence(ctxWith(authority()), 'e1')).rejects.toMatchObject({ status: 404 });
    });
});

describe('findings name only what is in scope', () => {
    it('hides an out-of-scope control, audit and cycle', async () => {
        const scope = { mode: 'CYCLES' as const, cycleIds: ['c1'], frameworkIds: ['f1'] };
        db.finding.findFirst.mockResolvedValue({
            id: 'f',
            title: 'F',
            controlId: 'k-out',
            auditId: 'a1',
            auditCycleId: 'c-out',
            control: { code: 'X', name: 'Out' },
            audit: { title: 'Other audit', auditCycleId: 'c-out' },
            auditCycle: { name: 'Other cycle' },
        });
        db.control.findMany.mockResolvedValue([]);
        const row = await reads.getExternalAuditFinding(ctxWith(authority(scope)), 'f');
        expect(row).toMatchObject({ control: null, audit: null, auditCycle: null });
        expect(row).not.toHaveProperty('controlId');
    });

    it('names them when they are in scope', async () => {
        const scope = { mode: 'CYCLES' as const, cycleIds: ['c1'], frameworkIds: ['f1'] };
        db.finding.findFirst.mockResolvedValue({
            id: 'f',
            title: 'F',
            controlId: 'k-in',
            auditId: 'a1',
            auditCycleId: 'c1',
            control: { code: 'A.1', name: 'In' },
            audit: { title: 'Audit', auditCycleId: 'c1' },
            auditCycle: { name: 'Cycle' },
        });
        db.control.findMany.mockResolvedValue([{ id: 'k-in' }]);
        const row = await reads.getExternalAuditFinding(ctxWith(authority(scope)), 'f');
        expect(row).toMatchObject({
            control: { code: 'A.1', name: 'In' },
            audit: { title: 'Audit' },
            auditCycle: { name: 'Cycle' },
        });
    });
});

describe('lists are bounded', () => {
    it('reads one past the limit and pages on it', async () => {
        const rows = Array.from({ length: 6 }, (_, i) => ({
            id: `c${i}`,
            createdAt: new Date(2026, 0, 6 - i),
            requirementLinks: [],
        }));
        db.control.findMany.mockResolvedValue(rows);
        const page = await reads.listExternalAuditControls(ctxWith(authority()), { limit: 5 });
        expect(db.control.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 6 }));
        expect(page.items).toHaveLength(5);
        expect(page.pageInfo.hasNextPage).toBe(true);
        expect(page.pageInfo.nextCursor).toEqual(expect.any(String));
    });

    it('a limit past the maximum is clamped', async () => {
        db.control.findMany.mockResolvedValue([]);
        await reads.listExternalAuditControls(ctxWith(authority()), { limit: 10_000 });
        expect(db.control.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 101 }));
    });
});

describe('audit packs', () => {
    it('a pack outside the scope is a 404 before any view is built', async () => {
        db.auditPack.findFirst.mockResolvedValue(null);
        await expect(reads.getExternalAuditPackView(ctxWith(authority()), 'p1')).rejects.toMatchObject({ status: 404 });
        expect(db.auditPack.findFirst).toHaveBeenCalledTimes(1);
    });
});

describe('the grant overview (the frame\'s banner and navigation)', () => {
    beforeEach(() => {
        db.tenant.findFirst.mockResolvedValue({ name: 'Acme' });
        db.externalAuditorGrant.findFirst.mockResolvedValue({ createdByUserId: 'u-owner' });
        db.user.findFirst.mockResolvedValue({ name: 'Dana Owner' });
        db.auditCycle.findMany.mockResolvedValue([{ name: 'FY26 ISO' }]);
    });

    it('no grant says nothing is shared, and reads no grant or person', async () => {
        await expect(reads.getExternalAuditOverview(ctxWith(undefined))).resolves.toEqual({
            granted: false,
            workspaceName: 'Acme',
        });
        expect(db.externalAuditorGrant.findFirst).not.toHaveBeenCalled();
        expect(db.user.findFirst).not.toHaveBeenCalled();
    });

    it('an expired grant is no grant', async () => {
        const expired = { ...authority(), expiresAt: new Date(Date.now() - 1000) };
        await expect(reads.getExternalAuditOverview(ctxWith(expired))).resolves.toMatchObject({ granted: false });
    });

    it('a grant naming no area shares nothing', async () => {
        const a = authority();
        const none = {
            ...a,
            areas: Object.fromEntries(EXTERNAL_AUDIT_AREAS.map((k) => [k, { view: false, download: false }])) as ExternalAuditAuthority['areas'],
        };
        await expect(reads.getExternalAuditOverview(ctxWith(none))).resolves.toMatchObject({ granted: false });
    });

    it('lists the opened areas, the expiry, the cycles, and the granter by display name only', async () => {
        const scope = { mode: 'CYCLES' as const, cycleIds: ['c1'], frameworkIds: ['f1'] };
        const out = await reads.getExternalAuditOverview(ctxWith(authority(scope)));
        expect(out).toMatchObject({
            granted: true,
            workspaceName: 'Acme',
            grantedBy: 'Dana Owner',
            expiresAt: LATER,
            cycles: ['FY26 ISO'],
        });
        if (out.granted) {
            expect(out.areas.find((x) => x.area === 'EVIDENCE')).toEqual({ area: 'EVIDENCE', download: true });
            expect(out.areas.find((x) => x.area === 'CONTROLS')).toEqual({ area: 'CONTROLS', download: false });
        }
        expect(db.user.findFirst).toHaveBeenCalledWith({ where: { id: 'u-owner' }, select: { name: true } });
        expect(JSON.stringify(out)).not.toMatch(/u-owner|@/);
    });

    it('a WORKSPACE grant names no cycle, and a gone granter reads as unknown', async () => {
        db.user.findFirst.mockResolvedValue(null);
        const out = await reads.getExternalAuditOverview(ctxWith(authority()));
        expect(out).toMatchObject({ granted: true, cycles: null, grantedBy: null });
        expect(db.auditCycle.findMany).not.toHaveBeenCalled();
    });
});

describe('snapshotWithoutPeople', () => {
    // Imported here rather than at the top: the module graph is the same.
    const { snapshotWithoutPeople } = jest.requireActual('@/app-layer/usecases/audit-readiness/sharing') as typeof import('@/app-layer/usecases/audit-readiness/sharing');

    it('drops every person key, at any depth, and keeps the rest', () => {
        const out = JSON.parse(
            snapshotWithoutPeople(
                JSON.stringify({
                    code: 'A.1',
                    owner: 'user-1',
                    objective: 'o',
                    entries: [{ code: 'x', ownerUserId: 'u', createdBy: 'u', status: 'OK' }],
                    reviewer: { email: 'a@b', name: 'n' },
                }),
            )!,
        );
        expect(out).toEqual({ code: 'A.1', objective: 'o', entries: [{ code: 'x', status: 'OK' }], reviewer: { name: 'n' } });
    });

    it('an unreadable snapshot is dropped, not passed through', () => {
        expect(snapshotWithoutPeople('{not json')).toBeNull();
        expect(snapshotWithoutPeople(null)).toBeNull();
    });
});
