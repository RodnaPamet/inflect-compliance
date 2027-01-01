/**
 * Evidence-gap scenarios the first fixtures left out, against a real database.
 *
 *   - THE WORKED EXAMPLE of the original plan: one control, two items lapsing
 *     on 5 and 15 December, seen from 1 December. It holds 2, 1 and 0 items on
 *     1, 10 and 20 December, and is a loss only at the last. The product's own
 *     sweep and readiness report are the oracle; coverage never moves and the
 *     mapped requirement is at most partial.
 *   - THE EXPIRY BOUNDARY: an item whose stamp is exactly the assessment
 *     instant no longer counts, in memory and in the query alike.
 *   - A RETIRED REQUIREMENT, linked directly and as a mapping target.
 *   - A requirement with a control of its own AND a mapping reaching it.
 *   - MUTUAL MAPPINGS keep their labels, and the STRONGEST mapping is named.
 *   - A REVOKED EVIDENCE LINK, through the real usecase.
 *   - THE PANEL'S LIST: what is left out, what still supports a requirement,
 *     the order, the packs a workspace chose, the mappings written for NIS2's
 *     other representation, and what one call is counted as.
 */
import { DB_AVAILABLE } from './db-helper';
import { atInstant, evidenceGapFixtures } from '../helpers/evidence-gap-fixtures';
import { prisma } from '@/lib/prisma';
import { coverageQualifyingEvidenceWhere, isCoverageQualifyingEvidence } from '@/lib/compliance/coverage-evidence';
import * as metrics from '@/lib/observability/metrics';
import {
    computeCoverage,
    computeInheritedCoverage,
    generateReadinessReport,
    getFrameworkEvidenceGaps,
} from '@/app-layer/usecases/framework';
import { unlinkEvidenceFromControl } from '@/app-layer/usecases/evidence';
import { runEvidenceRetentionSweep } from '@/app-layer/jobs/retention';
import { NIS2_FAMILY_URN } from '@/app-layer/domain/mapping-report-alignment';
import { projectEvidenceGaps, qualifiesAtHorizon } from '@/app-layer/services/evidence-gap-projection';
import bg from '../../messages/bg.json';
import en from '../../messages/en.json';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(120_000);

const DAY = 86_400_000;
const NOW = new Date('2026-12-01T12:00:00.000Z');
const inDays = (n: number, from = NOW) => new Date(from.getTime() + n * DAY);

const PREFIX = 'egscn';
const SRC = 'EGSCN-SRC';
const TGT = 'EGSCN-TGT';
const PNL = 'EGSCN-PNL';
const NIS2 = 'EGSCN-NIS2';
const NIS2_LIB = 'EGSCN-NIS2-LIB';
const EXAMPLE = 'egscn-example';
const JOINS = 'egscn-joins';
const PANEL = 'egscn-panel';
const UNLINK = 'egscn-unlink';
const SCOPED = 'egscn-scoped';
const UNSCOPED = 'egscn-unscoped';
const OUTSIDE = 'egscn-outside';
const MIXED = 'egscn-mixed';
const ARTICLES = 'egscn-articles';

const fx = evidenceGapFixtures(prisma as never, PREFIX);
const src = (code: string) => fx.requirements[`${SRC}:${code}`];
const tgt = (code: string) => fx.requirements[`${TGT}:${code}`];
const pnl = (code: string) => fx.requirements[`${PNL}:${code}`];

async function projected(tenantId: string, horizonDays = 30, now = NOW) {
    const p = await projectEvidenceGaps(fx.ctx(tenantId), { horizonDays, now });
    if (p.status !== 'COMPLETE') throw new Error(`expected COMPLETE, got ${p.status}`);
    return p;
}

async function panel(tenantId: string, key: string, now = NOW) {
    const answer = await getFrameworkEvidenceGaps(fx.ctx(tenantId), key, { now });
    if (!answer.enabled) throw new Error('expected the panel to be enabled');
    return answer;
}

describeFn('evidence-gap scenarios', () => {
    beforeAll(async () => {
        const source = await fx.framework(SRC, ['S.1', 'S.2', 'S.3', 'S.4', 'S.5', 'S.6', 'S.7', 'S.8', 'S.DEP']);
        const target = await fx.framework(TGT, ['T.1', 'T.2', 'T.4', 'T.5', 'T.DEP', 'T.7']);
        const own = await fx.framework(PNL, ['P.1', 'P.2', 'P.3', 'P.4', 'P.5', 'P.6']);
        const nis2 = await fx.framework(NIS2, ['Art.21(2)(a)', 'Art.20(1)'], NIS2_FAMILY_URN);
        const nis2Library = await fx.framework(NIS2_LIB, ['NIS2-RM', 'NIS2-GOV'], NIS2_FAMILY_URN);
        await prisma.frameworkRequirement.updateMany({
            where: { id: { in: [src('S.DEP'), tgt('T.DEP')] } },
            data: { deprecatedAt: new Date('2026-06-01T00:00:00Z') },
        });

        await fx.mappings(source, target, [
            ['m-example', 'S.1', 'T.1', 'EQUAL'],
            ['a-related', 'S.2', 'T.2', 'RELATED'],
            ['y-equal', 'S.3', 'T.2', 'EQUAL'],
            ['z-equal', 'S.8', 'T.2', 'EQUAL'],
            ['m-forth', 'S.4', 'T.4', 'EQUAL'],
            ['m-both', 'S.5', 'T.5', 'EQUAL'],
            ['m-to-dep', 'S.6', 'T.DEP', 'EQUAL'],
            ['m-from-dep', 'S.DEP', 'T.7', 'EQUAL'],
        ]);
        await fx.mappings(target, source, [['m-back', 'T.4', 'S.4', 'EQUAL']]);
        await fx.mappings(source, own, [
            ['p4', 'S.7', 'P.4', 'SUPERSET'],
            ['p5', 'S.7', 'P.5', 'SUPERSET'],
            ['p6', 'S.7', 'P.6', 'SUPERSET'],
        ]);
        await fx.mappings(nis2Library, own, [['nis2-out', 'NIS2-RM', 'P.1', 'INTERSECT'], ['nis2-out-part', 'NIS2-GOV', 'P.2', 'EQUAL']]);
        await fx.mappings(source, nis2Library, [['nis2-in', 'S.7', 'NIS2-RM', 'INTERSECT'], ['nis2-in-part', 'S.7', 'NIS2-GOV', 'SUBSET']]);
        expect(nis2.id).not.toBe(nis2Library.id);

        // ── The worked example ──
        await fx.tenant(EXAMPLE);
        const x = await fx.control(EXAMPLE, 'X', [src('S.1')]);
        await fx.evidence(EXAMPLE, 'lapses on 5 December', [x], { retentionUntil: new Date('2026-12-05T00:00:00Z') });
        await fx.evidence(EXAMPLE, 'lapses on 15 December', [x], { retentionUntil: new Date('2026-12-15T00:00:00Z') });
        const witness = await fx.control(EXAMPLE, 'KEEP', []);
        await fx.evidence(EXAMPLE, 'never lapses', [witness]);

        // ── Joins ──
        await fx.tenant(JOINS);
        const lapses = { retentionUntil: inDays(5) };
        const twoRoutes = await fx.control(JOINS, 'TWO', [src('S.2'), src('S.3'), src('S.8')]);
        const mutual = await fx.control(JOINS, 'MUTUAL', [src('S.4')]);
        const through = await fx.control(JOINS, 'THROUGH', [src('S.5')]);
        const itself = await fx.control(JOINS, 'ITSELF', [tgt('T.5')]);
        const retired = await fx.control(JOINS, 'RETIRED', [src('S.DEP'), src('S.6')]);
        await fx.evidence(JOINS, 'all lapse', [twoRoutes, mutual, through, retired], lapses);
        await fx.evidence(JOINS, 'kept', [itself]);

        // ── The panel's list ──
        await fx.tenant(PANEL, { panel: true });
        const loseTen = await fx.control(PANEL, 'L10', [pnl('P.1')]);
        const loseFive = await fx.control(PANEL, 'L05', [pnl('P.2')]);
        const loseThree = await fx.control(PANEL, 'L03', [pnl('P.3')]);
        const loseOne = await fx.control(PANEL, 'L01', [src('S.7')]);
        const kept1 = await fx.control(PANEL, 'K1', [pnl('P.2'), pnl('P.5')]);
        const kept2 = await fx.control(PANEL, 'K2', [pnl('P.2')]);
        const keptNotApplicable = await fx.control(PANEL, 'KN', [[pnl('P.2'), 'NOT_APPLICABLE'], [pnl('P.4'), 'NOT_APPLICABLE']]);
        const due = await fx.control(PANEL, 'DUE', [pnl('P.2'), pnl('P.6')]);
        const onNis2 = await fx.control(PANEL, 'N1', [fx.requirements[`${NIS2}:Art.21(2)(a)`]]);
        await fx.evidence(PANEL, 'ten days', [loseTen], { retentionUntil: inDays(10) });
        await fx.evidence(PANEL, 'five days', [loseFive], { retentionUntil: inDays(5) });
        await fx.evidence(PANEL, 'three days', [loseThree], { retentionUntil: inDays(3) });
        await fx.evidence(PANEL, 'one day', [loseOne], { retentionUntil: inDays(1) });
        await fx.evidence(PANEL, 'kept', [kept1, kept2, keptNotApplicable, onNis2]);
        await fx.evidence(PANEL, 'due', [due], { nextReviewDate: inDays(8) });

        await fx.tenant(UNLINK, { panel: true });

        // ── One requirement, a control linked to it and one a mapping brings, both losing ──
        await fx.tenant(MIXED, { panel: true });
        const linked = await fx.control(MIXED, 'LINKED', [pnl('P.4')]);
        const mapped = await fx.control(MIXED, 'MAPPED', [src('S.7')]);
        await fx.evidence(MIXED, 'both lapse', [linked, mapped], lapses);
        // P.2 has one control that loses its evidence and one whose evidence only passes its review date.
        await fx.evidence(MIXED, 'lapses', [await fx.control(MIXED, 'LOSES', [pnl('P.2')])], { retentionUntil: inDays(10) });
        await fx.evidence(MIXED, 'due', [await fx.control(MIXED, 'REVIEW', [pnl('P.2')])], { nextReviewDate: inDays(20) });

        // ── Controls on two NIS2 articles, both losing ──
        await fx.tenant(ARTICLES, { panel: true });
        await fx.evidence(ARTICLES, 'both lapse', [
            await fx.control(ARTICLES, 'WHOLE', [fx.requirements[`${NIS2}:Art.21(2)(a)`]]),
            await fx.control(ARTICLES, 'PART', [fx.requirements[`${NIS2}:Art.20(1)`]]),
        ], lapses);

        // ── Two packs; one tenant chose the one citing P.1 ──
        for (const code of ['P.1', 'P.3']) {
            const pack = await prisma.frameworkPack.create({
                data: { key: `${PREFIX}-pack-${code}`, name: code, frameworkId: own.id },
            });
            const template = await prisma.controlTemplate.create({
                data: { code: `${PREFIX}-tpl-${code}`, title: code },
            });
            await prisma.controlTemplateRequirementLink.create({
                data: { templateId: template.id, requirementId: pnl(code) },
            });
            await prisma.packTemplateLink.create({ data: { packId: pack.id, templateId: template.id } });
        }
        for (const tenantId of [SCOPED, UNSCOPED]) {
            await fx.tenant(tenantId, { panel: true });
            const inside = await fx.control(tenantId, 'IN', [pnl('P.1')]);
            const outside = await fx.control(tenantId, 'OUT', [pnl('P.3')]);
            await fx.evidence(tenantId, 'lapses', [inside, outside], lapses);
        }
        // The same choice, with only the control outside it losing evidence.
        await fx.tenant(OUTSIDE, { panel: true });
        await fx.evidence(OUTSIDE, 'kept', [await fx.control(OUTSIDE, 'IN', [pnl('P.1')])]);
        await fx.evidence(OUTSIDE, 'lapses', [await fx.control(OUTSIDE, 'OUT', [pnl('P.3')])], lapses);
        const chosen = await prisma.frameworkPack.findUniqueOrThrow({ where: { key: `${PREFIX}-pack-P.1` } });
        await prisma.tenantFrameworkPack.createMany({
            data: [SCOPED, OUTSIDE].map((tenantId) => ({ tenantId, frameworkId: own.id, packId: chosen.id })),
        });
    });

    afterAll(async () => {
        await fx.cleanup();
        await prisma.$disconnect();
    });

    describe('the worked example: items lapsing on 5 and 15 December, seen from the 1st', () => {
        const codes = (rows: ReadonlyArray<{ controlId: string }>) => rows.map((c) => fx.codeOf(c.controlId));

        it('is no loss one or ten days out, and is one twenty days out, with both items as its witness', async () => {
            for (const horizonDays of [1, 9]) {
                const p = await projected(EXAMPLE, horizonDays);
                expect(p.controls).toEqual([]);
                expect(p.counts).toMatchObject({ supportedNow: 2, supportedAtHorizon: 2, qualifyingEvidenceNow: 3 });
            }
            const p = await projected(EXAMPLE, 19);
            expect(codes(p.controls)).toEqual(['X']);
            expect(p.controls[0]).toMatchObject({ supportNow: 2, lapsesAt: '2026-12-15T00:00:00.000Z' });
            expect(p.controls[0].evidence.map((e) => [e.retentionUntil, e.cause])).toEqual([
                ['2026-12-05T00:00:00.000Z', 'RETENTION_SWEEP'],
                ['2026-12-15T00:00:00.000Z', 'RETENTION_SWEEP'],
            ]);
            expect(p.requirements.map((r) => [r.code, r.via])).toEqual([['S.1', 'DIRECT'], ['T.1', 'INHERITED']]);
        });

        it('the real sweep and readiness report agree at each date, and no coverage figure moves', async () => {
            const readAt = (instant: Date) =>
                atInstant(instant, async () => {
                    const ctx = fx.ctx(EXAMPLE);
                    const items = await prisma.evidence.count({
                        where: {
                            tenantId: EXAMPLE,
                            ...coverageQualifyingEvidenceWhere(instant),
                            evidenceControlLinks: { some: { control: { code: 'X' } } },
                        },
                    });
                    const { controlsMissingEvidence } = await generateReadinessReport(ctx, SRC);
                    const inherited = await computeInheritedCoverage(ctx, TGT);
                    return {
                        items,
                        missing: controlsMissingEvidence.map((c) => c.code),
                        mappedStatus: inherited.requirements.find((r) => r.code === 'T.1')?.status,
                        coverage: await computeCoverage(ctx, SRC),
                    };
                });
            const seen = [];
            for (const date of ['2026-12-01', '2026-12-10', '2026-12-20']) {
                const instant = new Date(`${date}T12:00:00Z`);
                await runEvidenceRetentionSweep({ now: instant, tenantId: EXAMPLE });
                seen.push(await readAt(instant));
            }
            expect(seen.map((s) => s.items)).toEqual([2, 1, 0]);
            expect(seen.map((s) => s.missing)).toEqual([[], [], ['X']]);
            expect(seen.map((s) => s.mappedStatus)).toEqual(Array(3).fill('PARTIALLY_COVERED'));
            expect(seen[1].coverage).toEqual(seen[0].coverage);
            expect(seen[2].coverage).toEqual(seen[0].coverage);
        });
    });

    it('an item stops counting at the very instant of its expiry stamp, in memory and in the query', async () => {
        const horizon = inDays(30);
        const tenantId = await fx.tenant('egscn-boundary');
        const at = { expiredAt: NOW };
        const justAfter = { expiredAt: new Date(NOW.getTime() + 1) };
        const atHorizon = { expiredAt: horizon };
        const justAfterHorizon = { expiredAt: new Date(horizon.getTime() + 1) };
        const ids: Record<string, string> = {};
        for (const [name, fields] of Object.entries({ at, justAfter, atHorizon, justAfterHorizon })) {
            const c = await fx.control(tenantId, name, [src('S.1')]);
            ids[await fx.evidence(tenantId, name, [c], fields)] = name;
        }
        const rows = await prisma.evidence.findMany({ where: { tenantId } });
        for (const instant of [NOW, horizon]) {
            const queried = await prisma.evidence.findMany({
                where: { tenantId, ...coverageQualifyingEvidenceWhere(instant) },
                select: { id: true },
            });
            const names = (list: ReadonlyArray<{ id: string }>) => list.map((e) => ids[e.id]).sort();
            expect(names(rows.filter((e) => isCoverageQualifyingEvidence(e, instant)))).toEqual(names(queried));
            expect(names(queried)).toEqual(
                instant === NOW ? ['atHorizon', 'justAfter', 'justAfterHorizon'] : ['justAfterHorizon'],
            );
        }
        const byName = Object.fromEntries(rows.map((e) => [ids[e.id], qualifiesAtHorizon(e, NOW, horizon)]));
        expect(byName).toEqual({ at: false, justAfter: false, atHorizon: false, justAfterHorizon: true });
        const p = await projected(tenantId);
        // `at` holds nothing now, so it is no loss: it never had support to lose.
        expect(p.controls.map((c) => fx.codeOf(c.controlId))).toEqual(['justAfter', 'atHorizon']);
        expect(p.counts.supportedNow).toBe(3);
    });

    it('a retired requirement is reached by nothing, linked or mapped, and passes nothing on', async () => {
        const p = await projected(JOINS);
        const reachedBy = p.requirements
            .filter((r) => r.controlIds.some((id) => fx.codeOf(id) === 'RETIRED'))
            .map((r) => r.code);
        // Linked to S.DEP (retired, mapped onto T.7) and S.6 (mapped onto the retired T.DEP).
        expect(reachedBy).toEqual(['S.6']);
        expect(p.controls.map((c) => fx.codeOf(c.controlId))).toContain('RETIRED');

        // Today's coverage outputs leave both out too.
        await atInstant(NOW, async () => {
            const coverage = await computeCoverage(fx.ctx(JOINS), SRC);
            expect(coverage.controlMappings.map((m) => m.requirementCode)).not.toContain('S.DEP');
            const inherited = await computeInheritedCoverage(fx.ctx(JOINS), TGT);
            expect(inherited.requirements.map((r) => r.code)).not.toContain('T.DEP');
            expect(inherited.requirements.find((r) => r.code === 'T.7')?.status ?? 'NOT_COVERED').toBe('NOT_COVERED');
        });
    });

    it('a requirement with a control of its own and a mapping reaching it is DIRECT in the inherited report', async () => {
        await atInstant(NOW, async () => {
            const inherited = await computeInheritedCoverage(fx.ctx(JOINS), TGT);
            const t5 = inherited.requirements.find((r) => r.code === 'T.5')!;
            expect(t5.status).toBe('DIRECT');
            expect(t5.routes.flatMap((r) => r.controls.map((c) => c.code))).toEqual(['THROUGH']);
        });
        // The projection is tenant-wide and lists the mapped route; the panel
        // is what leaves out a requirement whose own control keeps its evidence.
        const t5 = (await projected(JOINS)).requirements.find((r) => r.code === 'T.5')!;
        expect([t5.via, t5.controlIds.map(fx.codeOf)]).toEqual(['INHERITED', ['THROUGH']]);
    });

    it('two requirements mapped onto each other keep their labels: one linked, one mapped, once each', async () => {
        const p = await projected(JOINS);
        const rows = p.requirements.filter((r) => ['S.4', 'T.4'].includes(r.code));
        expect(rows.map((r) => [r.code, r.via, r.controlIds.map(fx.codeOf)])).toEqual([
            ['S.4', 'DIRECT', ['MUTUAL']],
            ['T.4', 'INHERITED', ['MUTUAL']],
        ]);
        expect(rows[0].witness.mapping).toBeUndefined();
    });

    it('names the strongest mapping reaching a requirement, then the lowest id', async () => {
        const t2 = (await projected(JOINS)).requirements.find((r) => r.code === 'T.2')!;
        expect(t2.witness.mapping).toEqual({ id: `${PREFIX}-y-equal`, strength: 'EQUAL' });
        expect(t2.witness.linkedRequirementId).toBe(src('S.3'));
    });

    it('unlinking evidence through the usecase makes the control a loss, then takes it out of the supported set', async () => {
        const c = await fx.control(UNLINK, 'U', [pnl('P.1')]);
        const other = await fx.control(UNLINK, 'V', [pnl('P.3')]);
        const lasting = await fx.evidence(UNLINK, 'lasting', [c, other]);
        const lapsing = await fx.evidence(UNLINK, 'lapsing', [c], { retentionUntil: inDays(5) });
        const read = async () => {
            const p = await projected(UNLINK);
            return [p.controls.map((x) => fx.codeOf(x.controlId)), p.counts.supportedNow];
        };
        expect(await read()).toEqual([[], 2]);
        expect((await panel(UNLINK, PNL)).status).toBe('NO_GAPS');

        await unlinkEvidenceFromControl(fx.ctx(UNLINK), lasting, c);
        expect(await read()).toEqual([['U'], 2]);
        expect((await panel(UNLINK, PNL)).status).toBe('GAPS');

        await unlinkEvidenceFromControl(fx.ctx(UNLINK), lapsing, c);
        expect(await read()).toEqual([[], 1]);
        expect((await panel(UNLINK, PNL)).status).toBe('NO_GAPS');
    });

    describe('the panel’s list', () => {
        it('lists whole losses first, then linked before mapped, the soonest lapse first, and what still supports each', async () => {
            const r = await panel(PANEL, PNL);
            if (r.status !== 'GAPS') throw new Error(`expected GAPS, got ${r.status}`);
            expect(
                r.requirements.map((x) => [
                    x.code, x.via, x.impact, x.stillSupportedBy, x.othersDueForReview, x.controlIds.map(fx.codeOf),
                ]),
            ).toEqual([
                ['P.3', 'DIRECT', 'FULL', 0, 0, ['L03']],
                ['P.1', 'DIRECT', 'FULL', 0, 0, ['L10']],
                // K1 and K2 keep theirs; KN does too, and is marked not applicable here.
                ['P.2', 'DIRECT', 'PARTIAL', 2, 1, ['L05']],
                // The first control to lapse is behind these two: a mapping is never a whole loss.
                ['P.4', 'INHERITED', 'PARTIAL', 0, 0, ['L01']],
                ['P.6', 'INHERITED', 'PARTIAL', 0, 1, ['L01']],
            ]);
            // P.5 is mapped from S.7 as well, and K1 is linked to it and keeps its evidence.
            expect(r.requirements.map((x) => x.code)).not.toContain('P.5');
            expect(r.controls.map((c) => c.code)).toEqual(['L01', 'L03', 'L05', 'L10']);
            expect(r.reviewDue.controls.map((c) => c.code)).toEqual(['DUE']);
            expect(r.reviewDue.requirements.map((x) => [x.code, x.impact, x.stillSupportedBy])).toEqual([
                ['P.6', 'FULL', 0],
                ['P.2', 'PARTIAL', 2],
            ]);
        });

        it('says for each control how it reaches a requirement that has both a linked and a mapped one', async () => {
            const r = await panel(MIXED, PNL);
            if (r.status !== 'GAPS') throw new Error(`expected GAPS, got ${r.status}`);
            const p4 = r.requirements.find((x) => x.code === 'P.4')!;
            expect(p4.via).toBe('DIRECT');
            expect(p4.routes.map((x) => x.controlId)).toEqual(p4.controlIds);
            const through = { mapping: { id: `${PREFIX}-p4`, strength: 'SUPERSET' }, linkedRequirement: { frameworkKey: SRC, code: 'S.7' } };
            expect(Object.fromEntries(p4.routes.map(({ controlId, ...route }) => [fx.codeOf(controlId), route]))).toEqual({
                LINKED: { via: 'DIRECT' },
                MAPPED: { via: 'INHERITED', ...through },
            });
            // Nobody keeps P.2's evidence, but one control holds it until a review: not a whole loss.
            const p2 = r.requirements.find((x) => x.code === 'P.2')!;
            expect([p2.impact, p2.stillSupportedBy, p2.othersDueForReview]).toEqual(['PARTIAL', 0, 1]);
            const p5 = r.requirements.find((x) => x.code === 'P.5')!;
            expect([p5.via, p5.routes.map((x) => [fx.codeOf(x.controlId), x.via])]).toEqual(['INHERITED', [['MAPPED', 'INHERITED']]]);
        });

        it('leaves out the requirements of packs the workspace did not choose, as the coverage figure does', async () => {
            const codes = async (tenantId: string) => {
                const r = await panel(tenantId, PNL);
                if (r.status !== 'GAPS') throw new Error(`expected GAPS, got ${r.status}`);
                return [r.requirements.map((x) => x.code), r.controls.map((c) => c.code)];
            };
            expect(await codes(SCOPED)).toEqual([['P.1'], ['IN']]);
            expect(await codes(UNSCOPED)).toEqual([['P.1', 'P.3'], ['IN', 'OUT']]);
            const coverage = await computeCoverage(fx.ctx(SCOPED), PNL);
            expect(coverage.outOfScopeRequirements.map((r) => r.code)).toContain('P.3');
        });

        it('says no gap when only a control outside the chosen packs loses evidence, and the page limits that to the scope', async () => {
            const { controls } = await projected(OUTSIDE);
            expect(controls.map((c) => c.code)).toEqual(['OUT']);
            expect((await panel(OUTSIDE, PNL)).status).toBe('NO_GAPS');
            // So neither language may speak for every control on the framework.
            const said = [en, bg].map((m) => m.frameworks.detail.evidenceGap.noneDescription);
            expect(said).toEqual([
                expect.stringContaining("control linked to this framework's requirements in scope"),
                expect.stringContaining('контрола, свързана с изискванията на тази рамка в обхвата ви'),
            ]);
        });

        it('follows the mappings written for NIS2’s library rows, into its articles and out of them', async () => {
            const mapped = async (tenantId: string, key: string) => {
                const r = await panel(tenantId, key);
                if (r.status !== 'GAPS') throw new Error(`expected GAPS, got ${r.status}`);
                return r.requirements.filter((x) => x.via === 'INHERITED').map((x) => [x.code, x.impact, x.routes.map((route) =>
                    [fx.codeOf(route.controlId), route.mapping?.strength, route.linkedRequirement?.code])]);
            };
            // Out of NIS2: a control on an article that is only part of a row says less than the row's mapping does.
            expect(await mapped(ARTICLES, PNL)).toEqual([
                ['P.1', 'PARTIAL', [['WHOLE', 'INTERSECT', 'Art.21(2)(a)']]],
                ['P.2', 'PARTIAL', [['PART', 'SUBSET', 'Art.20(1)']]],
            ]);
            // Into it: what is inside the whole row may not be inside the part of it.
            expect(await mapped(MIXED, NIS2)).toEqual([
                ['Art.20(1)', 'PARTIAL', [['MAPPED', 'RELATED', 'S.7']]],
                ['Art.21(2)(a)', 'PARTIAL', [['MAPPED', 'INTERSECT', 'S.7']]],
            ]);
            // N1 is linked to one of the two articles and keeps its evidence.
            expect((await mapped(PANEL, NIS2)).map(([code]) => code)).toEqual(['Art.20(1)']);
            // On NIS2's own page, its own articles' controls are linked ones: no mapping of its own reaches it.
            expect(await mapped(ARTICLES, NIS2)).toEqual([]);
            expect((await panel(UNSCOPED, NIS2)).status).toBe('NOT_ASSESSED');

            await atInstant(NOW, async () => {
                const into = await computeInheritedCoverage(fx.ctx(PANEL), NIS2);
                expect(into.requirements.map((r) => [r.code, r.status, r.routes.map((x) => x.requirementCode)])).toEqual([
                    ['Art.21(2)(a)', 'DIRECT', ['S.7']],
                    ['Art.20(1)', 'REVIEW_NEEDED', ['S.7']],
                ]);
            });
        });

        it('counts each call by its outcome with how long it took, and no name or id', async () => {
            const record = jest.spyOn(metrics, 'recordEvidenceGapReport');
            await panel(PANEL, PNL);
            await getFrameworkEvidenceGaps(fx.ctx(JOINS), PNL, { now: NOW });
            await getFrameworkEvidenceGaps(fx.ctx(PANEL), PNL, { now: NOW, caps: { evidence: 1 } });
            await expect(getFrameworkEvidenceGaps(fx.ctx(PANEL), 'NO-SUCH', { now: NOW })).rejects.toMatchObject({ status: 404 });
            await expect(
                getFrameworkEvidenceGaps(fx.ctx(PANEL, 'READER', { userId: 'someone' }), PNL, { now: NOW }),
            ).rejects.toMatchObject({ status: 403 });
            expect(record.mock.calls).toEqual(
                ['GAPS', 'OFF', 'INCOMPLETE', 'NOT_FOUND', 'REFUSED'].map((outcome) => [
                    { outcome, durationMs: expect.any(Number) },
                ]),
            );
            record.mockRestore();
        });
    });
});
