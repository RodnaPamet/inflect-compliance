/**
 * #6042 — resolving an External auditor's grant into its authority.
 */
import * as fs from 'fs';
import * as path from 'path';
import {
    EMPTY_EXTERNAL_AUDIT_AUTHORITY,
    MAX_GRANT_CYCLES,
    resolveExternalAuditAuthority,
} from '@/lib/external-audit/authority';
import { parseGrantTemplateAreas } from '@/lib/external-audit/grant-template';
import { codeOf } from '../helpers/source-blocks';

const NOW = new Date('2026-12-02T12:00:00Z');
const LATER = new Date('2027-03-02T12:00:00Z');

type Grant = {
    id: string;
    scopeMode: 'WORKSPACE' | 'CYCLES';
    expiresAt: Date;
    revokedAt: Date | null;
    areas: Array<{ area: string; canView: boolean; canDownload: boolean }>;
    cycles: Array<{ auditCycleId: string }>;
};

function fakeDb(grant: Grant | null, cycles: Array<{ id: string; frameworkKey: string }> = [], frameworks: Record<string, string> = {}) {
    const grantFind = jest.fn(async () => grant);
    const cycleFind = jest.fn(async (args: { where: { id: { in: string[] } } }) =>
        cycles.filter((c) => args.where.id.in.includes(c.id)),
    );
    const frameworkFind = jest.fn(async (args: { where: { key: { in: string[] } } }) =>
        args.where.key.in.filter((k) => frameworks[k]).map((k) => ({ id: frameworks[k] })),
    );
    return {
        db: {
            externalAuditorGrant: { findFirst: grantFind },
            auditCycle: { findMany: cycleFind },
            framework: { findMany: frameworkFind },
        } as never,
        grantFind,
        cycleFind,
    };
}

const input = { tenantId: 't1', membershipId: 'm1', now: NOW };

function grant(over: Partial<Grant> = {}): Grant {
    return {
        id: 'g1',
        scopeMode: 'WORKSPACE',
        expiresAt: LATER,
        revokedAt: null,
        areas: [{ area: 'CONTROLS', canView: true, canDownload: false }],
        cycles: [],
        ...over,
    };
}

describe('resolveExternalAuditAuthority', () => {
    it('no grant, a revoked one or an expired one is the empty authority', async () => {
        expect(await resolveExternalAuditAuthority(fakeDb(null).db, input)).toBe(EMPTY_EXTERNAL_AUDIT_AUTHORITY);
        expect(await resolveExternalAuditAuthority(fakeDb(grant({ revokedAt: NOW })).db, input)).toBe(
            EMPTY_EXTERNAL_AUDIT_AUTHORITY,
        );
        expect(await resolveExternalAuditAuthority(fakeDb(grant({ expiresAt: NOW })).db, input)).toBe(
            EMPTY_EXTERNAL_AUDIT_AUTHORITY,
        );
    });

    it('reads the grant by tenant and membership', async () => {
        const f = fakeDb(grant());
        await resolveExternalAuditAuthority(f.db, input);
        expect(f.grantFind).toHaveBeenCalledWith(
            expect.objectContaining({ where: { tenantId: 't1', membershipId: 'm1' } }),
        );
    });

    it('maps areas; download only with view and only on EVIDENCE', async () => {
        const a = await resolveExternalAuditAuthority(
            fakeDb(
                grant({
                    areas: [
                        { area: 'EVIDENCE', canView: true, canDownload: true },
                        { area: 'RISKS', canView: true, canDownload: true },
                        { area: 'POLICIES', canView: false, canDownload: true },
                    ],
                }),
            ).db,
            input,
        );
        expect(a.areas.EVIDENCE).toEqual({ view: true, download: true });
        expect(a.areas.RISKS).toEqual({ view: true, download: false });
        expect(a.areas.POLICIES).toEqual({ view: false, download: false });
        expect(a.areas.CONTROLS).toEqual({ view: false, download: false });
        expect(a.scope).toEqual({ mode: 'WORKSPACE' });
    });

    it('CYCLES keeps live cycles and their frameworks; an unknown framework key contributes none', async () => {
        const f = fakeDb(
            grant({ scopeMode: 'CYCLES', cycles: [{ auditCycleId: 'c2' }, { auditCycleId: 'c1' }, { auditCycleId: 'gone' }] }),
            [
                { id: 'c1', frameworkKey: 'ISO27001' },
                { id: 'c2', frameworkKey: 'UNKNOWN' },
            ],
            { ISO27001: 'f-iso' },
        );
        const a = await resolveExternalAuditAuthority(f.db, input);
        expect(a.scope).toEqual({ mode: 'CYCLES', cycleIds: ['c1', 'c2'], frameworkIds: ['f-iso'] });
        expect(f.cycleFind).toHaveBeenCalledWith(
            expect.objectContaining({ where: expect.objectContaining({ tenantId: 't1', deletedAt: null }) }),
        );
    });

    it('CYCLES past the bound reads as no cycle', async () => {
        const cycles = Array.from({ length: MAX_GRANT_CYCLES + 1 }, (_, i) => ({ auditCycleId: `c${i}` }));
        const f = fakeDb(grant({ scopeMode: 'CYCLES', cycles }), cycles.map((c) => ({ id: c.auditCycleId, frameworkKey: 'K' })), {
            K: 'f',
        });
        const a = await resolveExternalAuditAuthority(f.db, input);
        expect(a.scope).toEqual({ mode: 'CYCLES', cycleIds: [], frameworkIds: [] });
        expect(f.cycleFind).not.toHaveBeenCalled();
    });

    it('reads fresh every call — no cache', async () => {
        const f = fakeDb(grant());
        await resolveExternalAuditAuthority(f.db, input);
        await resolveExternalAuditAuthority(f.db, input);
        expect(f.grantFind).toHaveBeenCalledTimes(2);
    });
});

describe('the grant template is configuration, never authority', () => {
    it('neither the resolver nor the scope module imports it', () => {
        const authority = codeOf(
            fs.readFileSync(path.join(__dirname, '../../src/lib/external-audit/authority.ts'), 'utf8'),
        );
        const scope = codeOf(
            fs.readFileSync(path.join(__dirname, '../../src/app-layer/policies/external-audit-scope.ts'), 'utf8'),
        );
        expect(authority).not.toMatch(/grant-template|externalAuditorGrantTemplate/);
        expect(scope).not.toMatch(/grant-template|externalAuditorGrantTemplate/);
    });

    it('parses valid areas and refuses an invalid list as empty', () => {
        expect(parseGrantTemplateAreas([{ area: 'EVIDENCE', canView: true, canDownload: true }])).toEqual([
            { area: 'EVIDENCE', canView: true, canDownload: true },
        ]);
        expect(parseGrantTemplateAreas([{ area: 'RISKS', canView: true, canDownload: true }])).toEqual([]);
        expect(parseGrantTemplateAreas([{ area: 'EVIDENCE', canView: false, canDownload: true }])).toEqual([]);
        expect(
            parseGrantTemplateAreas([
                { area: 'RISKS', canView: true, canDownload: false },
                { area: 'RISKS', canView: true, canDownload: false },
            ]),
        ).toEqual([]);
        expect(parseGrantTemplateAreas('nope')).toEqual([]);
    });
});
