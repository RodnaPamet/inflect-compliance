/**
 * The evidence-gap projection over SEEDED RANDOM tenants, against two answers
 * it does not share code with.
 *
 *   1. THE PRODUCT ITSELF: the real retention sweep and then the real
 *      stale-review sweep run at the horizon, and the readiness report is read
 *      after each. The controls it newly lists without evidence after the first
 *      are the losses; after the second, the ones due for review.
 *   2. ONE SQL STATEMENT (`tests/helpers/evidence-gap-semi-join.ts`): the same
 *      classes, and the requirements each control reaches, linked or mapped.
 *
 * THE DATES ARE DRAWN FROM THE EDGES: exactly now, exactly the horizon and one
 * millisecond either side, as often as from the days between. Statuses, archive
 * flags, deletions, applicability on the link and on the control, shared
 * evidence, twin framework rows, retired mappings and retired requirements vary
 * with the seed.
 *
 * TWO SEED RANGES. `DEVELOPMENT_SEEDS` is the one the code was corrected
 * against. `HELD_OUT_SEEDS` was fixed before it was first run, and has its own
 * catalogue. A failure there is a finding: correct the code, add the shape to
 * the fixtures, and draw a NEW range, because one that informed a change is no
 * longer held out.
 *
 * This is what replaced the original plan's 60 development and 120 held-out
 * review questions; `docs/reasoning/ROADMAP.md` says why.
 */
import type { MappingStrength } from '@prisma/client';

import { DB_AVAILABLE } from './db-helper';
import { atInstant, evidenceGapFixtures, type EvidenceFields, type RequirementRef } from '../helpers/evidence-gap-fixtures';
import { evidenceGapSemiJoin } from '../helpers/evidence-gap-semi-join';
import { EvidenceGapRepository } from '@/app-layer/repositories/EvidenceGapRepository';
import { prisma } from '@/lib/prisma';
import { generateReadinessReport } from '@/app-layer/usecases/framework';
import { runEvidenceRetentionSweep } from '@/app-layer/jobs/retention';
import { runEvidenceStaleReviewSweep } from '@/app-layer/usecases/evidence-stale-review-sweep';
import { projectEvidenceGaps, type EvidenceGapClass } from '@/app-layer/services/evidence-gap-projection';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(300_000);

const range = (from: number, count: number) => Array.from({ length: count }, (_, i) => from + i);
const DEVELOPMENT_SEEDS = range(1, 20);
const HELD_OUT_SEEDS = range(1001, 40);

const DAY = 86_400_000;
const NOW = new Date('2027-03-01T09:00:00.000Z');
const HORIZONS = [1, 7, 30, 90];
const STRENGTHS: MappingStrength[] = ['EQUAL', 'SUPERSET', 'SUBSET', 'INTERSECT', 'RELATED'];
const CODES = range(1, 8).map((n) => `R.${n}`);

/** mulberry32: small, seeded and the same everywhere. */
function generator(seed: number) {
    let a = seed >>> 0;
    const next = () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
    return {
        int,
        chance: (p: number) => next() < p,
        pick: <T>(items: readonly T[]): T => items[int(0, items.length - 1)],
        some: <T>(items: readonly T[], p: number): T[] => items.filter(() => next() < p),
    };
}
type Random = ReturnType<typeof generator>;

interface Tally {
    tenants: number;
    notAssessed: number;
    controls: number;
    losses: number;
    reviewDue: number;
    pairs: number;
    mismatches: string[];
    reads: number;
    /** Rows the projection read; of the catalogue, which it reads whole, only this suite's. */
    rows: number;
    semiJoinRows: number;
}

const suites: Array<ReturnType<typeof evidenceGapFixtures>> = [];

/** An own framework, a source held in two rows, and a target; the mappings vary with the set. */
async function catalogue(set: string, seed: number) {
    const fx = evidenceGapFixtures(prisma as never, `egrnd-${set}`);
    suites.push(fx);
    const key = (name: string) => `EGRND-${set}-${name}`;
    const own = await fx.framework(key('OWN'), CODES);
    const library = await fx.framework(key('SRC-LIB'), CODES, `urn:egrnd:${set}:src`);
    const twin = await fx.framework(key('SRC'), CODES.slice(0, 5), `urn:egrnd:${set}:src`);
    const target = await fx.framework(key('TGT'), CODES);
    const frameworks = [own, library, twin, target];

    const random = generator(seed);
    let n = 0;
    for (const [from, to] of [[library, target], [target, library], [library, own], [own, target]] as const) {
        const rows: Array<[string, string, string, MappingStrength, Date?]> = [];
        for (const a of CODES) {
            for (const b of random.some(CODES, 0.2)) {
                const id = `m-${String(random.int(0, 9999)).padStart(4, '0')}-${n++}`;
                const retired = random.chance(0.2) ? [new Date(NOW.getTime() + random.pick([-DAY, 0]))] : [];
                rows.push([id, a, b, random.pick(STRENGTHS), ...(retired as [Date?])]);
            }
        }
        await fx.mappings(from, to, rows);
    }
    const all = Object.values(fx.requirements);
    await prisma.frameworkRequirement.updateMany({
        where: { id: { in: random.some(all, 0.08) } },
        data: { deprecatedAt: new Date('2027-01-01T00:00:00Z') },
    });
    return { fx, frameworkKeys: frameworks.map((f) => f.key) };
}

function someDate(random: Random, horizon: Date): Date {
    const edge = random.pick([NOW, horizon]);
    if (random.chance(0.4)) return new Date(edge.getTime() + random.int(-1, 1));
    return new Date(NOW.getTime() + random.int(-5, 60) * DAY);
}

function someEvidence(random: Random, horizon: Date): EvidenceFields {
    return {
        status: random.chance(0.85) ? 'APPROVED' : random.pick(['DRAFT', 'SUBMITTED', 'REJECTED'] as const),
        retentionUntil: random.chance(0.7) ? someDate(random, horizon) : null,
        expiredAt: random.chance(0.3) ? someDate(random, horizon) : null,
        nextReviewDate: random.chance(0.45) ? someDate(random, horizon) : null,
        isArchived: random.chance(0.06),
        deletedAt: random.chance(0.05) ? new Date('2027-01-01T00:00:00Z') : null,
    };
}

/** Whether readiness can see the control: one applicable link to a live requirement. */
async function seenByReadiness(tenantId: string): Promise<Set<string>> {
    const links = await prisma.controlRequirementLink.findMany({
        where: { tenantId, control: { deletedAt: null }, requirement: { deprecatedAt: null } },
        select: { applicability: true, control: { select: { code: true, applicability: true } } },
    });
    return new Set(
        links.filter((l) => (l.applicability ?? l.control.applicability) !== 'NOT_APPLICABLE').map((l) => l.control.code!),
    );
}

async function compareOneTenant(
    { fx, frameworkKeys }: Awaited<ReturnType<typeof catalogue>>,
    set: string,
    seed: number,
    tally: Tally,
): Promise<void> {
    const random = generator(seed);
    const horizonDays = random.pick(HORIZONS);
    const horizon = new Date(NOW.getTime() + horizonDays * DAY);
    const tenantId = await fx.tenant(`egrnd-${set}-${seed}`);
    const requirementIds = Object.values(fx.requirements);
    const controls: string[] = [];
    for (const i of range(0, random.int(4, 10))) {
        const links = random.some(requirementIds, 0.09).map(
            (id): RequirementRef => (random.chance(0.15) ? [id, random.pick(['APPLICABLE', 'NOT_APPLICABLE'] as const)] : id),
        );
        controls.push(await fx.control(tenantId, `C${i}`, links, random.chance(0.12) ? 'NOT_APPLICABLE' : 'APPLICABLE'));
    }
    for (const i of range(0, random.chance(0.1) ? 0 : random.int(4, 16))) {
        await fx.evidence(tenantId, `e${i}`, random.some(controls, 0.18), someEvidence(random, horizon));
    }
    const mismatch = (what: string) => tally.mismatches.push(`seed ${seed} (${horizonDays} days): ${what}`);

    // ── The projection, with what it read counted ──
    const reads = [
        'listQualifyingEvidence', 'listControlEdges', 'listRequirementEdges',
        'listCatalogue', 'listRequirementsByCodes', 'listMappingsFromSources',
    ] as const;
    const spies = reads.map((name) => jest.spyOn(EvidenceGapRepository, name));
    const p = await projectEvidenceGaps(fx.ctx(tenantId), { horizonDays, now: NOW });
    for (const [i, spy] of spies.entries()) {
        for (const result of spy.mock.results) {
            const rows = (await result.value) as ReadonlyArray<{ key?: string }>;
            // Whatever other frameworks the database holds would otherwise be in the figure.
            const own = reads[i] === 'listCatalogue' ? rows.filter((f) => frameworkKeys.includes(f.key!)) : rows;
            tally.rows += own.length;
        }
        spy.mockRestore();
    }
    tally.tenants++;
    tally.controls += controls.length;
    tally.reads += p.reads;
    if (p.status === 'INCOMPLETE') throw new Error('no read may be cut at these sizes');
    if (p.status === 'NOT_ASSESSED') tally.notAssessed++;
    const none: EvidenceGapClass = { controls: [], requirements: [] };
    const losses = p.status === 'COMPLETE' ? { controls: p.controls, requirements: p.requirements } : none;
    const due = p.status === 'COMPLETE' ? p.reviewDue : none;
    tally.losses += losses.controls.length;
    tally.reviewDue += due.controls.length;

    // ── 1. The SQL statement ──
    const sql = await evidenceGapSemiJoin(prisma as never, tenantId, NOW, horizon);
    tally.semiJoinRows += sql.length;
    const flat = (name: string, part: EvidenceGapClass) => [
        ...part.controls.map((c) => `${name} ${c.controlId}`),
        ...part.requirements.flatMap((r) => r.routes.map((route) => `${name} ${route.controlId} ${r.requirementId} ${route.via}`)),
    ];
    const ours = new Set([...flat('LOSS', losses), ...flat('REVIEW_DUE', due)]);
    const theirs = new Set(
        sql.flatMap((r) => [
            `${r.class} ${r.controlId}`,
            ...(r.requirementId ? [`${r.class} ${r.controlId} ${r.requirementId} ${r.via}`] : []),
        ]),
    );
    tally.pairs += theirs.size;
    for (const row of ours) if (!theirs.has(row)) mismatch(`only the projection has ${row}`);
    for (const row of theirs) if (!ours.has(row)) mismatch(`only the SQL has ${row}`);

    // ── 2. The product's own sweeps and readiness report ──
    const missing = (instant: Date) =>
        atInstant(instant, async () => {
            const codes = new Set<string>();
            for (const key of frameworkKeys) {
                const report = await generateReadinessReport(fx.ctx(tenantId), key);
                for (const c of report.controlsMissingEvidence) if (c.code) codes.add(c.code);
            }
            return codes;
        });
    const seen = await seenByReadiness(tenantId);
    const expected = (part: EvidenceGapClass) =>
        part.controls.map((c) => fx.codeOf(c.controlId)).filter((code) => seen.has(code)).sort();
    const added = (after: Set<string>, before: Set<string>) => [...after].filter((c) => !before.has(c)).sort();

    const today = await missing(NOW);
    await runEvidenceRetentionSweep({ now: horizon, tenantId });
    const afterRetention = await missing(horizon);
    await runEvidenceStaleReviewSweep({ now: horizon, tenantId });
    const afterReview = await missing(horizon);
    const same = (what: string, actual: string[], wanted: string[]) => {
        if (actual.join() !== wanted.join()) mismatch(`${what}: the sweeps give [${actual}], the projection [${wanted}]`);
    };
    same('losses', added(afterRetention, today), expected(losses));
    same('due for review', added(afterReview, afterRetention), expected(due));
}

async function run(set: string, seeds: readonly number[]): Promise<Tally> {
    const shared = await catalogue(set, seeds[0]);
    const tally: Tally = {
        tenants: 0, notAssessed: 0, controls: 0, losses: 0, reviewDue: 0, pairs: 0,
        mismatches: [], reads: 0, rows: 0, semiJoinRows: 0,
    };
    for (const seed of seeds) await compareOneTenant(shared, set, seed, tally);
    console.log(
        `[evidence-gap] ${set}: ${tally.tenants} random tenants (${tally.notAssessed} not assessed), ` +
            `${tally.controls} controls, ${tally.losses} losses, ${tally.reviewDue} due for review, ` +
            `${tally.pairs} rows compared with the SQL statement, ${tally.mismatches.length} mismatches; ` +
            `projection ${tally.reads} reads and ${tally.rows} rows, SQL ${tally.tenants} reads and ${tally.semiJoinRows} rows`,
    );
    return tally;
}

describeFn('evidence-gap projection over seeded random tenants', () => {
    afterAll(async () => {
        for (const fx of suites) await fx.cleanup();
        await prisma.$disconnect();
    });

    it.each([
        ['development', DEVELOPMENT_SEEDS],
        ['held-out', HELD_OUT_SEEDS],
    ])('agrees with the sweeps, the readiness report and the SQL statement: %s seeds', async (set, seeds) => {
        const tally = await run(set, seeds);
        expect(tally.mismatches).toEqual([]);
        // Enough of each kind, or agreement says little.
        expect(tally.losses).toBeGreaterThanOrEqual(seeds.length);
        expect(tally.reviewDue).toBeGreaterThanOrEqual(seeds.length / 4);
        expect(tally.controls).toBeGreaterThan(tally.losses + tally.reviewDue);
    });
});
