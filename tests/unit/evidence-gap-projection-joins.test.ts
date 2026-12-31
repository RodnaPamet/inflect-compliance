/**
 * The evidence-gap projection's joins over fake repository reads: which
 * controls lose their last support by the horizon and why, how losing
 * controls reach requirements directly and through mappings across a
 * framework family, and that a cut read claims no loss at all.
 */
const mockDb = { marker: 'tx' };
jest.mock('@/lib/db-context', () => ({
    ...jest.requireActual('@/lib/db-context'),
    runInTenantContext: (_ctx: unknown, fn: (db: unknown) => unknown) => fn(mockDb),
}));
jest.mock('@/app-layer/repositories/EvidenceGapRepository', () => ({
    EvidenceGapRepository: {
        listQualifyingEvidence: jest.fn(),
        listControlEdges: jest.fn(),
        listRequirementEdges: jest.fn(),
        listCatalogue: jest.fn(),
        listRequirementsByCodes: jest.fn(),
        listMappingsFromSources: jest.fn(),
    },
}));

import { projectEvidenceGaps, qualifiesAtHorizon } from '@/app-layer/services/evidence-gap-projection';
import {
    EvidenceGapRepository,
    type CatalogueRow,
    type ControlRequirementEdgeRow,
    type EvidenceControlEdgeRow,
    type MappingEdgeRow,
    type QualifyingEvidenceRow,
    type RequirementRow,
} from '@/app-layer/repositories/EvidenceGapRepository';
import { makeRequestContext } from '../helpers/make-context';

const repo = jest.mocked(EvidenceGapRepository);
const NOW = new Date('2026-01-01T00:00:00Z');
const ctx = makeRequestContext('ADMIN');

function ev(id: string, over: Partial<QualifyingEvidenceRow> = {}): QualifyingEvidenceRow {
    return { id, status: 'APPROVED', isArchived: false, deletedAt: null, expiredAt: null, retentionUntil: null, nextReviewDate: null, ...over };
}
function evLink(id: string, evidenceId: string, controlId: string, code: string | null): EvidenceControlEdgeRow {
    return { id, evidenceId, controlId, control: { code, name: `Control ${controlId}` } };
}
function reqLink(id: string, controlId: string, requirementId: string, frameworkId: string, code: string): ControlRequirementEdgeRow {
    return { id, controlId, requirementId, requirement: { code, frameworkId } };
}
function mapping(
    id: string,
    source: string,
    target: string,
    frameworkId: string,
    code: string,
    strength: MappingEdgeRow['strength'] = 'EQUAL',
): MappingEdgeRow {
    return { id, sourceRequirementId: source, targetRequirementId: target, strength, targetRequirement: { code, frameworkId } };
}

beforeEach(() => {
    jest.resetAllMocks();
});

describe('qualifiesAtHorizon', () => {
    it('is false for an item that does not qualify now, whatever the horizon', () => {
        expect(qualifiesAtHorizon(ev('e', { status: 'DRAFT' }), NOW, new Date('2026-02-01T00:00:00Z'))).toBe(false);
    });
});

describe('projectEvidenceGaps — empty and cut populations', () => {
    it('is NOT_ASSESSED with no qualifying evidence, stamped with the current time when none is given', async () => {
        repo.listQualifyingEvidence.mockResolvedValue([]);
        const before = Date.now();
        const out = await projectEvidenceGaps(ctx, { horizonDays: 1 });
        expect(out.status).toBe('NOT_ASSESSED');
        const stamped = Date.parse(out.now);
        expect(stamped).toBeGreaterThanOrEqual(before);
        expect(Date.parse(out.horizon) - stamped).toBe(86_400_000);
        expect(repo.listControlEdges).not.toHaveBeenCalled();
    });

    it('is INCOMPLETE, not NOT_ASSESSED, when the evidence read was cut and nothing qualifies in what was read', async () => {
        repo.listQualifyingEvidence.mockResolvedValue([
            ev('e1', { status: 'DRAFT' }),
            ev('e2', { status: 'DRAFT' }),
        ]);
        const out = await projectEvidenceGaps(ctx, { horizonDays: 30, now: NOW, caps: { evidence: 1 } });
        expect(out).toMatchObject({ status: 'INCOMPLETE', truncated: true, truncatedReads: ['evidence'], controls: [] });
        expect(repo.listQualifyingEvidence).toHaveBeenCalledWith(mockDb, ctx, NOW, 2);
    });
});

describe('projectEvidenceGaps — losses and the requirements they reach', () => {
    const catalogue: CatalogueRow[] = [
        { id: 'fw-iso', key: 'ISO27001', name: 'ISO', sourceUrn: 'urn:test:iso' },
        { id: 'fw-nist', key: 'NIST', name: 'NIST', sourceUrn: 'urn:test:nist' },
        { id: 'fw-soc', key: 'SOC2', name: 'SOC 2', sourceUrn: 'urn:test:soc2' },
    ];
    const siblings: RequirementRow[] = [
        { id: 'req-iso-a', frameworkId: 'fw-iso', code: 'A.5.1' },
        { id: 'req-dup1', frameworkId: 'fw-soc', code: 'CC1' },
        { id: 'req-dup2', frameworkId: 'fw-soc', code: 'CC1' },
        // Same family, another obligation: not a sibling of anything lost.
        { id: 'req-other', frameworkId: 'fw-soc', code: 'CC9' },
        // A framework the catalogue does not hold: no family key at all.
        { id: 'req-orphan', frameworkId: 'fw-gone', code: 'A.5.1' },
    ];

    function arrange() {
        repo.listQualifyingEvidence.mockResolvedValue([
            ev('ev-a', { retentionUntil: new Date('2026-01-10T00:00:00Z') }),
            ev('ev-b', { expiredAt: new Date('2026-01-20T00:00:00Z') }),
            ev('ev-c'),
            ev('ev-d', { retentionUntil: new Date('2026-01-05T00:00:00Z') }),
        ]);
        repo.listControlEdges.mockResolvedValue([
            evLink('l4', 'ev-d', 'ctl-1', null),
            evLink('l2', 'ev-b', 'ctl-1', null),
            evLink('l1', 'ev-a', 'ctl-1', null),
            evLink('l3', 'ev-c', 'ctl-2', 'C-2'),
            evLink('l5', 'ev-a', 'ctl-3', 'C-3'),
            // A link to evidence outside the read is never support.
            evLink('lg', 'ev-ghost', 'ctl-9', 'C-9'),
        ]);
        repo.listRequirementEdges.mockResolvedValue([
            reqLink('rl1', 'ctl-1', 'req-iso-a', 'fw-iso', 'A.5.1'),
            reqLink('rl2', 'ctl-3', 'req-iso-a', 'fw-iso', 'A.5.1'),
            reqLink('rl3', 'ctl-1', 'req-x', 'fw-unknown', 'X1'),
            reqLink('rl4', 'ctl-3', 'req-dup1', 'fw-soc', 'CC1'),
            reqLink('rl5', 'ctl-3', 'req-dup2', 'fw-soc', 'CC1'),
        ]);
        repo.listCatalogue.mockResolvedValue(catalogue);
        repo.listRequirementsByCodes.mockResolvedValue(siblings);
        repo.listMappingsFromSources.mockResolvedValue([
            mapping('m1', 'req-iso-a', 'req-nist-1', 'fw-nist', 'PR.1'),
            mapping('m2', 'req-dup1', 'req-nist-1', 'fw-nist', 'PR.1'),
            mapping('m3', 'req-other', 'req-nist-2', 'fw-nist', 'PR.2'),
            mapping('m4', 'req-iso-a', 'req-dup2', 'fw-soc', 'CC1'),
        ]);
    }

    it('names each losing control with every lapsing item, the first to lapse first, and why it lapses', async () => {
        arrange();
        const out = await projectEvidenceGaps(ctx, { horizonDays: 30, now: NOW });
        if (out.status !== 'COMPLETE') throw new Error(`expected COMPLETE, got ${out.status}`);
        expect(out.counts).toEqual({ supportedNow: 3, supportedAtHorizon: 1, qualifyingEvidenceNow: 4 });
        // Soonest first: ctl-3 runs out on 10 January, ctl-1 with its last item on the 20th.
        expect(out.controls.map((c) => c.controlId)).toEqual(['ctl-3', 'ctl-1']);
        expect(out.controls[1]).toEqual({
            controlId: 'ctl-1',
            code: null,
            name: 'Control ctl-1',
            supportNow: 3,
            lapsesAt: '2026-01-20T00:00:00.000Z',
            evidence: [
                { evidenceId: 'ev-d', linkId: 'l4', retentionUntil: '2026-01-05T00:00:00.000Z', expiredAt: null, nextReviewDate: null, cause: 'RETENTION_SWEEP', reviewFirst: false },
                { evidenceId: 'ev-a', linkId: 'l1', retentionUntil: '2026-01-10T00:00:00.000Z', expiredAt: null, nextReviewDate: null, cause: 'RETENTION_SWEEP', reviewFirst: false },
                { evidenceId: 'ev-b', linkId: 'l2', retentionUntil: null, expiredAt: '2026-01-20T00:00:00.000Z', nextReviewDate: null, cause: 'EXPIRY', reviewFirst: false },
            ],
        });
        expect(out.controls[0]).toMatchObject({ controlId: 'ctl-3', code: 'C-3', supportNow: 1, lapsesAt: '2026-01-10T00:00:00.000Z' });
        expect(out.keptControlIds).toEqual(['ctl-2']);
        expect(out.reviewDue).toEqual({ controls: [], requirements: [] });
    });

    it('lists apart a control that keeps its evidence only if it is reviewed, with its own requirements', async () => {
        arrange();
        // ctl-2 rests on ev-c alone, which nothing archives and which falls due for review.
        repo.listQualifyingEvidence.mockResolvedValue([
            ev('ev-a', { retentionUntil: new Date('2026-01-10T00:00:00Z') }),
            ev('ev-b', { expiredAt: new Date('2026-01-20T00:00:00Z') }),
            ev('ev-c', { nextReviewDate: new Date('2026-01-12T00:00:00Z') }),
            // Archived first: a review would not bring it back.
            ev('ev-d', { retentionUntil: new Date('2026-01-05T00:00:00Z'), nextReviewDate: new Date('2026-01-02T00:00:00Z') }),
        ]);
        repo.listRequirementEdges.mockResolvedValue([
            reqLink('rl1', 'ctl-1', 'req-iso-a', 'fw-iso', 'A.5.1'),
            reqLink('rl2', 'ctl-2', 'req-iso-a', 'fw-iso', 'A.5.1'),
            reqLink('rl3', 'ctl-2', 'req-dup1', 'fw-soc', 'CC1'),
        ]);
        const out = await projectEvidenceGaps(ctx, { horizonDays: 30, now: NOW });
        if (out.status !== 'COMPLETE') throw new Error(`expected COMPLETE, got ${out.status}`);

        expect(out.controls.map((c) => c.controlId)).toEqual(['ctl-3', 'ctl-1']);
        expect(out.controls[1].evidence.map((e) => [e.cause, e.reviewFirst])).toEqual([
            ['RETENTION_SWEEP', true], ['RETENTION_SWEEP', false], ['EXPIRY', false],
        ]);
        expect(out.keptControlIds).toEqual([]);
        expect(out.reviewDue.controls).toEqual([
            {
                controlId: 'ctl-2',
                code: 'C-2',
                name: 'Control ctl-2',
                supportNow: 1,
                lapsesAt: '2026-01-12T00:00:00.000Z',
                evidence: [
                    { evidenceId: 'ev-c', linkId: 'l3', retentionUntil: null, expiredAt: null, nextReviewDate: '2026-01-12T00:00:00.000Z', cause: 'REVIEW_DUE', reviewFirst: false },
                ],
            },
        ]);
        // Each class names only its own controls, on a requirement both reach too.
        const pairs = (rows: typeof out.requirements) => rows.map((r) => `${r.code}:${r.controlIds.join('+')}:${r.witness.controlId}`);
        expect(pairs(out.requirements)).toEqual(['A.5.1:ctl-1:ctl-1', 'PR.1:ctl-1:ctl-1', 'CC1:ctl-1:ctl-1']);
        expect(pairs(out.reviewDue.requirements)).toEqual([
            'A.5.1:ctl-2:ctl-2',
            'PR.1:ctl-2:ctl-2',
            'CC1:ctl-2:ctl-2',
            'CC1:ctl-2:ctl-2',
        ]);
        // One read of each kind serves both classes.
        expect(repo.listRequirementEdges).toHaveBeenCalledTimes(1);
        expect(repo.listMappingsFromSources).toHaveBeenCalledTimes(1);
    });

    it('names every date up to the one that ends an item, so the list is in the order of dates it gives', async () => {
        const day = (n: number) => new Date(NOW.getTime() + n * 86_400_000);
        const horizon = day(30);
        const items: Record<string, [Partial<QualifyingEvidenceRow>, day: number, cause: string, reviewFirst: boolean]> = {
            'review-then-archive': [{ retentionUntil: day(25), nextReviewDate: day(1) }, 1, 'RETENTION_SWEEP', true],
            'review-then-expiry': [{ expiredAt: day(20), nextReviewDate: day(2) }, 2, 'EXPIRY', true],
            'expiry-then-archive': [{ retentionUntil: day(25), expiredAt: day(3) }, 3, 'EXPIRY', false],
            'archive-then-expiry': [{ retentionUntil: day(4), expiredAt: day(25) }, 4, 'RETENTION_SWEEP', false],
            'archive-then-review': [{ retentionUntil: day(5), nextReviewDate: day(25) }, 5, 'RETENTION_SWEEP', false],
            'both-at-once': [{ retentionUntil: day(6), expiredAt: day(6), nextReviewDate: day(6) }, 6, 'RETENTION_SWEEP', false],
            // Retention is strict and expiry is not, so only the expiry has happened by the horizon.
            'both-at-the-horizon': [{ retentionUntil: horizon, expiredAt: horizon }, 30, 'EXPIRY', false],
        };
        const names = Object.keys(items);
        repo.listQualifyingEvidence.mockResolvedValue(names.map((name) => ev(name, items[name][0])));
        repo.listControlEdges.mockResolvedValue([...names].reverse().map((name) => evLink(`l-${name}`, name, `c-${name}`, null)));
        repo.listRequirementEdges.mockResolvedValue([]);
        const out = await projectEvidenceGaps(ctx, { horizonDays: 30, now: NOW });
        if (out.status !== 'COMPLETE') throw new Error(`expected COMPLETE, got ${out.status}`);
        expect(out.controls.map(({ lapsesAt, evidence: [e] }) => [e.evidenceId, lapsesAt, e.cause, e.reviewFirst])).toEqual(
            names.map((name) => [name, day(items[name][1]).toISOString(), items[name][2], items[name][3]]),
        );
    });

    it('names the strongest mapping that brings a control to a requirement, then the lowest id', async () => {
        arrange();
        repo.listMappingsFromSources.mockResolvedValue([
            mapping('m1', 'req-iso-a', 'req-nist-1', 'fw-nist', 'PR.1', 'RELATED'),
            mapping('m2', 'req-dup1', 'req-nist-1', 'fw-nist', 'PR.1', 'SUBSET'),
            mapping('m8', 'req-iso-a', 'req-nist-1', 'fw-nist', 'PR.1', 'EQUAL'),
            mapping('m9', 'req-iso-a', 'req-nist-1', 'fw-nist', 'PR.1', 'EQUAL'),
        ]);
        const out = await projectEvidenceGaps(ctx, { horizonDays: 30, now: NOW });
        if (out.status !== 'COMPLETE') throw new Error(`expected COMPLETE, got ${out.status}`);
        const nist = out.requirements.find((r) => r.requirementId === 'req-nist-1')!;
        expect(nist.witness.mapping).toEqual({ id: 'm8', strength: 'EQUAL' });
        expect(nist.routes.map((r) => [r.controlId, r.mapping?.id])).toEqual([['ctl-1', 'm8'], ['ctl-3', 'm8']]);
    });

    it('reaches requirements directly and through mappings, family siblings included, one witness each', async () => {
        arrange();
        const out = await projectEvidenceGaps(ctx, { horizonDays: 30, now: NOW });
        if (out.status !== 'COMPLETE') throw new Error(`expected COMPLETE, got ${out.status}`);
        const byId = new Map(out.requirements.map((r) => [r.requirementId, r] as const));
        expect([...byId.keys()].sort()).toEqual(['req-dup1', 'req-dup2', 'req-iso-a', 'req-nist-1', 'req-x']);

        expect(byId.get('req-iso-a')).toEqual({
            requirementId: 'req-iso-a',
            frameworkKey: 'ISO27001',
            code: 'A.5.1',
            via: 'DIRECT',
            controlIds: ['ctl-1', 'ctl-3'],
            witness: { controlId: 'ctl-1', linkId: 'rl1', linkedRequirementId: 'req-iso-a' },
            routes: [
                { via: 'DIRECT', controlId: 'ctl-1', linkId: 'rl1', linkedRequirementId: 'req-iso-a' },
                { via: 'DIRECT', controlId: 'ctl-3', linkId: 'rl2', linkedRequirementId: 'req-iso-a' },
            ],
        });
        // A framework outside the catalogue is named by its id.
        expect(byId.get('req-x')).toMatchObject({ frameworkKey: 'fw-unknown', via: 'DIRECT', controlIds: ['ctl-1'] });
        // Direct, and also a mapping target: stays DIRECT and gains the inherited controls.
        expect(byId.get('req-dup2')).toMatchObject({
            via: 'DIRECT',
            controlIds: ['ctl-1', 'ctl-3'],
            // Each control is shown by its OWN link where it has one.
            routes: [
                { via: 'INHERITED', controlId: 'ctl-1', mapping: { id: 'm4' } },
                { via: 'DIRECT', controlId: 'ctl-3', linkId: 'rl5' },
            ],
        });
        expect(byId.get('req-nist-1')).toEqual({
            requirementId: 'req-nist-1',
            frameworkKey: 'NIST',
            code: 'PR.1',
            via: 'INHERITED',
            controlIds: ['ctl-1', 'ctl-3'],
            witness: {
                controlId: 'ctl-1',
                linkId: 'rl1',
                linkedRequirementId: 'req-iso-a',
                mapping: { id: 'm1', strength: 'EQUAL' },
            },
            routes: [
                { via: 'INHERITED', controlId: 'ctl-1', linkId: 'rl1', linkedRequirementId: 'req-iso-a', mapping: { id: 'm1', strength: 'EQUAL' } },
                { via: 'INHERITED', controlId: 'ctl-3', linkId: 'rl2', linkedRequirementId: 'req-iso-a', mapping: { id: 'm1', strength: 'EQUAL' } },
            ],
        });
        // A mapping from a requirement no lost control reaches builds no impact.
        expect(byId.has('req-nist-2')).toBe(false);

        // Same framework and code are ordered by requirement id.
        const soc = out.requirements.filter((r) => r.frameworkKey === 'SOC2').map((r) => r.requirementId);
        expect(soc).toEqual(['req-dup1', 'req-dup2']);
        expect(repo.listMappingsFromSources).toHaveBeenCalledWith(
            mockDb,
            ctx,
            ['req-dup1', 'req-dup2', 'req-iso-a'],
            NOW,
            expect.any(Number),
        );
    });
});
