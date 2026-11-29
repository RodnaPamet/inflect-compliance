/**
 * #6016 — the reliance pack's auditing-standards block.
 *
 * The block names, for ISA 610, 500, 530 and 230, what the external auditor
 * evaluates and which fields of the pack are designed to support it. Four
 * things are worth guarding, each one an edit away from being undone:
 *
 *   · EVERY POINTER RESOLVES against a pack the real planner produced, so a
 *     field the planner renames fails here instead of leaving the auditor a
 *     pointer to nothing.
 *   · NO CONFORMANCE CLAIM. Only an auditor applies an ISA; the block never
 *     says anything "conforms to", "complies with" or "meets" a standard, other
 *     than to deny it.
 *   · LIMITS ARE COPIED, NEVER INVENTED: an entry carries only limits the pack
 *     itself carries.
 *   · OUR OWN WORDS, BRIEFLY. The ISAs are copyright IFAC; a sentence-length
 *     ceiling keeps the paraphrase from growing into reproduced text.
 */
import {
    planReliancePack,
    relianceSummaryEntityId,
    type RelianceControlSnapshot,
    type RelianceInput,
    type RelianceSummarySnapshot,
} from '@/lib/agentic/audit-reliance';
import {
    RELIANCE_STANDARD_IDS,
    RELIANCE_STANDARDS_STATEMENT,
    relianceStandardsFor,
} from '@/lib/agentic/audit-reliance-standards';

const HEX = 'a'.repeat(64);

function input(limitsOn: boolean): RelianceInput {
    return {
        cycle: {
            id: 'cyc_1',
            name: 'ISO 42001 2026',
            frameworkKey: 'ISO42001',
            frameworkVersion: '2023',
            periodStartAt: new Date('2026-01-01T00:00:00Z'),
            periodEndAt: new Date('2026-12-31T00:00:00Z'),
        },
        plans: [{ procedureId: 'iam.leaver_timeliness', controlId: 'c_leaver' }],
        controls: new Map([
            ['c_leaver', { id: 'c_leaver', code: 'A.5.16', annexId: null, name: 'Leavers', status: 'IMPLEMENTED', mappedRequirementCodes: ['A.5.16'] }],
        ]),
        workpapers: [
            {
                id: 'wp_1',
                procedureId: 'iam.leaver_timeliness',
                catalogueVersion: 2,
                periodLabel: '2026-07',
                populationCount: 4,
                populationDigest: HEX,
                sampleSize: 2,
                exceptionCount: 0,
                conclusion: 'PASS',
                conclusionBasis: 'ALL_SAMPLED_UNITS_PASSED',
                createdAt: new Date('2026-08-02T06:17:00Z'),
                runControlId: 'c_leaver',
                review: {
                    outcome: limitsOn ? 'PENDING' : 'CONCURRED',
                    unassignedReason: null,
                    dissentCodes: [],
                    samplePercent: 100,
                    samplingEpoch: 'audit-workpaper-review@2026-07',
                    seedFingerprint: HEX,
                    sampledAt: new Date('2026-08-03T09:40:00Z'),
                    reviewedAt: limitsOn ? null : new Date('2026-08-05T10:00:00Z'),
                },
            },
        ],
    };
}

function planned(limitsOn = true) {
    const result = planReliancePack(input(limitsOn));
    if (result.kind !== 'PLAN') throw new Error(`expected a plan, got ${result.reason}`);
    const summary = result.items.find((i) => i.entityId === relianceSummaryEntityId('cyc_1'))!.snapshot as RelianceSummarySnapshot;
    const control = result.items.find((i) => i.entityType === 'CONTROL')!.snapshot as RelianceControlSnapshot;
    return { summary, control };
}

/** Walk `a.b[].c` through a snapshot; true when it reaches a defined value on every branch. */
function resolves(root: unknown, path: string): boolean {
    const step = (node: unknown, parts: string[]): boolean => {
        if (parts.length === 0) return node !== undefined;
        const [head, ...rest] = parts;
        const list = head.endsWith('[]');
        const key = list ? head.slice(0, -2) : head;
        if (typeof node !== 'object' || node === null || !(key in node)) return false;
        const next = (node as Record<string, unknown>)[key];
        if (!list) return step(next, rest);
        return Array.isArray(next) && next.length > 0 && next.every((el) => step(el, rest));
    };
    return step(root, path.split('.'));
}

describe('the auditing-standards block of a reliance pack', () => {
    it('is on the summary item, naming the four standards in order', () => {
        const { summary } = planned();
        expect(summary.schemaVersion).toBe(3);
        expect(summary.standards.entries.map((e) => e.standard)).toEqual([...RELIANCE_STANDARD_IDS]);
        expect(summary.standards.entries.map((e) => e.reference.split(',')[0])).toEqual([
            'ISA 610 (Revised 2013)',
            'ISA 500',
            'ISA 530',
            'ISA 230',
        ]);
    });

    it('points only at fields a planned pack carries', () => {
        const { summary, control } = planned();
        const dangling: string[] = [];
        for (const e of summary.standards.entries) {
            for (const b of e.bases) {
                expect(b.supportedBy.length).toBeGreaterThan(0);
                for (const path of b.supportedBy) {
                    const [scope, ...rest] = path.split('.');
                    const root = scope === 'summary' ? summary : scope === 'control' ? control : undefined;
                    if (!root || !resolves(root, rest.join('.'))) dangling.push(`${e.standard}/${b.id}: ${path}`);
                }
            }
        }
        expect(dangling).toEqual([]);
    });

    it('the pointer walk is not vacuous: a field that does not exist is reported', () => {
        const { control } = planned();
        expect(resolves(control, 'reliance.workpapers[].populationDigest')).toBe(true);
        expect(resolves(control, 'reliance.workpapers[].noSuchField')).toBe(false);
        expect(resolves(control, 'reliance.noSuchList[].id')).toBe(false);
    });

    it('copies only the limits the pack carries, and lists none when it carries none that bear', () => {
        const withLimits = planned(true).summary;
        for (const e of withLimits.standards.entries) {
            for (const l of e.packLimits) expect(withLimits.limits).toContain(l);
        }
        const isa610 = withLimits.standards.entries.find((e) => e.standard === 'ISA_610')!;
        expect(isa610.packLimits).toEqual(expect.arrayContaining(['NO_CONCLUDED_REVIEW', 'CATALOGUE_NOT_APPROVED_BY_INTERNAL_AUDIT']));

        expect(relianceStandardsFor([]).entries.every((e) => e.packLimits.length === 0)).toBe(true);
    });

    it('claims no conformance: it says the pack is designed to support an evaluation, and that relying is the auditor’s call', () => {
        const block = relianceStandardsFor([]);
        expect(block.statement).toBe(RELIANCE_STANDARDS_STATEMENT);
        expect(block.statement).toMatch(/Whether to rely is the auditor’s conclusion/);
        expect(block.statement).toMatch(/nothing here states that the pack, the tenant or Inflect meets any standard/);
        const prose = block.entries.flatMap((e) => [e.reference, e.evaluates, ...e.bases.map((b) => b.statement)]);
        const claims = prose.filter((p) => /conform|complies|compliant|meets the standard|in accordance with/i.test(p));
        expect(claims).toEqual([]);
    });

    it('keeps each sentence short and its own, and no two alike', () => {
        const block = relianceStandardsFor([]);
        const sentences = block.entries.flatMap((e) => [e.evaluates, ...e.bases.map((b) => b.statement)]);
        for (const s of sentences) {
            expect(s.length).toBeGreaterThan(40);
            expect(s.length).toBeLessThan(260);
        }
        expect(new Set(sentences).size).toBe(sentences.length);
        const ids = block.entries.flatMap((e) => e.bases.map((b) => `${e.standard}/${b.id}`));
        expect(new Set(ids).size).toBe(ids.length);
    });
});
