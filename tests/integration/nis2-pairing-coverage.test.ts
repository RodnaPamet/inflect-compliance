/**
 * Both of NIS2's representations count in what a mapping reaches, and in nothing
 * else (owner decisions of 31 December 2026 and 1 January 2027).
 *
 * Two halves, on real rows:
 *
 *   THE RULE, on a small catalogue with one mapping of every strength at both
 *   ends. `computeInheritedCoverage`, the product, must say of every workspace
 *   exactly what `pairedRequirementReach` says, whose rule coverage on two dates
 *   applies too. With `pairs: 'NONE'` the same function gives what the product
 *   said before, so what moved and what did not is read off the two.
 *
 *   THE SHIPPED DATA: NIS2 as a workspace installs it, `nis2-to-iso27001` and
 *   `dora-to-nis2` as the product ships them, beside the comparison report over
 *   the same mappings.
 */
import { readFileSync } from 'fs';
import path from 'path';
import type { Prisma } from '@prisma/client';

import { DB_AVAILABLE } from './db-helper';
import { resetDatabase } from '../helpers/db';
import { evidenceGapFixtures } from '../helpers/evidence-gap-fixtures';
import { REPO_ROOT } from '../helpers/repo-files';
import { canonicalRequirementCode, frameworkFamilyId, ISO27001_FAMILY_URN } from '@/app-layer/domain/framework-representation';
import { alignedCatalogueCodes, NIS2_FAMILY_URN } from '@/app-layer/domain/mapping-report-alignment';
import { importLibraryFromFile } from '@/app-layer/services/library-importer';
import { computeMappingSetHash, importMappingSet, parseMappingSetFile } from '@/app-layer/services/mapping-set-importer';
import { pairedRequirementReach, type MappingBetween, type PairedReach, type PairsFollowed } from '@/app-layer/services/paired-requirement-reach';
import { computeCoverage, computeInheritedCoverage, generateReadinessReport, summariseInheritedReach } from '@/app-layer/usecases/framework';
import { compareInstants } from '@/app-layer/usecases/framework/coverage-history';
import { performGapAnalysis } from '@/app-layer/usecases/gap-analysis';
import { getSoA } from '@/app-layer/usecases/soa';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { INHERITED_REQUIREMENT_CAP } from '@/lib/inherited-reach-bounds';
import { MAPPING_EDGE_CAP } from '@/lib/mapping-edge-cap';
import { prisma } from '@/lib/prisma';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(180_000);

const P = 'nis2pc';
const RANK = { NOT_COVERED: 0, REVIEW_NEEDED: 1, PARTIALLY_COVERED: 2, DIRECT: 3 } as const;

/** Every framework's requirements as the rule takes them, and one workspace's controls. */
async function facts(tenantId: string) {
    const requirements = await prisma.frameworkRequirement.findMany({ include: { framework: true } });
    const ref = new Map(requirements.map((r) => {
        const family = frameworkFamilyId(r.framework);
        return [r.id, { family, code: canonicalRequirementCode(family, r.code) }];
    }));
    const edges = await prisma.requirementMapping.findMany({ where: { OR: [{ validTo: null }, { validTo: { gt: new Date() } }] } });
    const mappings = edges.map((e): MappingBetween => ({ from: ref.get(e.sourceRequirementId)!, to: ref.get(e.targetRequirementId)!, strength: e.strength }));
    const controls = new Map<string, Set<string>>();
    for (const link of await prisma.controlRequirementLink.findMany({ where: { tenantId, control: { deletedAt: null } } })) {
        const { family, code } = ref.get(link.requirementId)!;
        controls.set(`${family}::${code}`, (controls.get(`${family}::${code}`) ?? new Set()).add(link.controlId));
    }
    return { mappings, controls };
}

describeFn('NIS2 counted in both of its representations', () => {
    afterAll(async () => {
        await prisma.$disconnect();
    });

    describe('the rule', () => {
        const fx = evidenceGapFixtures(prisma as never, P);
        const R = (key: string) => fx.requirements[`${P}-${key}`];
        const id = (name: string) => `${P}-${name.toLowerCase()}`;
        /** The paired articles, and two the library has no row for. */
        const ARTICLES = [...alignedCatalogueCodes(NIS2_FAMILY_URN), 'Art.24(1)', 'Art.25'];
        const FRAMEWORKS = ['cat', 'lib', 'in', 'iso', 'isolib'].map((k) => `${P}-${k}`);

        /** Each workspace's controls: the requirements one control is linked to. */
        const WORKSPACES: Record<string, () => Array<Parameters<typeof fx.control>[2]>> = {
            // The articles alone. One control answers for two articles of one row, another for one of them.
            articles: () => [
                [R('cat:Art.21(2)(a)')], [R('cat:Art.23(1)'), R('cat:Art.23(2)')], [R('cat:Art.23(1)')],
                [R('in:D1')], [R('in:D2')], [R('in:D4')], [R('in:D6')], [R('in:D7')],
            ],
            // The library's rows alone: no article's own control.
            library: () => [[R('lib:NIS2-RM')], [R('lib:NIS2-RE')], [R('in:D2')]],
            both: () => [[R('cat:Art.21(2)(b)'), R('lib:NIS2-IR')], [R('lib:NIS2-GOV')], [R('cat:Art.20(1)')]],
            // One article that is only part of a row.
            part: () => [[R('cat:Art.20(1)')]],
            complete: () => [ARTICLES.map((code) => R(`cat:${code}`)), [R('in:D2')]],
            notApplicable: () => [[[R('cat:Art.21(2)(a)'), 'NOT_APPLICABLE']], [[R('in:D5'), 'NOT_APPLICABLE']]],
            withoutNis2: () => [[R('in:D1')], [R('in:D2')], [R('in:D3')], [R('in:D7')]],
            // One mapping of each other strength landing on a row an article is part of.
            landsSuperset: () => [[R('in:D8')]],
            landsSubset: () => [[R('in:D9')]],
            landsRelated: () => [[R('in:D10')]],
            stranger: () => [],
        };
        const NAMES = Object.keys(WORKSPACES);

        /** The figures that must not move: coverage, readiness and, for ISO 27001, the Statement of Applicability. */
        const headline = async (name: string) => {
            const ctx = fx.ctx(id(name));
            const of = async (key: string) => {
                const { mapped, total, coveragePercent } = await computeCoverage(ctx, key);
                const readiness = await generateReadinessReport(ctx, key);
                return { mapped, total, coveragePercent, readiness: [readiness.summary, readiness.bySection] };
            };
            const soa = await getSoA(ctx, { framework: `${P}-iso` });
            return { frameworks: await Promise.all(FRAMEWORKS.map(of)), soa: soa.summary };
        };
        let headlineWithNoMappings: Record<string, unknown>;

        beforeAll(async () => {
            // NIS2 and ISO/IEC 27001 are real families: another suite's rows of them would join these.
            await resetDatabase(prisma as never);
            const cat = await fx.framework(`${P}-cat`, ARTICLES, NIS2_FAMILY_URN);
            const lib = await fx.framework(`${P}-lib`, ['NIS2-GOV', 'NIS2-RM', 'NIS2-IR', 'NIS2-BC', 'NIS2-RE'], NIS2_FAMILY_URN);
            const into = await fx.framework(`${P}-in`, ['D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'D8', 'D9', 'D10']);
            await fx.framework(`${P}-iso`, ['5.1', '5.2', '5.3', '5.4', '5.5', '5.6', '5.7'], ISO27001_FAMILY_URN);
            const isoLib = await fx.framework(`${P}-isolib`, ['A.5.1', 'A.5.2', 'A.5.3', 'A.5.4', 'A.5.5', 'A.5.6', 'A.5.7'], ISO27001_FAMILY_URN);
            for (const name of NAMES) {
                await fx.tenant(id(name));
                for (const [i, links] of WORKSPACES[name]().entries()) await fx.control(id(name), `C-${i}`, links);
            }
            // With no mapping at all nothing can be reached, so these owe nothing to one.
            headlineWithNoMappings = Object.fromEntries(await Promise.all(NAMES.map(async (name) => [name, await headline(name)] as const)));

            await fx.mappings(into, lib, [
                ['gov', 'D1', 'NIS2-GOV', 'INTERSECT'],
                ['rm', 'D2', 'NIS2-RM', 'INTERSECT'],
                ['bc', 'D3', 'NIS2-BC', 'RELATED'],
                ['re', 'D4', 'NIS2-RE', 'EQUAL'],
                ['ir', 'D5', 'NIS2-IR', 'SUBSET'],
                ['gov-superset', 'D8', 'NIS2-GOV', 'SUPERSET'],
                ['gov-subset', 'D9', 'NIS2-GOV', 'SUBSET'],
                ['gov-related', 'D10', 'NIS2-GOV', 'RELATED'],
                ['over', 'D2', 'NIS2-IR', 'EQUAL', new Date(Date.now() - 86_400_000)],
            ]);
            // Written against articles themselves: one with no row, one that is a row's part.
            await fx.mappings(into, cat, [['own', 'D6', 'Art.25', 'INTERSECT'], ['own-gov', 'D7', 'Art.20(2)', 'RELATED']]);
            await fx.mappings(lib, isoLib, [
                ['out-rm', 'NIS2-RM', 'A.5.1', 'SUPERSET'],
                ['out-re', 'NIS2-RE', 'A.5.2', 'INTERSECT'],
                ['out-gov', 'NIS2-GOV', 'A.5.3', 'SUBSET'],
                ['out-gov-2', 'NIS2-GOV', 'A.5.4', 'SUPERSET'],
                ['out-gov-equal', 'NIS2-GOV', 'A.5.6', 'EQUAL'],
                ['out-ir', 'NIS2-IR', 'A.5.5', 'RELATED'],
            ]);
        });
        afterAll(() => fx.cleanup());

        const live = (name: string, key: string) => computeInheritedCoverage(fx.ctx(id(name)), `${P}-${key}`);
        async function ruled(name: string, key: string, pairs: PairsFollowed) {
            const fw = await prisma.framework.findUniqueOrThrow({
                where: { key }, include: { requirements: { where: { deprecatedAt: null }, orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }] } },
            });
            const family = frameworkFamilyId(fw);
            const { mappings, controls } = await facts(id(name));
            return pairedRequirementReach(family, fw.requirements.map((r) => canonicalRequirementCode(family, r.code)), mappings, controls, pairs);
        }
        const count = (reach: ReadonlyMap<string, PairedReach>, status: PairedReach['status']) => [...reach.values()].filter((r) => r.status === status).length;

        it('the product says what the rule says, requirement by requirement and line by line', async () => {
            let moved = 0;
            for (const name of NAMES) {
                for (const key of FRAMEWORKS) {
                    const now = await computeInheritedCoverage(fx.ctx(id(name)), key);
                    const [rule, before] = [await ruled(name, key, 'WHOLE_AND_PART'), await ruled(name, key, 'NONE')];
                    expect([name, key, now.truncated, now.summary]).toEqual([name, key, false, {
                        direct: count(rule, 'DIRECT'), partiallyCovered: count(rule, 'PARTIALLY_COVERED'),
                        reviewNeeded: count(rule, 'REVIEW_NEEDED'), notCovered: count(rule, 'NOT_COVERED'),
                    }]);
                    const fw = await prisma.framework.findUniqueOrThrow({ where: { key } });
                    const family = frameworkFamilyId(fw);
                    const byKey = new Map((await prisma.framework.findMany()).map((f) => [f.key, frameworkFamilyId(f)]));
                    const lines = now.requirements.map((r) => [canonicalRequirementCode(family, r.code), r.status, r.routes.map((route) => {
                        const of = byKey.get(route.frameworkKey)!;
                        return [`${of}::${canonicalRequirementCode(of, route.requirementCode)}`, route.strength, route.controls.map((c) => c.id).sort()];
                    }).sort()]);
                    const expected = [...rule].filter(([, r]) => r.held.size > 0).map(([code, r]) => [code, r.status,
                        [...r.routes].filter(([, route]) => route.reached).map(([from, route]) => [
                            from, route.reached, [...r.held].filter((h) => h.startsWith(`${from}::`)).map((h) => h.split('::').pop()!).sort(),
                        ]).sort()]);
                    expect([name, key, lines]).toEqual([name, key, expected]);

                    // Nobody has less than before: no status falls, and no line goes.
                    for (const [code, r] of rule) {
                        const was = before.get(code)!;
                        expect([name, key, code, RANK[r.status] >= RANK[was.status], [...was.held].every((h) => r.held.has(h))]).toEqual([name, key, code, true, true]);
                        if (r.status !== was.status) moved++;
                    }
                    expect(count(rule, 'DIRECT')).toBe(count(before, 'DIRECT'));
                }
            }
            expect(moved).toBeGreaterThan(20);
        });

        it('moves no coverage percentage, readiness figure or Statement of Applicability', async () => {
            for (const name of NAMES) {
                expect([name, await headline(name)]).toEqual([name, headlineWithNoMappings[name]]);
                for (const key of FRAMEWORKS) {
                    expect([name, key, (await computeCoverage(fx.ctx(id(name)), key)).mapped])
                        .toEqual([name, key, (await computeInheritedCoverage(fx.ctx(id(name)), key)).summary.direct]);
                }
            }
        });

        it('a control on the library’s row is no article’s own, and still starts the row’s mappings', async () => {
            const page = await live('library', 'cat');
            expect(page.summary.direct).toBe(0);
            // What reaches the article is the other framework's mapping, and nothing says NIS2 reaches itself.
            expect(page.requirements.map((r) => [r.code, r.status, r.routes.map((x) => x.requirementCode)])).toEqual([['Art.21(2)(a)', 'PARTIALLY_COVERED', ['D2']]]);
            expect((await computeCoverage(fx.ctx(id('library')), `${P}-cat`)).coveragePercent).toBe(0);
            const iso = await live('library', 'iso');
            expect(iso.requirements.map((r) => [r.code, r.routes[0].linkedCodes])).toEqual([['5.1', undefined], ['5.2', undefined]]);
        });

        it('an article that is part of a row says less than one that is all of it, at both ends', async () => {
            // A part inside the row, which is inside 5.3 and is all of 5.6, is inside both. 5.4 may be any other part of the row.
            const out = (await live('part', 'iso')).requirements.map((r) => [r.code, r.status, r.routes[0].strength]);
            expect(out).toEqual([['5.3', 'PARTIALLY_COVERED', 'SUBSET'], ['5.4', 'REVIEW_NEEDED', 'RELATED'], ['5.6', 'PARTIALLY_COVERED', 'SUBSET']]);
            // The whole article brings the mapping as it is written.
            const whole = (await live('articles', 'iso')).requirements.find((r) => r.code === '5.1')!;
            expect([whole.status, whole.routes[0].strength]).toEqual(['PARTIALLY_COVERED', 'SUPERSET']);
            // Landing on the row: only what covers all of it says as much of the part.
            const landed = await Promise.all(['landsSuperset', 'landsSubset', 'landsRelated'].map(async (name) =>
                (await live(name, 'cat')).requirements.find((r) => r.code === 'Art.20(1)')!.status));
            expect(landed).toEqual(['PARTIALLY_COVERED', 'REVIEW_NEEDED', 'REVIEW_NEEDED']);
            // With a control on the row as well, the row speaks for itself.
            const both = (await live('both', 'iso')).requirements.find((r) => r.code === '5.4')!;
            expect([both.status, both.routes[0].strength, both.routes[0].linkedCodes]).toEqual(['PARTIALLY_COVERED', 'SUPERSET', ['NIS2-GOV', 'Art.20(1)']]);
        });

        it('two articles under one row are one route, and never each other’s', async () => {
            const { routes, status } = (await live('articles', 'iso')).requirements.find((r) => r.code === '5.2')!;
            expect([status, routes.map((r) => [r.requirementCode, r.linkedCodes, r.controls.length])]).toEqual(['REVIEW_NEEDED', [['NIS2-RE', ['Art.23(1)', 'Art.23(2)'], 2]]]);
            const own = await live('part', 'cat');
            expect([own.summary, own.requirements]).toEqual([{ direct: 1, partiallyCovered: 0, reviewNeeded: 0, notCovered: ARTICLES.length - 1 }, []]);
        });

        it('another workspace sees none of it', async () => {
            for (const key of ['cat', 'iso']) expect([(await live('stranger', key)).requirements, (await live('stranger', key)).sourceFrameworks]).toEqual([[], []]);
            const controls = async (tenantId: string) => (await prisma.control.findMany({ where: { tenantId } })).map((c) => c.id);
            const mine = await controls(id('articles'));
            const shown = (await live('articles', 'iso')).requirements.flatMap((r) => r.routes.flatMap((x) => x.controls.map((c) => c.id)));
            expect(shown.length).toBeGreaterThan(0);
            expect(shown.every((c) => mine.includes(c))).toBe(true);
        });

        it('the Frameworks list’s hint counts what the page counts', async () => {
            const ctx = fx.ctx(id('articles'));
            const coverages = Object.fromEntries(await Promise.all(['cat', 'in', 'iso'].map(async (k) => [`${P}-${k}`, await computeCoverage(ctx, `${P}-${k}`)] as const)));
            const { reach, truncated } = await summariseInheritedReach(ctx, coverages);
            const page = async (key: string) => { const { partiallyCovered, reviewNeeded } = (await live('articles', key)).summary; return partiallyCovered + reviewNeeded; };
            expect([reach, truncated]).toEqual([{ [`${P}-cat`]: await page('cat'), [`${P}-iso`]: await page('iso') }, false]);
            expect(reach[`${P}-iso`]).toBe(2);
        });

        it('coverage on two dates says of today what the page says', async () => {
            for (const name of ['articles', 'library', 'both', 'part', 'landsSuperset', 'stranger']) {
                for (const key of ['cat', 'iso']) {
                    const fw = await prisma.framework.findUniqueOrThrow({ where: { key: `${P}-${key}` } });
                    const ctx = fx.ctx(id(name));
                    const [{ at }] = await prisma.$queryRawUnsafe<{ at: Date }[]>(`SELECT clock_timestamp() AT TIME ZONE 'UTC' AS at`);
                    const now = await runInTenantContext(ctx, (db: PrismaTx) => compareInstants(db, ctx, fw, [new Date(at.getTime() - 1), at]));
                    const { total, summary: { direct, ...rest } } = await live(name, key);
                    // Nothing own and nothing reached is `null` there, never a row of noughts.
                    const after = rest.notCovered === total ? null : expect.objectContaining({ covered: direct, ...rest });
                    expect([name, key, now]).toEqual([name, key, expect.objectContaining({ after })]);
                }
            }
        });

        it('coverage on two dates names a mapping that came through an article, and why', async () => {
            const T = id('dated');
            await fx.tenant(T);
            const clock = async () => (await prisma.$queryRawUnsafe<{ at: Date }[]>(`SELECT clock_timestamp() AT TIME ZONE 'UTC' AS at`))[0].at;
            const before = await clock();
            await fx.control(T, 'NEW', [R('cat:Art.20(1)')]);
            const fw = await prisma.framework.findUniqueOrThrow({ where: { key: `${P}-iso` } });
            const ctx = fx.ctx(T);
            const until = await clock();
            const compared = await runInTenantContext(ctx, (db: PrismaTx) => compareInstants(db, ctx, fw, [before, until]));
            if (compared.status !== 'COMPARED') throw new Error(compared.status);
            expect(compared.changes.map((c) => [c.code, c.direction, c.routes.map((r) => [r.code, r.before, r.after, r.because, r.linkedCodes])])).toEqual([
                ['5.3', 'UP', [['NIS2-GOV', null, 'SUBSET', 'CONTROLS', ['Art.20(1)']]]],
                ['5.4', 'UP', [['NIS2-GOV', null, 'RELATED', 'CONTROLS', ['Art.20(1)']]]],
                ['5.6', 'UP', [['NIS2-GOV', null, 'SUBSET', 'CONTROLS', ['Art.20(1)']]]],
            ]);
        });

        it('does not follow a mapping onto a library row that was retired', async () => {
            const [retired, from] = [await fx.framework(`${P}-retired`, ['NIS2-SC'], NIS2_FAMILY_URN), await fx.framework(`${P}-to-retired`, ['OLD'])];
            await fx.mappings(from, retired, [['to-retired', 'OLD', 'NIS2-SC', 'EQUAL']]);
            const T = id('retired');
            await fx.tenant(T);
            await fx.control(T, 'C', [R('to-retired:OLD')]);
            const reached = async () => (await live('retired', 'cat')).requirements.map((r) => r.code);
            expect(await reached()).toEqual(['Art.21(2)(d)']);
            await prisma.frameworkRequirement.update({ where: { id: R('retired:NIS2-SC') }, data: { deprecatedAt: new Date() } });
            expect(await reached()).toEqual([]);
        });

        describe('a read that is cut', () => {
            it('says so when more library rows stand over the articles than the limit', async () => {
                const page = (requirementCap: number) => computeInheritedCoverage(fx.ctx(id('articles')), `${P}-cat`, { requirementCap });
                // Seventeen articles, five rows over them: at seventeen nothing is cut.
                const dated = async () => {
                    const ctx = fx.ctx(id('articles'));
                    const fw = await prisma.framework.findUniqueOrThrow({ where: { key: `${P}-cat` } });
                    const [{ at }] = await prisma.$queryRawUnsafe<{ at: Date }[]>(`SELECT clock_timestamp() AT TIME ZONE 'UTC' AS at`);
                    return runInTenantContext(ctx, (db: PrismaTx) => compareInstants(db, ctx, fw, [new Date(at.getTime() - 1), at], { requirements: ARTICLES.length }));
                };
                expect((await page(ARTICLES.length)).truncatedBy).toEqual([]);
                expect((await dated()).status).toBe('COMPARED');
                const twins = Array.from({ length: 13 }, (_, i) => `${P}-twin-${i}`);
                for (const key of twins) await fx.framework(key, ['NIS2-RM'], NIS2_FAMILY_URN);
                expect((await page(ARTICLES.length)).truncatedBy).toEqual(['REQUIREMENTS']);
                // Coverage on two dates gives no comparison at all from part of them.
                expect(await dated()).toEqual({ status: 'INCOMPLETE', read: 'requirements', cap: ARTICLES.length });
                // The limit the product reads under is the one its banner names.
                expect((await page(INHERITED_REQUIREMENT_CAP)).truncatedBy).toEqual([]);
                await prisma.frameworkRequirement.deleteMany({ where: { framework: { key: { in: twins } } } });
                await prisma.framework.deleteMany({ where: { key: { in: twins } } });
            });

            it('says so when more mappings land on the library’s rows than the limit, and not at it', async () => {
                const big = await fx.framework(`${P}-big`, Array.from({ length: MAPPING_EDGE_CAP }, (_, i) => `X${i}`));
                const lib = await prisma.framework.findUniqueOrThrow({ where: { key: `${P}-lib` } });
                const landing = await prisma.requirementMapping.count({ where: { targetRequirement: { deprecatedAt: null, framework: { sourceUrn: NIS2_FAMILY_URN } }, validTo: null } });
                const fill = MAPPING_EDGE_CAP - landing;
                await fx.mappings(big, lib, Array.from({ length: fill }, (_, i) => [`zz-${i}`, `X${i}`, 'NIS2-BC', 'RELATED'] as const));
                expect((await live('articles', 'cat')).truncatedBy).toEqual([]);
                await fx.mappings(await fx.framework(`${P}-more`, ['Y']), lib, [['zzz-last', 'Y', 'NIS2-BC', 'RELATED']]);
                const cut = await live('articles', 'cat');
                expect([cut.truncated, cut.truncatedBy]).toEqual([true, ['MAPPING_EDGES']]);
            });
        });
    });

    describe('the shipped data', () => {
        const fx = evidenceGapFixtures(prisma as never, `${P}s`);
        const LIB = path.join(REPO_ROOT, 'src/data/libraries');
        const NIS2 = 'NIS2';
        const T = { nis2: `${P}s-nis2`, dora: `${P}s-dora`, stranger: `${P}s-stranger` };
        const articles = (JSON.parse(readFileSync(path.join(REPO_ROOT, 'prisma/fixtures/nis2-control-templates.json'), 'utf8')) as { requirements: { code: string }[] })
            .requirements.map((r) => r.code);

        beforeAll(async () => {
            await resetDatabase(prisma as never);
            for (const file of ['nis2-2022.yaml', 'dora-2022.yaml', 'iso27001-2022.yaml']) {
                await importLibraryFromFile(prisma as never, path.join(LIB, file), { propagateDelta: false });
            }
            for (const file of ['nis2-to-iso27001.yaml', 'dora-to-nis2.yaml']) {
                const set = parseMappingSetFile(path.join(LIB, 'mappings', file));
                expect((await importMappingSet(prisma as never, set, computeMappingSetHash(set))).errors).toEqual([]);
            }
            await fx.framework(NIS2, articles, NIS2_FAMILY_URN);
            for (const tenantId of Object.values(T)) await fx.tenant(tenantId);
            await fx.control(T.nis2, 'N-ALL', articles.map((code) => fx.requirements[`${NIS2}:${code}`]));
            const dora = await prisma.frameworkRequirement.findMany({ where: { framework: { key: 'DORA-2022' } } });
            await fx.control(T.dora, 'D-ALL', dora.map((r) => r.id));
        });
        afterAll(async () => {
            await fx.cleanup();
            await resetDatabase(prisma as never);
        });

        /** The comparison report over the same mappings, one hop: COVERED there is partly covered here. */
        const compared = async (from: string, to: string) => {
            const report = await prisma.$transaction((tx) => performGapAnalysis({ sourceFrameworkKey: from, targetFrameworkKey: to, maxDepth: 1 }, tx as unknown as Prisma.TransactionClient as never));
            return Object.fromEntries(report!.entries.map((e) => [e.targetRequirement.requirementCode, e.status === 'COVERED' ? 'PARTIALLY_COVERED' : e.status]));
        };
        const statuses = async (tenantId: string, key: string) => {
            const page = await computeInheritedCoverage(fx.ctx(tenantId), key);
            const rows = await prisma.frameworkRequirement.findMany({ where: { framework: { key }, deprecatedAt: null } });
            const reached = new Map(page.requirements.map((r) => [r.code, r.status]));
            return { page, statuses: Object.fromEntries(rows.map((r) => [r.code, reached.get(r.code) ?? 'NOT_COVERED'])) };
        };

        it('controls on NIS2’s articles reach ISO 27001, as the comparison of the two says', async () => {
            const { page, statuses: reached } = await statuses(T.nis2, 'ISO27001-2022');
            expect(reached).toEqual(await compared(NIS2, 'ISO27001-2022'));
            expect(page.summary.direct).toBe(0);
            expect(page.summary.partiallyCovered).toBeGreaterThan(0);
            const route = page.requirements.find((r) => r.status === 'PARTIALLY_COVERED')!.routes[0];
            expect(route.linkedCodes?.every((code) => articles.includes(code))).toBe(true);
        });

        it('controls on DORA reach NIS2’s articles: six partly, six for review, eight not, and the percentage stays at nought', async () => {
            const { page, statuses: reached } = await statuses(T.dora, NIS2);
            expect(reached).toEqual(await compared('DORA-2022', NIS2));
            expect(page.summary).toEqual({ direct: 0, partiallyCovered: 6, reviewNeeded: 6, notCovered: 8 });
            expect(await computeCoverage(fx.ctx(T.dora), NIS2)).toMatchObject({ mapped: 0, coveragePercent: 0 });
        });

        it('a workspace with nothing sees nothing', async () => {
            expect((await statuses(T.stranger, NIS2)).page.requirements).toEqual([]);
            expect((await statuses(T.stranger, 'ISO27001-2022')).page.requirements).toEqual([]);
        });
    });
});
