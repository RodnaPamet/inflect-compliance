/**
 * Framework coverage + readiness: a framework scoped to chosen packs reports
 * the rest as "not in chosen packs" (never unmapped) in both CSV exports, the
 * readiness report counts EXCEPTED requirements apart from gaps, tolerates a
 * control with no tasks or evidence loaded, and blank cells never print
 * "null". isFrameworkInUse answers false for an empty or fully out-of-scope
 * framework without reading a link.
 */
const mockPrisma = {
    framework: { findUnique: jest.fn(), findFirst: jest.fn() },
    frameworkRequirement: { findMany: jest.fn() },
    controlTemplate: { findMany: jest.fn() },
};
const mockTenantDb = {
    controlRequirementLink: { findMany: jest.fn(), findFirst: jest.fn() },
    control: { findMany: jest.fn() },
    frameworkPack: { count: jest.fn() },
    tenantFrameworkPack: { findMany: jest.fn() },
};

jest.mock('@/lib/prisma', () => ({
    __esModule: true,
    prisma: mockPrisma,
    default: mockPrisma,
}));
jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(async (_ctx: unknown, cb: (db: unknown) => unknown) => cb(mockTenantDb)),
}));

import {
    computeCoverage,
    exportCoverageData,
    exportReadinessReport,
    generateReadinessReport,
    isFrameworkInUse,
    listTemplates,
} from '@/app-layer/usecases/framework/coverage';
import { makeRequestContext } from '../../helpers/make-context';

const ctx = makeRequestContext('ADMIN');
/** One CSV line as `toCsv` writes it: every cell quoted. */
const row = (...cells: string[]) => cells.map((c) => `"${c}"`).join(',');
// `key:<key>` family: no sibling representation is looked up.
const FW = { id: 'fw-1', key: 'CUSTOM', name: 'Custom', version: '1' };

interface Req {
    id: string;
    code: string;
    title: string;
    section: string | null;
    category: string | null;
}
function req(id: string, code: string, over: Partial<Req> = {}): Req {
    return { id, code, title: `Title ${code}`, section: null, category: null, ...over };
}

/** Workspace chose ONE of two packs, holding the given requirement codes. */
function choosePack(codes: string[]) {
    mockTenantDb.frameworkPack.count.mockResolvedValue(2);
    mockTenantDb.tenantFrameworkPack.findMany.mockResolvedValue([
        {
            pack: {
                key: 'core',
                templateLinks: [
                    {
                        template: {
                            requirementLinks: codes.map((code) => ({ requirement: { code, frameworkId: FW.id } })),
                        },
                    },
                ],
            },
        },
    ]);
}

beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.framework.findFirst.mockResolvedValue(FW);
    mockTenantDb.frameworkPack.count.mockResolvedValue(1);
    mockTenantDb.tenantFrameworkPack.findMany.mockResolvedValue([]);
    mockTenantDb.controlRequirementLink.findMany.mockResolvedValue([]);
    mockTenantDb.control.findMany.mockResolvedValue([]);
});

describe('isFrameworkInUse', () => {
    it('is false for a framework with no live requirements, reading no link', async () => {
        mockPrisma.frameworkRequirement.findMany.mockResolvedValue([]);
        await expect(isFrameworkInUse(ctx, 'CUSTOM')).resolves.toBe(false);
        expect(mockTenantDb.controlRequirementLink.findFirst).not.toHaveBeenCalled();
    });

    it('is false when none of its requirements is in the chosen packs', async () => {
        mockPrisma.frameworkRequirement.findMany.mockResolvedValue([req('r1', 'A.1')]);
        choosePack(['OTHER']);
        await expect(isFrameworkInUse(ctx, 'CUSTOM')).resolves.toBe(false);
        expect(mockTenantDb.controlRequirementLink.findFirst).not.toHaveBeenCalled();
    });
});

describe('listTemplates', () => {
    it('matches the section filter against a requirement category when it has no section', async () => {
        mockPrisma.controlTemplate.findMany.mockResolvedValue([
            {
                id: 't-1', code: 'T1', title: 'One', description: null, category: null, defaultFrequency: null, isGlobal: true,
                tasks: [], packLinks: [],
                requirementLinks: [{ requirement: { code: 'A.1', title: 'A', section: null, category: 'People', framework: { key: 'CUSTOM', name: 'Custom' } } }],
            },
            {
                id: 't-2', code: 'T2', title: 'Two', description: null, category: null, defaultFrequency: null, isGlobal: true,
                tasks: [], packLinks: [],
                requirementLinks: [{ requirement: { code: 'A.2', title: 'B', section: null, category: 'Assets', framework: { key: 'CUSTOM', name: 'Custom' } } }],
            },
        ]);
        const out = await listTemplates(ctx, { section: 'People' });
        expect(out.map((t) => t.code)).toEqual(['T1']);
        expect(out[0].requirements[0].section).toBe('People');
    });
});

describe('exportCoverageData', () => {
    it('returns the coverage itself when no format is named', async () => {
        mockPrisma.frameworkRequirement.findMany.mockResolvedValue([req('r1', 'A.1')]);
        const out = await exportCoverageData(ctx, 'CUSTOM');
        expect(out).toMatchObject({ total: 1, unmapped: 1, mapped: 0 });
    });

    it('lists out-of-scope requirements as not in the chosen packs, and blank cells as empty', async () => {
        mockPrisma.frameworkRequirement.findMany.mockResolvedValue([
            req('r1', 'A.1'),
            req('r2', 'A.2', { category: 'Assets' }),
            req('r3', 'A.3'),
        ]);
        choosePack(['A.1', 'A.3']);
        mockTenantDb.controlRequirementLink.findMany.mockResolvedValue([
            { requirementId: 'r1', control: { id: 'c1', code: null, name: 'Policy set', status: 'IMPLEMENTED' } },
        ]);
        const coverage = await computeCoverage(ctx, 'CUSTOM');
        expect(coverage.total).toBe(2);
        expect(coverage.outOfScope).toBe(1);
        expect(coverage.outOfScopeRequirements).toEqual([{ code: 'A.2', title: 'Title A.2', section: 'Assets' }]);
        expect(coverage.scope).toEqual({ kind: 'CHOSEN_PACKS', packKeys: ['core'] });

        const out = (await exportCoverageData(ctx, 'CUSTOM', 'csv')) as { csv: string; filename: string };
        const lines = out.csv.split(/\r?\n/);
        expect(lines).toContain(row('Mapped', 'A.1', 'Title A.1', '', '', 'Policy set', 'IMPLEMENTED'));
        expect(lines).toContain(row('Unmapped', 'A.3', 'Title A.3', '', '', '', ''));
        expect(lines).toContain(row('Not in chosen packs', 'A.2', 'Title A.2', 'Assets', '', '', ''));
        expect(out.filename).toBe('CUSTOM-coverage.csv');
    });

    it('prints an empty section for an out-of-scope requirement with neither section nor category', async () => {
        mockPrisma.frameworkRequirement.findMany.mockResolvedValue([req('r1', 'A.1'), req('r2', 'A.2')]);
        choosePack(['A.1']);
        const out = (await exportCoverageData(ctx, 'CUSTOM', 'csv')) as { csv: string };
        expect(out.csv.split(/\r?\n/)).toContain(row('Not in chosen packs', 'A.2', 'Title A.2', '', '', '', ''));
    });
});

describe('generateReadinessReport', () => {
    it('counts an excepted requirement apart from gaps, and reads a control with nothing loaded as unevidenced', async () => {
        mockPrisma.frameworkRequirement.findMany.mockResolvedValue([req('r1', 'A.1')]);
        mockTenantDb.controlRequirementLink.findMany.mockResolvedValue([
            {
                requirementId: 'r1',
                applicability: null,
                control: {
                    id: 'c1', code: 'C-1', name: 'Firewall', status: 'IN_PROGRESS', applicability: 'APPLICABLE',
                    applicabilityJustification: null, exceptions: [{ id: 'ex-1' }],
                    // tasks / evidenceControlLinks not loaded at all
                },
            },
        ]);
        const report = await generateReadinessReport(ctx, 'CUSTOM');
        expect(report.summary.exceptedRequirements).toBe(1);
        expect(report.summary.gapRequirements).toBe(0);
        expect(report.summary.implementedRequirements).toBe(0);
        expect(report.controlsMissingEvidence).toEqual([{ code: 'C-1', name: 'Firewall', status: 'IN_PROGRESS' }]);
        expect(report.overdueTasks).toEqual([]);
    });

    it('reports an out-of-scope requirement by its category', async () => {
        mockPrisma.frameworkRequirement.findMany.mockResolvedValue([req('r1', 'A.1'), req('r2', 'A.2', { category: 'Assets' })]);
        choosePack(['A.1']);
        const report = await generateReadinessReport(ctx, 'CUSTOM');
        expect(report.outOfScopeRequirements).toEqual([{ code: 'A.2', title: 'Title A.2', section: 'Assets' }]);
    });
});

describe('exportReadinessReport', () => {
    it('returns the report itself when no format is named', async () => {
        mockPrisma.frameworkRequirement.findMany.mockResolvedValue([req('r1', 'A.1')]);
        const out = await exportReadinessReport(ctx, 'CUSTOM');
        expect(out).toMatchObject({ coverage: { total: 1, unmapped: 1 } });
    });

    it('writes every row kind with blank cells for a missing section or control code', async () => {
        mockPrisma.frameworkRequirement.findMany.mockResolvedValue([
            req('r1', 'A.1'),
            req('r2', 'A.2'),
            req('r3', 'A.3'),
            req('r4', 'A.4', { section: 'Org' }),
            req('r5', 'A.5'),
        ]);
        choosePack(['A.1', 'A.2', 'A.3']);
        const past = new Date('2020-01-01T00:00:00.000Z');
        mockTenantDb.controlRequirementLink.findMany.mockResolvedValue([
            {
                requirementId: 'r1',
                applicability: 'NOT_APPLICABLE',
                control: {
                    id: 'c1', code: null, name: 'Physical', status: 'NOT_STARTED', applicability: 'APPLICABLE',
                    applicabilityJustification: 'Fully remote', exceptions: [], tasks: [], evidenceControlLinks: [],
                },
            },
            {
                requirementId: 'r2',
                applicability: null,
                control: {
                    id: 'c2', code: null, name: 'Backups', status: 'IN_PROGRESS', applicability: 'APPLICABLE',
                    applicabilityJustification: null, exceptions: [], evidenceControlLinks: [],
                    tasks: [{ id: 't1', status: 'OPEN', dueAt: past, title: 'Test restore' }],
                },
            },
        ]);
        const out = (await exportReadinessReport(ctx, 'CUSTOM', 'csv')) as { csv: string; filename: string };
        const lines = out.csv.split(/\r?\n/);
        expect(lines).toContain(row('', 'Unmapped Requirement', 'A.3', 'Title A.3', '', ''));
        expect(lines).toContain(row('Org', 'Not in Chosen Packs', 'A.4', 'Title A.4', '', ''));
        expect(lines).toContain(row('', 'Not in Chosen Packs', 'A.5', 'Title A.5', '', ''));
        expect(lines).toContain(row('', 'Not Applicable Control', '', 'Physical — Fully remote', 'NOT_APPLICABLE', ''));
        expect(lines).toContain(row('', 'Missing Evidence', '', 'Backups', 'IN_PROGRESS', ''));
        expect(lines).toContain(row('', 'Overdue Task', '', 'Test restore (Backups)', 'OPEN', past.toString()));
        expect(out.filename).toBe('CUSTOM-readiness-report.csv');
    });
});
