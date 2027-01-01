/**
 * The `nis-pairing-effect` VM check prints what inherited coverage says of
 * NIS2 today and what it would say if the framework's two representations were
 * paired. It is SQL, so it is held to the code here, on rows the suite makes:
 *
 *   TODAY   `computeInheritedCoverage` and `computeCoverage`, the product.
 *   THEN    `pairedRequirementReach`, which no product code asks for a pairing
 *           yet. With none it must say exactly what the product says today, so the
 *           two answers it is asked for differ by the pairing and nothing else.
 *
 * The statements are lifted out of `deploy/vm-check/remote.sh` and run read
 * only; the workspaces below move each figure by what the code says of them.
 *
 * The catalogue is small and its own: NIS2 as the articles (with a pack) and as
 * the library's domains, a framework mapped into it, and ISO/IEC 27001's two
 * representations, whose codes are spelled differently, mapped out of it.
 */
import { readFileSync } from 'fs';
import path from 'path';
import type { Prisma } from '@prisma/client';

import { DB_AVAILABLE } from './db-helper';
import { resetDatabase } from '../helpers/db';
import { evidenceGapFixtures } from '../helpers/evidence-gap-fixtures';
import { REPO_ROOT } from '../helpers/repo-files';
import { canonicalRequirementCode, frameworkFamilyId, ISO27001_FAMILY_URN } from '@/app-layer/domain/framework-representation';
import { ALIGNED_FAMILIES, alignedCatalogueCodes, NIS2_FAMILY_URN } from '@/app-layer/domain/mapping-report-alignment';
import {
    pairedRequirementReach,
    type MappingBetween,
    type PairedReach,
    type PairsFollowed,
} from '@/app-layer/services/paired-requirement-reach';
import { computeCoverage, computeInheritedCoverage, listFrameworks } from '@/app-layer/usecases/framework';
import { prisma } from '@/lib/prisma';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(120_000);

const fx = evidenceGapFixtures(prisma as never, 'nis2pe');
const [HOLDERS, FIGURES] = readFileSync(path.join(REPO_ROOT, 'deploy/vm-check/remote.sh'), 'utf8')
    .split("<<'SQL'")
    .map((part) => part.split(/^SQL$/m)[0])
    .find((sql) => sql.includes('holding_nis2'))!
    .split(/;\s*$/m);

type Row = Record<string, string | bigint>;
const readOnly = (sql: string) =>
    prisma.$transaction(async (tx) => {
        await (tx as unknown as Prisma.TransactionClient).$executeRawUnsafe('SET TRANSACTION READ ONLY');
        return (tx as unknown as Prisma.TransactionClient).$queryRawUnsafe<Row[]>(sql);
    });
const figure = (v: Row[string]) => (v === 'NOT ASSESSED' ? 0 : Number(v));

const VIEWS = ['NIS2, where it is held', 'NIS2, where it is not held', 'other frameworks, where NIS2 is held', 'all of these, each workspace once'] as const;
const WHOLE = 'the ten that are a whole library row';
const AND_PART = 'those, and the five that are part of one';
const PAIRINGS = { [WHOLE]: 'WHOLE', [AND_PART]: 'WHOLE_AND_PART' } as const satisfies Record<string, PairsFollowed>;
const rowKey = (view: string, pairs: string) => `${view} / ${pairs}`;

type Figures = Record<string, Record<string, number>>;
async function figures(sql = FIGURES): Promise<Figures> {
    const rows = await readOnly(sql);
    expect(rows.map((r) => rowKey(String(r.figures_for), String(r.articles_counted)))).toEqual(
        VIEWS.flatMap((view) => Object.keys(PAIRINGS).map((pairs) => rowKey(view, pairs))),
    );
    return Object.fromEntries(rows.map(({ figures_for, articles_counted, ...counts }) => [
        rowKey(String(figures_for), String(articles_counted)),
        Object.fromEntries(Object.entries(counts).map(([name, v]) => [name, figure(v)])),
    ]));
}
async function holders(): Promise<Record<string, number>> {
    const [row] = await readOnly(HOLDERS);
    return Object.fromEntries(Object.entries(row).map(([name, v]) => [name, Number(v)]));
}

/** The catalogue row's requirements: the paired articles, and two the library has no row for. */
const ARTICLES = [...alignedCatalogueCodes(NIS2_FAMILY_URN), 'Art.24(1)', 'Art.25'];

/** Each workspace's controls: the requirements (or `[requirement, applicability]`) one control is linked to. */
const R = (key: string) => fx.requirements[`nis2pe-${key}`];
const WORKSPACES: Record<string, () => Array<Parameters<typeof fx.control>[2]>> = {
    // The articles alone. One control answers for two articles of one row, another for one of them.
    catalogue: () => [
        [R('cat:Art.21(2)(a)')], [R('cat:Art.23(1)'), R('cat:Art.23(2)')], [R('cat:Art.23(1)')],
        [R('in:D1')], [R('in:D2')], [R('in:D4')], [R('in:D6')], [R('in:D7')],
    ],
    library: () => [[R('lib:NIS2-RM')], [R('lib:NIS2-RE')], [R('in:D2')]],
    both: () => [[R('cat:Art.21(2)(b)'), R('lib:NIS2-IR')], [R('lib:NIS2-GOV')]],
    // One article that is only part of a row.
    part: () => [[R('cat:Art.20(1)')]],
    // Every article answered, as after installing the pack: no status can move, but more lines are listed.
    complete: () => [ARTICLES.map((code) => R(`cat:${code}`)), [R('in:D2')]],
    // Coverage counts a control whatever its applicability, so the check does.
    notApplicable: () => [[[R('cat:Art.21(2)(a)'), 'NOT_APPLICABLE']], [[R('in:D5'), 'NOT_APPLICABLE']]],
    withoutNis2: () => [[R('in:D1')], [R('in:D2')], [R('in:D3')], [R('in:D7')]],
    // One mapping of each other strength landing on a row an article is part of.
    landsSuperset: () => [[R('in:D8')]],
    landsSubset: () => [[R('in:D9')]],
    landsRelated: () => [[R('in:D10')]],
    // Controls, but no framework.
    unlinked: () => [[]],
    withNothing: () => [],
};
const id = (name: string) => `nis2pe-${name.toLowerCase()}`;

/** A framework's requirements, as the pairing function takes them, and one workspace's controls. */
async function pairedInputs(tenantId: string) {
    const requirements = await prisma.frameworkRequirement.findMany({ include: { framework: true } });
    const ref = new Map(requirements.map((r) => {
        const family = frameworkFamilyId(r.framework);
        return [r.id, { family, code: canonicalRequirementCode(family, r.code), live: r.deprecatedAt === null }];
    }));
    const now = new Date();
    const edges = await prisma.requirementMapping.findMany({ where: { OR: [{ validTo: null }, { validTo: { gt: now } }] } });
    const mappings = edges.flatMap((e): MappingBetween[] =>
        ref.get(e.targetRequirementId)!.live
            ? [{ from: ref.get(e.sourceRequirementId)!, to: ref.get(e.targetRequirementId)!, strength: e.strength }]
            : []);
    const controls = new Map<string, Set<string>>();
    for (const link of await prisma.controlRequirementLink.findMany({ where: { tenantId, control: { deletedAt: null } } })) {
        const at = ref.get(link.requirementId)!;
        if (!at.live) continue;
        const key = `${at.family}::${at.code}`;
        controls.set(key, (controls.get(key) ?? new Set()).add(link.controlId));
    }
    return { mappings, controls };
}

type Reaches = Record<PairsFollowed, ReadonlyMap<string, PairedReach>>;
/** Every framework the figures are about, as one workspace sees it. */
async function answers(name: string): Promise<{ key: string; inNis2: boolean; reach: Reaches }[]> {
    const ctx = fx.ctx(id(name));
    const { mappings, controls } = await pairedInputs(id(name));
    const outOf = new Set(mappings.filter((m) => m.from.family === NIS2_FAMILY_URN).map((m) => m.to.family));
    const listed = (await listFrameworks(ctx)).filter((f) => [NIS2_FAMILY_URN, ...outOf].includes(frameworkFamilyId(f)));
    return Promise.all(listed.map(async (fw) => {
        const family = frameworkFamilyId(fw);
        const codes = (await prisma.frameworkRequirement.findMany({ where: { frameworkId: fw.id, deprecatedAt: null }, orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }] }))
            .map((r) => canonicalRequirementCode(family, r.code));
        const reach = Object.fromEntries((['NONE', 'WHOLE', 'WHOLE_AND_PART'] as const).map((pairs) =>
            [pairs, pairedRequirementReach(family, codes, mappings, controls, pairs)])) as Reaches;

        // With no pairing it is the product's own answer: every status and every line.
        const today = await computeInheritedCoverage(ctx, fw.key, { figuresOnly: true });
        const all = [...reach.NONE.values()];
        const of = (status: PairedReach['status']) => all.filter((r) => r.status === status).length;
        expect(today.truncated).toBe(false);
        expect(today.summary).toEqual({
            direct: of('DIRECT'), partiallyCovered: of('PARTIALLY_COVERED'), reviewNeeded: of('REVIEW_NEEDED'), notCovered: of('NOT_COVERED'),
        });
        expect((await computeCoverage(ctx, fw.key)).mapped).toBe(of('DIRECT'));
        const listedLines = today.requirements.map((r) => [
            canonicalRequirementCode(family, r.code), r.status, r.routes.flatMap((route) => route.controls.map((c) => c.id)).sort(),
        ]);
        expect(listedLines).toEqual(codes.map((code) => [code, reach.NONE.get(code)!] as const).filter(([, r]) => r.held.size > 0).map(([code, r]) => [
            code, r.status, [...r.held].map((line) => line.split('::').pop()!).sort(),
        ]));
        return { key: fw.key, inNis2: family === NIS2_FAMILY_URN, reach };
    }));
}

/** What one workspace adds to each row of the figures. */
async function contribution(name: string): Promise<Figures> {
    const frameworks = await answers(name);
    const { controls } = await pairedInputs(id(name));
    const anyControl = (await prisma.control.count({ where: { tenantId: id(name), deletedAt: null } })) > 0;
    const holds = [...controls.keys()].some((key) => key.startsWith(`${NIS2_FAMILY_URN}::`));
    const seenIn: Record<(typeof VIEWS)[number], (f: { inNis2: boolean }) => boolean> = {
        'NIS2, where it is held': (f) => holds && f.inNis2,
        'NIS2, where it is not held': (f) => !holds && f.inNis2,
        'other frameworks, where NIS2 is held': (f) => holds && !f.inNis2,
        'all of these, each workspace once': (f) => holds || f.inNis2,
    };
    const out: Figures = {};
    for (const view of VIEWS) {
        for (const [label, pairs] of Object.entries(PAIRINGS)) {
            const pairsOf = frameworks.filter(seenIn[view]).flatMap((f) => [...f.reach.NONE].map(([code, now]) => ({ now, then: f.reach[pairs].get(code)! })));
            const count = (test: (p: (typeof pairsOf)[number]) => boolean) => pairsOf.filter(test).length;
            const reached = (r: PairedReach) => r.status === 'PARTIALLY_COVERED' || r.status === 'REVIEW_NEEDED';
            const changed = count((p) => p.now.status !== p.then.status);
            const moreLines = pairsOf.some((p) => p.now.held.size < p.then.held.size);
            const here = pairsOf.length > 0;
            out[rowKey(view, label)] = {
                workspaces_counted: Number(here),
                of_them_with_any_control: Number(here && anyControl),
                of_them_with_any_framework: Number(here && controls.size > 0),
                requirements_added_up: pairsOf.length,
                own_control_now: count((p) => p.now.status === 'DIRECT'),
                own_control_then: count((p) => p.then.status === 'DIRECT'),
                reached_now: count((p) => reached(p.now)),
                reached_then: count((p) => reached(p.then)),
                partly_covered_now: count((p) => p.now.status === 'PARTIALLY_COVERED'),
                partly_covered_then: count((p) => p.then.status === 'PARTIALLY_COVERED'),
                workspaces_0_changes: Number(here && changed === 0),
                workspaces_1_2_changes: Number(changed === 1 || changed === 2),
                workspaces_3_5_changes: Number(changed >= 3 && changed <= 5),
                workspaces_6_or_more_changes: Number(changed > 5),
                most_changes_in_one_workspace: changed,
                workspaces_with_more_lines_only: Number(changed === 0 && moreLines),
                workspaces_past_a_read_limit: 0,
                workspaces_past_the_list_limit: 0,
            };
        }
    }
    return out;
}

const plus = (a: Figures, b: Figures): Figures => Object.fromEntries(Object.entries(a).map(([row, counts]) => [row,
    Object.fromEntries(Object.entries(counts).map(([name, n]) => [name, name === 'most_changes_in_one_workspace' ? Math.max(n, b[row][name]) : n + b[row][name]]))]));

describeFn('the nis-pairing-effect VM check', () => {
    let figuresBefore: Figures;
    let holdersBefore: Record<string, number>;

    const seed = async (name: string, controls: ReturnType<(typeof WORKSPACES)[string]>) => {
        await fx.tenant(id(name));
        for (const [i, links] of controls.entries()) await fx.control(id(name), `C-${i}`, links);
    };

    beforeAll(async () => {
        // NIS2 and ISO/IEC 27001 are real families: another suite's rows of them would join these.
        await resetDatabase(prisma as never);
        const cat = await fx.framework('nis2pe-cat', ARTICLES, NIS2_FAMILY_URN);
        const lib = await fx.framework('nis2pe-lib', ['NIS2-GOV', 'NIS2-RM', 'NIS2-IR', 'NIS2-BC', 'NIS2-RE'], NIS2_FAMILY_URN);
        const into = await fx.framework('nis2pe-in', ['D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'D8', 'D9', 'D10']);
        const iso = await fx.framework('nis2pe-iso', ['5.1', '5.2', '5.3', '5.4', '5.5', '5.6', '5.7'], ISO27001_FAMILY_URN);
        const isoLib = await fx.framework('nis2pe-isolib', ['A.5.1', 'A.5.2', 'A.5.3', 'A.5.4', 'A.5.5', 'A.5.6', 'A.5.7'], ISO27001_FAMILY_URN);
        for (const fw of [cat, iso]) await prisma.frameworkPack.create({ data: { key: `${fw.key}-pack`, name: fw.key, frameworkId: fw.id } });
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
        // Written against articles, so followed today: one of them a row's part.
        await fx.mappings(into, cat, [['today', 'D6', 'Art.25', 'INTERSECT'], ['today-gov', 'D7', 'Art.20(2)', 'RELATED']]);
        await fx.mappings(lib, isoLib, [
            ['out-rm', 'NIS2-RM', 'A.5.1', 'SUPERSET'],
            ['out-re', 'NIS2-RE', 'A.5.2', 'INTERSECT'],
            ['out-gov', 'NIS2-GOV', 'A.5.3', 'SUBSET'],
            ['out-gov-2', 'NIS2-GOV', 'A.5.4', 'SUPERSET'],
            ['out-gov-equal', 'NIS2-GOV', 'A.5.6', 'EQUAL'],
            ['out-ir', 'NIS2-IR', 'A.5.5', 'RELATED'],
        ]);
        figuresBefore = await figures();
        holdersBefore = await holders();
        for (const [name, controls] of Object.entries(WORKSPACES)) await seed(name, controls());
        // A deleted control and a deleted workspace count for nothing.
        const gone = await fx.control(id('withNothing'), 'C-gone', [R('cat:Art.21(2)(a)')]);
        await prisma.control.update({ where: { id: gone }, data: { deletedAt: new Date() } });
        await seed('deleted', WORKSPACES.catalogue());
        await prisma.tenant.update({ where: { id: id('deleted') }, data: { deletedAt: new Date() } });
    });

    afterAll(async () => {
        await fx.cleanup();
        await prisma.$disconnect();
    });

    it('is about the only family the product pairs', () => {
        expect(ALIGNED_FAMILIES).toEqual([NIS2_FAMILY_URN]);
    });

    it('says what the product says today and what the pairing would make it say', async () => {
        let expected = figuresBefore;
        for (const name of Object.keys(WORKSPACES)) expected = plus(expected, await contribution(name));
        expect(await figures()).toEqual(expected);
        // The two answers differ, and each kind of row moved.
        const all = expected[rowKey(VIEWS[3], AND_PART)];
        expect(all.own_control_then).toBeGreaterThan(all.own_control_now);
        expect(all.reached_then).toBeGreaterThan(all.reached_now);
        expect(all.partly_covered_then).toBeGreaterThan(expected[rowKey(VIEWS[3], WHOLE)].partly_covered_then);
        expect(expected[rowKey(VIEWS[0], WHOLE)].workspaces_with_more_lines_only).toBeGreaterThan(0);
    });

    it('counts who holds NIS2, and through which representation', async () => {
        const after = await holders();
        expect(Object.fromEntries(Object.entries(after).map(([name, n]) => [name, n - holdersBefore[name]]))).toEqual({
            live_workspaces: 12, holding_nis2: 6, catalogue_row_only: 4, library_row_only: 1, both_rows: 1, mappings_into_nis2: 0, mappings_out_of_nis2: 0,
        });
        // Ten into NIS2 that are in force, six out of it.
        expect([after.mappings_into_nis2, after.mappings_out_of_nis2].map((n, i) => n >= [10, 6][i])).toEqual([true, true]);
    });

    it('follows a row to each of its articles, never an article to its neighbour', async () => {
        const nis2 = async (name: string, pairs: PairsFollowed) => (await answers(name)).find((f) => f.key === 'nis2pe-cat')!.reach[pairs];
        const other = async (name: string, pairs: PairsFollowed) => (await answers(name)).find((f) => f.key === 'nis2pe-iso')!.reach[pairs];

        // A part-of article alone: its neighbour stays blank, and the whole pairs say nothing of it.
        expect((await nis2('part', 'WHOLE_AND_PART')).get('Art.20(1)')!.status).toBe('DIRECT');
        expect((await nis2('part', 'WHOLE_AND_PART')).get('Art.20(2)')!.status).toBe('NOT_COVERED');
        expect([...await other('part', 'WHOLE')].filter(([, r]) => r.status !== 'NOT_COVERED')).toEqual([]);
        // A part inside the row, which is inside 5.3 and is all of 5.6, is inside both. 5.4 may be any other part of the row.
        const part = await other('part', 'WHOLE_AND_PART');
        expect(['5.3', '5.4', '5.6'].map((code) => part.get(code)!.status)).toEqual(['PARTIALLY_COVERED', 'REVIEW_NEEDED', 'PARTIALLY_COVERED']);
        // Landing on the row: only what covers all of it says as much of the part.
        const landing = await Promise.all(['landsSuperset', 'landsSubset', 'landsRelated'].map(async (name) => (await nis2(name, 'WHOLE_AND_PART')).get('Art.20(1)')!.status));
        expect(landing).toEqual(['PARTIALLY_COVERED', 'REVIEW_NEEDED', 'REVIEW_NEEDED']);

        // Two articles of one row, three links, two controls: 5.2 is reached by two lines, not three.
        const catalogue = await other('catalogue', 'WHOLE_AND_PART');
        expect([catalogue.get('5.2')!.status, catalogue.get('5.2')!.held.size]).toEqual(['REVIEW_NEEDED', 2]);

        // A control on the library's row is a control on each article under it.
        const library = await nis2('library', 'WHOLE_AND_PART');
        expect([...library].filter(([, r]) => r.status === 'DIRECT').map(([code]) => code)).toEqual(['Art.21(2)(a)', 'Art.23(1)', 'Art.23(2)', 'Art.23(3)']);
        expect([...await nis2('library', 'WHOLE')].filter(([, r]) => r.status === 'DIRECT').map(([code]) => code)).toEqual(['Art.21(2)(a)']);
    });

    it('says a page would be cut at the product’s limits, and only then', async () => {
        const flagged = async (sql: string, column: string) => {
            const now = await figures(sql);
            return Object.keys(PAIRINGS).map((pairs) => now[rowKey(VIEWS[3], pairs)][column]);
        };
        const all = (await figures())[rowKey(VIEWS[3], WHOLE)];
        expect([all.workspaces_past_a_read_limit, all.workspaces_past_the_list_limit]).toEqual([0, 0]);
        // At one row a read, every workspace's NIS2 page is cut.
        expect(await flagged(FIGURES.replaceAll('2000 <', '1 <'), 'workspaces_past_a_read_limit')).toEqual([all.workspaces_counted, all.workspaces_counted]);
        // At one hint a list: those who hold NIS2 and the framework mapped into it, but the one with nothing left to reach.
        const before = figuresBefore[rowKey(VIEWS[3], WHOLE)].workspaces_past_the_list_limit;
        expect(await flagged(FIGURES.replace('12 <', '1 <'), 'workspaces_past_the_list_limit')).toEqual([before + 3, before + 3]);
    });

    it('reads NOT ASSESSED when there is no NIS2 to ask about, never nothing changed', async () => {
        const rows = await readOnly(FIGURES.replaceAll(NIS2_FAMILY_URN, 'urn:nis2pe:absent'));
        expect(rows).toHaveLength(8);
        for (const { figures_for: _view, articles_counted: _pairs, workspaces_counted, of_them_with_any_control: _c, of_them_with_any_framework: _f, ...counts } of rows) {
            expect(Number(workspaces_counted)).toBe(0);
            expect(new Set(Object.values(counts))).toEqual(new Set(['NOT ASSESSED']));
        }
    });

    it('assesses nothing in a direction no mapping is in force in, and still counts own controls', async () => {
        const inForce = `WHERE m."validTo" IS NULL OR now() AT TIME ZONE 'UTC' < m."validTo"`;
        expect(FIGURES.split(inForce)).toHaveLength(2);
        const assessed = async (instead: string) => Object.fromEntries((await readOnly(FIGURES.replace(inForce, instead)))
            .filter((r) => r.articles_counted === AND_PART)
            .map((r) => {
                if (r.figures_for !== VIEWS[2]) expect(r.own_control_then).not.toBe('NOT ASSESSED');
                return [r.figures_for, [r.reached_then, r.workspaces_0_changes, r.most_changes_in_one_workspace].every((v) => v !== 'NOT ASSESSED')];
            }));
        expect(await assessed('WHERE false')).toEqual({ [VIEWS[0]]: false, [VIEWS[1]]: false, [VIEWS[2]]: false, [VIEWS[3]]: false });
        expect(await assessed(`WHERE dst.family != '${NIS2_FAMILY_URN}'`)).toEqual({ [VIEWS[0]]: false, [VIEWS[1]]: false, [VIEWS[2]]: true, [VIEWS[3]]: false });
    });
});
