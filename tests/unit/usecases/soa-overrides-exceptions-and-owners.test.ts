/**
 * Statement of Applicability: the per-framework link override of a control's
 * applicability, the EXCEPTED verdict and its "excepted until" date (the
 * earliest expiry of a gapping control's in-force exception, none when no
 * exception carries one), the owner column (a name, never an id) and the
 * version-qualified framework names. Also: rollup rows with no control id.
 */
jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(async (_ctx: unknown, fn: (db: unknown) => unknown) => fn(mockDbHolder.db)),
}));

import { getSoA, listInstalledFrameworks } from '@/app-layer/usecases/soa';
import { makeRequestContext } from '../../helpers/make-context';

interface ControlRow {
    id: string;
    code: string;
    name: string;
    status: string;
    applicability: string;
    applicabilityJustification: string | null;
    ownerUserId: string | null;
    owner: { name: string | null } | null;
    frequency: string | null;
    deletedAt: Date | null;
    exceptions: { expiresAt: Date | null }[];
}
interface LinkRow {
    requirementId: string;
    applicability: string | null;
    applicabilityJustification: string | null;
    control: ControlRow;
}

const mockDbHolder: { db: unknown } = { db: null };
const ctx = makeRequestContext('ADMIN');
const FW = { id: 'fw-1', key: 'ISO27001', name: 'ISO 27001', version: '2022' };

function control(over: Partial<ControlRow> = {}): ControlRow {
    return {
        id: 'c1',
        code: 'A.5.1',
        name: 'Control One',
        status: 'IMPLEMENTED',
        applicability: 'APPLICABLE',
        applicabilityJustification: null,
        ownerUserId: null,
        owner: null,
        frequency: null,
        deletedAt: null,
        exceptions: [],
        ...over,
    };
}
function link(requirementId: string, c: ControlRow, applicability: string | null = null): LinkRow {
    return { requirementId, applicability, applicabilityJustification: null, control: c };
}

function buildDb(opts: {
    links: LinkRow[];
    framework?: typeof FW | { id: string; key: string; name: string; version: string | null };
    evidence?: { controlId: string | null; _count: { id: number } }[];
    tasks?: { controlId: string | null; _count: { id: number } }[];
}) {
    return {
        framework: {
            findMany: jest.fn().mockResolvedValue([]),
            findFirst: jest.fn().mockResolvedValue(opts.framework ?? FW),
        },
        frameworkRequirement: {
            findMany: jest.fn().mockResolvedValue([
                { id: 'r1', code: 'A.5.1', title: 'Policies', section: null, category: 'Organisational', sortOrder: 0 },
            ]),
        },
        controlRequirementLink: { findMany: jest.fn().mockResolvedValue(opts.links) },
        tenant: { findUnique: jest.fn().mockResolvedValue(null) },
        evidenceControlLink: { groupBy: jest.fn().mockResolvedValue(opts.evidence ?? []) },
        task: { groupBy: jest.fn().mockResolvedValue(opts.tasks ?? []) },
        controlTestRun: { findMany: jest.fn().mockResolvedValue([]) },
    };
}

beforeEach(() => {
    jest.clearAllMocks();
});

describe('listInstalledFrameworks', () => {
    it('qualifies a versioned framework name and leaves an unversioned one bare', async () => {
        mockDbHolder.db = {
            framework: {
                findMany: jest.fn().mockResolvedValue([
                    { key: 'ISO27001', name: 'ISO 27001', version: '2022', kind: 'ISO' },
                    { key: 'SOC2', name: 'SOC 2', version: null, kind: 'SOC' },
                ]),
            },
        };
        const out = await listInstalledFrameworks(ctx);
        expect(out.map((f) => f.name)).toEqual(['ISO 27001:2022', 'SOC 2']);
        expect(out.map((f) => f.key)).toEqual(['ISO27001', 'SOC2']);
    });
});

describe('getSoA', () => {
    it('reads the link override before the control applicability', async () => {
        // The control is N/A globally, but APPLICABLE for this framework.
        mockDbHolder.db = buildDb({ links: [link('r1', control({ applicability: 'NOT_APPLICABLE' }), 'APPLICABLE')] });
        const soa = await getSoA(ctx, { framework: 'ISO27001' });
        const [entry] = soa.entries;
        expect(entry.applicable).toBe(true);
        expect(entry.mappedControls[0].applicability).toBe('APPLICABLE');
        expect(entry.verdict).toBe('implemented');
        expect(soa.summary.applicable).toBe(1);
        expect(soa.summary.implemented).toBe(1);
        // No tenant row: the slug is empty, never undefined.
        expect(soa.tenantSlug).toBe('');
    });

    it('marks a gapping control with an in-force exception EXCEPTED until the earliest expiry', async () => {
        const later = new Date('2027-03-01T00:00:00.000Z');
        const earlier = new Date('2027-01-15T00:00:00.000Z');
        mockDbHolder.db = buildDb({
            links: [
                link('r1', control({ id: 'c1', status: 'IN_PROGRESS', exceptions: [{ expiresAt: later }] })),
                link('r1', control({ id: 'c2', status: 'NOT_STARTED', exceptions: [{ expiresAt: earlier }] })),
            ],
        });
        const soa = await getSoA(ctx, { framework: 'ISO27001' });
        const [entry] = soa.entries;
        expect(entry.verdict).toBe('excepted');
        expect(entry.exceptedUntil).toBe('2027-01-15T00:00:00.000Z');
        expect(soa.summary.excepted).toBe(1);
        expect(soa.summary.implemented).toBe(0);
    });

    it('leaves exceptedUntil null when no in-force exception carries an expiry', async () => {
        mockDbHolder.db = buildDb({
            links: [link('r1', control({ status: 'IN_PROGRESS', exceptions: [{ expiresAt: null }] }))],
        });
        const [entry] = (await getSoA(ctx, { framework: 'ISO27001' })).entries;
        expect(entry.verdict).toBe('excepted');
        expect(entry.exceptedUntil).toBeNull();
    });

    it('ignores an exception on a control the link makes NOT_APPLICABLE when dating the exception', async () => {
        const expiry = new Date('2027-05-01T00:00:00.000Z');
        mockDbHolder.db = buildDb({
            links: [
                link('r1', control({ id: 'c1', status: 'IN_PROGRESS', exceptions: [{ expiresAt: expiry }] })),
                // N/A for this framework by override: its exception does not date the requirement.
                link(
                    'r1',
                    control({ id: 'c2', status: 'NOT_STARTED', exceptions: [{ expiresAt: new Date('2026-12-31T00:00:00.000Z') }] }),
                    'NOT_APPLICABLE',
                ),
            ],
        });
        const [entry] = (await getSoA(ctx, { framework: 'ISO27001' })).entries;
        expect(entry.verdict).toBe('excepted');
        expect(entry.exceptedUntil).toBe('2027-05-01T00:00:00.000Z');
    });

    it('shows the owner by name, and null for an owner without one', async () => {
        mockDbHolder.db = buildDb({
            links: [
                link('r1', control({ id: 'c1', ownerUserId: 'u-1', owner: { name: 'Maria Petrova' } })),
                link('r1', control({ id: 'c2', ownerUserId: 'u-2', owner: { name: null } })),
            ],
        });
        const [entry] = (await getSoA(ctx, { framework: 'ISO27001' })).entries;
        expect(entry.mappedControls.map((m) => m.owner)).toEqual(['Maria Petrova', null]);
    });

    it('names an unversioned framework bare and skips rollup rows that name no control', async () => {
        mockDbHolder.db = buildDb({
            framework: { id: 'fw-2', key: 'CUSTOM', name: 'Custom Pack', version: null },
            links: [link('r1', control({ id: 'c1' }))],
            evidence: [
                { controlId: null, _count: { id: 7 } },
                { controlId: 'c1', _count: { id: 2 } },
            ],
            tasks: [
                { controlId: null, _count: { id: 9 } },
                { controlId: 'c1', _count: { id: 1 } },
            ],
        });
        const soa = await getSoA(ctx, { framework: 'CUSTOM', includeEvidence: true, includeTasks: true });
        expect(soa.frameworkName).toBe('Custom Pack');
        expect(soa.entries[0].evidenceCount).toBe(2);
        expect(soa.entries[0].openTaskCount).toBe(1);
    });
});
