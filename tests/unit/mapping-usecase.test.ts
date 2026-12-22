/* eslint-disable @typescript-eslint/no-explicit-any -- standard
 * test-mock pattern; per-line typing has poor cost/benefit ratio. */

/**
 * Unit tests for `src/app-layer/usecases/mapping.ts`.
 *
 * Roadmap Q1 — Compliance core. Cross-framework projection layer
 * that joins MappingRepository control rows with the YAML-backed
 * SOC2 / NIS2 catalogues into readiness views.
 *
 * Covers:
 *   - SOC2 readiness fold — controls joined to soc2Codes via mapping
 *     table, IMPLEMENTED counted, evidence (APPROVED-only) counted,
 *     coverage = round(implemented / total * 100).
 *   - NIS2 readiness fold — same shape, but nis2Codes and no
 *     evidence count.
 *   - Zero-coverage safety (coverage = 0 when no controls).
 *   - Read-gate enforcement.
 *
 * Also removes mapping.ts from EXEMPTIONS in the structural ratchet.
 */

jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(async (_ctx: any, fn: (db: any) => any) => fn({})),
}));

jest.mock('@/app-layer/repositories/MappingRepository', () => ({
    MappingRepository: {
        getControlsWithEvidence: jest.fn(),
    },
}));

jest.mock('@/app-layer/libraries', () => ({
    getSOC2Requirements: jest.fn(() => [
        { code: 'CC1.1', title: 'Demonstrates Commitment to Integrity' },
        { code: 'CC2.1', title: 'Internal Communication' },
    ]),
    getNIS2Requirements: jest.fn(() => [
        { code: 'NIS2-21.1', title: 'Risk Management' },
    ]),
    getFrameworkMappings: jest.fn(() => [
        { isoControlId: 'A.5.1', soc2Codes: ['CC1.1'], nis2Codes: ['NIS2-21.1'] },
        { isoControlId: 'A.5.2', soc2Codes: ['CC2.1'], nis2Codes: [] },
    ]),
}));

// Whether SOC 2 / NIS2 are in use is the Frameworks page's own rule; stubbed
// here, keyed by framework key.
const inUseKeys = new Set<string>();
jest.mock('@/app-layer/usecases/framework/coverage', () => ({
    isFrameworkInUse: jest.fn(async (_ctx: unknown, key: string) => inUseKeys.has(key)),
}));

import { MappingRepository } from '@/app-layer/repositories/MappingRepository';
import { getFrameworkMappings } from '@/app-layer/usecases/mapping';
import { makeRequestContext } from '../helpers/make-context';

beforeEach(() => {
    jest.clearAllMocks();
    inUseKeys.clear();
});

const readerCtx = makeRequestContext('READER');

describe('getFrameworkMappings — SOC2 fold', () => {
    it('joins controls to soc2Codes, counts IMPLEMENTED + APPROVED evidence, computes coverage %', async () => {
        (MappingRepository.getControlsWithEvidence as jest.Mock).mockResolvedValue([
            { annexId: 'A.5.1', status: 'IMPLEMENTED', evidence: [{ status: 'APPROVED' }] },
            { annexId: 'A.5.1', status: 'IN_PROGRESS', evidence: [{ status: 'DRAFT' }] },
        ]);

        const res = await getFrameworkMappings(readerCtx);

        const cc1 = res.soc2.find((c: any) => c.code === 'CC1.1')!;
        expect(cc1.controlCount).toBe(2);
        expect(cc1.implementedCount).toBe(1);
        expect(cc1.evidenceCount).toBe(1);
        expect(cc1.coverage).toBe(50); // 1/2 implemented = 50%
    });

    it('returns 0 coverage when no controls map to a requirement (no division by zero)', async () => {
        (MappingRepository.getControlsWithEvidence as jest.Mock).mockResolvedValue([]);

        const res = await getFrameworkMappings(readerCtx);

        const orphan = res.soc2.find((c: any) => c.code === 'CC1.1')!;
        expect(orphan.controlCount).toBe(0);
        expect(orphan.coverage).toBe(0);
    });

    it('counts only APPROVED evidence (DRAFT/SUBMITTED ignored)', async () => {
        (MappingRepository.getControlsWithEvidence as jest.Mock).mockResolvedValue([
            { annexId: 'A.5.1', status: 'IMPLEMENTED', evidence: [
                { status: 'DRAFT' }, { status: 'SUBMITTED' }, { status: 'APPROVED' },
            ] },
        ]);

        const res = await getFrameworkMappings(readerCtx);
        const cc1 = res.soc2.find((c: any) => c.code === 'CC1.1')!;
        expect(cc1.evidenceCount).toBe(1);
    });
});

describe('getFrameworkMappings — NIS2 fold', () => {
    it('joins controls via nis2Codes (skipping mappings with empty nis2Codes)', async () => {
        (MappingRepository.getControlsWithEvidence as jest.Mock).mockResolvedValue([
            { annexId: 'A.5.1', status: 'IMPLEMENTED', evidence: [] },
            { annexId: 'A.5.2', status: 'IMPLEMENTED', evidence: [] }, // soc2 only, skipped by NIS2
        ]);

        const res = await getFrameworkMappings(readerCtx);

        const nis = res.nis2.find((c: any) => c.code === 'NIS2-21.1')!;
        expect(nis.controlCount).toBe(1);
        expect(nis.implementedCount).toBe(1);
        expect(nis.coverage).toBe(100);
    });

    it('returns 0 coverage when no controls map', async () => {
        (MappingRepository.getControlsWithEvidence as jest.Mock).mockResolvedValue([]);
        const res = await getFrameworkMappings(readerCtx);
        const nis = res.nis2.find((c: any) => c.code === 'NIS2-21.1')!;
        expect(nis.coverage).toBe(0);
    });
});

describe('getFrameworkMappings — return shape', () => {
    it('returns { soc2, nis2, mappings } at the top level', async () => {
        (MappingRepository.getControlsWithEvidence as jest.Mock).mockResolvedValue([]);
        const res = await getFrameworkMappings(readerCtx);

        expect(res).toHaveProperty('soc2');
        expect(res).toHaveProperty('nis2');
        expect(res).toHaveProperty('mappings');
        expect(res.mappings).toHaveLength(2);
    });

    it('says whether the workspace already uses SOC 2 and NIS2, under either key', async () => {
        (MappingRepository.getControlsWithEvidence as jest.Mock).mockResolvedValue([]);
        expect((await getFrameworkMappings(readerCtx)).inUse).toEqual({ soc2: false, nis2: false });

        inUseKeys.add('SOC2-2017');
        expect((await getFrameworkMappings(readerCtx)).inUse).toEqual({ soc2: true, nis2: false });

        inUseKeys.add('NIS2');
        expect((await getFrameworkMappings(readerCtx)).inUse).toEqual({ soc2: true, nis2: true });
    });

    it('rejects when caller lacks read permission', async () => {
        const { appPermissions } = makeRequestContext('READER');
        const noReadCtx = makeRequestContext('READER', {
            appPermissions: { ...appPermissions, frameworks: { view: false, install: false } },
        });
        await expect(getFrameworkMappings(noReadCtx)).rejects.toMatchObject({ status: 403 });
    });
});

/**
 * The join has to work on the control shape PRODUCTION creates.
 *
 * Every case above hands the fold controls carrying `annexId: 'A.5.1'`. No
 * control installed from a framework catalogue looks like that:
 * `template-projection.ts` writes `code` and never `annexId`, so a real
 * catalogue control is `{ code: 'A-5.1', annexId: null }`. One ISO clause has
 * three spellings across this codebase — `5.1` on a FrameworkRequirement,
 * `A-5.1` on a ControlTemplate, `A.5.1` in the guidance mapping table — and
 * the fold compared two of them directly.
 *
 * So the readiness view reported zero controls against every SOC 2
 * requirement and every NIS2 area for every tenant whose controls came from
 * the catalogue, which is all of them, while the suite above stayed green.
 * These cases fail without the `parseIsoClause` normalisation.
 */
describe('getFrameworkMappings — catalogue-shaped controls (annexId is null)', () => {
    it('joins a control that carries only a hyphenated code', async () => {
        (MappingRepository.getControlsWithEvidence as jest.Mock).mockResolvedValue([
            { code: 'A-5.1', annexId: null, status: 'IMPLEMENTED', evidence: [{ status: 'APPROVED' }] },
            { code: 'A-5.1', annexId: null, status: 'IN_PROGRESS', evidence: [] },
        ]);

        const res: any = await getFrameworkMappings(readerCtx);
        const cc1 = res.soc2.find((c: any) => c.code === 'CC1.1');

        expect(cc1.controlCount).toBe(2);
        expect(cc1.implementedCount).toBe(1);
        expect(cc1.coverage).toBe(50);
    });

    it('joins the same control in the NIS2 fold', async () => {
        (MappingRepository.getControlsWithEvidence as jest.Mock).mockResolvedValue([
            { code: 'A-5.1', annexId: null, status: 'IMPLEMENTED', evidence: [] },
        ]);

        const res: any = await getFrameworkMappings(readerCtx);
        const nis = res.nis2.find((a: any) => a.code === 'NIS2-21.1');

        expect(nis.controlCount).toBe(1);
        expect(nis.coverage).toBe(100);
    });

    it('still joins a hand-created control that carries an annexId', async () => {
        // annexId keeps priority — this is the shape `createControl` writes,
        // and the fix must not trade one population for the other.
        (MappingRepository.getControlsWithEvidence as jest.Mock).mockResolvedValue([
            { code: null, annexId: 'A.5.1', status: 'IMPLEMENTED', evidence: [] },
        ]);

        const res: any = await getFrameworkMappings(readerCtx);
        expect(res.soc2.find((c: any) => c.code === 'CC1.1').controlCount).toBe(1);
    });

    it('does not join a control whose code is not an ISO annex reference', async () => {
        // 'CC5.1' parses to null, so it must not collide with clause 5.1.
        (MappingRepository.getControlsWithEvidence as jest.Mock).mockResolvedValue([
            { code: 'CC5.1', annexId: null, status: 'IMPLEMENTED', evidence: [] },
        ]);

        const res: any = await getFrameworkMappings(readerCtx);
        expect(res.soc2.find((c: any) => c.code === 'CC1.1').controlCount).toBe(0);
    });
});
