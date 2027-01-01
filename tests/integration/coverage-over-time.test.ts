/**
 * What the coverage history says of a past instant is what was there then.
 *
 * THE REPLAY. A seeded sequence of writes to the links, controls, evidence and
 * mappings of one workspace, some of them undone, with the live tables read
 * after each. Then the history is asked for every one of those instants, and
 * must give back each picture; and the comparison of any two of them must give
 * the figures the product itself gave at the time (`computeCoverage`,
 * `computeInheritedCoverage`), with changes that lead from one to the other.
 *
 * Then the usecase: which dates it takes, who may see what, a cut read, and
 * nothing to compare.
 */
import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { NextRequest } from 'next/server';

const authMock = jest.fn();
jest.mock('@/auth', () => ({ __esModule: true, auth: () => authMock(), authOptions: {}, signOut: jest.fn() }));

import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient } from '../helpers/db';
import { evidenceGapFixtures } from '../helpers/evidence-gap-fixtures';
import { CoverageHistoryRepository } from '@/app-layer/repositories/CoverageHistoryRepository';
import { compareCoverageOverTime, computeCoverage, computeInheritedCoverage } from '@/app-layer/usecases/framework';
import { compareInstants, COVERAGE_HISTORY_READ_CAPS, type InstantsCompared } from '@/app-layer/usecases/framework/coverage-history';
import { updateTenantSecurityConfig } from '@/app-layer/usecases/tenant-security-settings';
import { GET } from '@/app/api/t/[tenantSlug]/frameworks/[frameworkKey]/route';
import { getPermissionsForRole, parsePermissionsJson } from '@/lib/permissions';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logger } from '@/lib/observability/logger';
import type { AppError } from '@/lib/errors/types';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(240_000);

const prisma = prismaTestClient() as PrismaClient;
const P = `covtime${randomUUID().slice(0, 8)}`;
const fx = evidenceGapFixtures(prisma, P);
const FAMILY = `urn:${P}:own`;
const OTHER = `urn:${P}:other`;
const R = (key: string) => fx.requirements[`${P}-${key}`];

/** Mulberry32: the same seed is the same sequence. */
function seeded(seed: number) {
    let a = seed;
    const next = () => {
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    return { chance: (p: number) => next() < p, pick: <T,>(items: readonly T[]): T => items[Math.floor(next() * items.length)] };
}

const clock = async (): Promise<Date> => {
    const [{ at }] = await prisma.$queryRawUnsafe<{ at: Date }[]>(`SELECT date_trunc('milliseconds', clock_timestamp() AT TIME ZONE 'UTC') AS at`);
    await new Promise((resolve) => setTimeout(resolve, 3)); // The next write is after this millisecond.
    return at;
};
const sorted = (rows: readonly object[]) => rows.map((r) => JSON.stringify(Object.fromEntries(Object.entries(r).sort()))).sort();

/** The live tables, in the shape the repository answers in. */
async function live(tenantId: string, at: Date) {
    const [requirementLinks, controls, evidenceLinks, evidence, mappings] = [
        await prisma.controlRequirementLink.findMany({ where: { tenantId }, select: { controlId: true, requirementId: true, applicability: true } }),
        await prisma.control.findMany({ where: { tenantId, deletedAt: null }, select: { id: true, applicability: true } }),
        await prisma.evidenceControlLink.findMany({ where: { tenantId }, select: { controlId: true, evidenceId: true } }),
        await prisma.evidence.findMany({ where: { tenantId, OR: [{ deletedAt: null }, { deletedAt: { not: null } }] }, select: { id: true, status: true, isArchived: true, deletedAt: true, expiredAt: true } }),
        await prisma.requirementMapping.findMany({
            where: { id: { startsWith: P }, OR: [{ validTo: null }, { validTo: { gt: at } }] },
            select: { id: true, sourceRequirementId: true, targetRequirementId: true, strength: true },
        }),
    ];
    return {
        requirementLinks: sorted(requirementLinks),
        controls: sorted(controls.map((c) => ({ controlId: c.id, applicability: c.applicability }))),
        evidenceLinks: sorted(evidenceLinks),
        evidence: sorted(evidence.map((e) => ({ evidenceId: e.id, evidenceStatus: e.status, archived: e.isArchived, deleted: e.deletedAt !== null, expiredAt: e.expiredAt }))),
        mappings: sorted(mappings.map(({ id, ...m }) => ({ mappingId: id, ...m }))),
    };
}

/** The history at an instant, over every id that ever was. */
async function recorded(tenantId: string, ids: { controls: string[]; evidence: string[]; requirements: string[] }, at: Date) {
    const ctx = fx.ctx(tenantId);
    return runInTenantContext(ctx, async (db) => ({
        requirementLinks: sorted(await CoverageHistoryRepository.requirementLinks(db, ctx, ids.requirements, at, 1000)),
        controls: sorted(await CoverageHistoryRepository.controls(db, ctx, ids.controls, at)),
        evidenceLinks: sorted(await CoverageHistoryRepository.evidenceLinks(db, ctx, ids.controls, at, 1000)),
        evidence: sorted(await CoverageHistoryRepository.evidence(db, ctx, ids.evidence, at)),
        mappings: sorted(await CoverageHistoryRepository.mappingsInto(db, ctx, ids.requirements, at, 1000)),
    }));
}

/** Own requirements with an applicable control that holds evidence that counts: the readiness rule, in SQL of its own. */
async function evidencedNow(tenantId: string, frameworkId: string, family: string, at: Date): Promise<number> {
    const [{ n }] = await prisma.$queryRawUnsafe<{ n: bigint }[]>(
        `SELECT count(DISTINCT x.code) AS n FROM (
            SELECT DISTINCT ON (r."code", l."controlId") r."code", l."controlId", coalesce(l."applicability", c."applicability") AS applicability
              FROM "ControlRequirementLink" l
              JOIN "FrameworkRequirement" r ON r."id" = l."requirementId" JOIN "Framework" f ON f."id" = r."frameworkId"
              JOIN "Control" c ON c."id" = l."controlId" AND c."deletedAt" IS NULL
             WHERE l."tenantId" = $1 AND f."sourceUrn" = $3
             ORDER BY r."code", l."controlId", (f."id" = $2) DESC) x
          WHERE x.applicability <> 'NOT_APPLICABLE' AND EXISTS (
            SELECT 1 FROM "EvidenceControlLink" el JOIN "Evidence" e ON e."id" = el."evidenceId"
             WHERE el."controlId" = x."controlId" AND e."status" = 'APPROVED' AND NOT e."isArchived" AND e."deletedAt" IS NULL
               AND (e."expiredAt" IS NULL OR e."expiredAt" > $4::timestamp))`,
        tenantId, frameworkId, family, at.toISOString().replace('Z', ''),
    );
    return Number(n);
}

type Compared = Extract<InstantsCompared, { status: 'COMPARED' | 'NOT_ASSESSED' }>;

describeFn('coverage at a past instant', () => {
    let own: { id: string; key: string; sourceUrn: string | null };
    let twin: { id: string; key: string };
    let other: { id: string; key: string };
    let otherTwin: { id: string; key: string };

    beforeAll(async () => {
        own = await fx.framework(`${P}-own`, ['A1', 'A2', 'A3', 'A4', 'A5'], FAMILY);
        twin = await fx.framework(`${P}-twin`, ['A1', 'A2', 'A3', 'A4', 'A5'], FAMILY);
        other = await fx.framework(`${P}-other`, ['B1', 'B2', 'B3'], OTHER);
        otherTwin = await fx.framework(`${P}-otwin`, ['B1', 'B2', 'B3'], OTHER);
        await fx.mappings(other, twin, [['m1', 'B1', 'A3', 'INTERSECT'], ['m2', 'B2', 'A3', 'RELATED'], ['m3', 'B2', 'A4', 'EQUAL'], ['m4', 'B3', 'A5', 'SUBSET']]);
    });
    afterAll(async () => {
        await prisma.requirementMapping.deleteMany({ where: { id: { startsWith: P } } });
        await fx.cleanup();
    });

    const compareAt = (tenantId: string, instants: [Date, Date], ctx = fx.ctx(tenantId)) =>
        runInTenantContext(ctx, (db: PrismaTx) => compareInstants(db, ctx, own, instants)) as Promise<Compared>;

    it.each([20261231, 7])('the replay: every instant is given back, and any two compare as they stood (seed %i)', async (seed) => {
        const T = `${P}-replay${seed}`;
        await fx.tenant(T);
        const { chance, pick } = seeded(seed);
        const requirementIds = Object.values(fx.requirements);
        const ids = { controls: [] as string[], evidence: [] as string[], requirements: requirementIds };
        /** Those still there to be written to. */
        const alive = { controls: [] as string[], evidence: [] as string[] };
        const mappingIds = ['m1', 'm2', 'm3', 'm4', 'm5'].map((m) => `${P}-${m}`);
        const day = (n: number) => new Date(Date.now() + n * 86_400_000);
        const some = <V,>(items: readonly V[]) => items.filter(() => chance(0.25));
        const set = (table: string, id: string, column: string, value: unknown, cast = '') =>
            `UPDATE "${table}" SET "${column}" = ${value === null ? 'NULL' : `'${value instanceof Date ? value.toISOString() : String(value)}'${cast}`} WHERE "id" = '${id}'`;

        type Client = Pick<PrismaTx, 'control' | 'evidence' | 'controlRequirementLink' | 'evidenceControlLink' | 'requirementMapping' | '$executeRawUnsafe'>;
        const acts: ReadonlyArray<(db: Client) => Promise<unknown>> = [
            async (db) => {
                const c = await db.control.create({ data: { tenantId: T, code: `C${ids.controls.length}`, name: 'c', status: 'IMPLEMENTED' } });
                ids.controls.push(c.id);
                alive.controls.push(c.id);
            },
            async (db) => {
                const e = await db.evidence.create({ data: { tenantId: T, type: 'TEXT', title: 'e', status: pick(['APPROVED', 'APPROVED', 'DRAFT'] as const) } });
                ids.evidence.push(e.id);
                alive.evidence.push(e.id);
            },
            // Several at once, some of them there already.
            (db) => db.$executeRawUnsafe(
                `INSERT INTO "ControlRequirementLink" ("id", "tenantId", "controlId", "requirementId", "applicability")
                 SELECT gen_random_uuid()::text, $1, c."id", r."id", $4::"Applicability" FROM "Control" c, "FrameworkRequirement" r
                  WHERE c."id" = ANY($2::text[]) AND r."id" = ANY($3::text[]) ON CONFLICT DO NOTHING`,
                T, [pick(alive.controls), pick(alive.controls)], [pick(requirementIds), pick(requirementIds)], pick([null, null, 'NOT_APPLICABLE', 'APPLICABLE']),
            ),
            (db) => db.$executeRawUnsafe(
                `INSERT INTO "EvidenceControlLink" ("id", "tenantId", "controlId", "evidenceId", "updatedAt")
                 SELECT gen_random_uuid()::text, $1, c."id", e."id", now() FROM "Control" c, "Evidence" e
                  WHERE c."id" = ANY($2::text[]) AND e."id" = ANY($3::text[]) ON CONFLICT DO NOTHING`,
                T, some(alive.controls), some(alive.evidence),
            ),
            (db) => db.controlRequirementLink.deleteMany({ where: { tenantId: T, requirementId: { in: requirementIds.filter(() => chance(0.4)) } } }),
            (db) => db.evidenceControlLink.deleteMany({ where: { tenantId: T, evidenceId: pick(alive.evidence) } }),
            (db) => db.controlRequirementLink.updateMany({ where: { tenantId: T, requirementId: pick(requirementIds) }, data: { applicability: pick([null, 'NOT_APPLICABLE', 'APPLICABLE'] as const) } }),
            (db) => db.$executeRawUnsafe(set('Control', pick(alive.controls), 'applicability', pick(['APPLICABLE', 'NOT_APPLICABLE']), '::"Applicability"')),
            (db) => db.$executeRawUnsafe(set('Control', pick(alive.controls), 'deletedAt', pick([null, null, new Date()]), '::timestamp')),
            (db) => db.$executeRawUnsafe(set('Evidence', pick(alive.evidence), 'deletedAt', pick([null, null, new Date()]), '::timestamp')),
            (db) => db.$executeRawUnsafe(set('Evidence', pick(alive.evidence), 'status', pick(['APPROVED', 'APPROVED', 'NEEDS_REVIEW', 'REJECTED']), '::"EvidenceStatus"')),
            (db) => db.$executeRawUnsafe(set('Evidence', pick(alive.evidence), 'isArchived', pick([true, false]))),
            // Some expire between two of the instants.
            (db) => db.$executeRawUnsafe(set('Evidence', pick(alive.evidence), 'expiredAt', pick([null, day(-1), day(1), new Date(Date.now() + 40)]), '::timestamp')),
            // For good, with every link they had.
            (db) => {
                const [table, of] = pick([['Control', alive.controls], ['Evidence', alive.evidence]] as const);
                const [id] = of.length > 3 ? of.splice(0, 1) : [''];
                return db.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "id" = $1`, id);
            },
            (db) => db.requirementMapping.updateMany({ where: { id: pick(mappingIds) }, data: { strength: pick(['EQUAL', 'INTERSECT', 'RELATED', 'SUBSET'] as const) } }),
            (db) => db.requirementMapping.updateMany({ where: { id: pick(mappingIds) }, data: { validTo: pick([null, day(-1), day(1), new Date(Date.now() + 40)]) } }),
            async (db) => {
                if (await db.requirementMapping.deleteMany({ where: { id: `${P}-m5` } }).then((r) => r.count)) return;
                const set1 = await prisma.requirementMappingSet.findFirstOrThrow({ where: { targetFrameworkId: twin.id } });
                await db.requirementMapping.create({ data: { id: `${P}-m5`, mappingSetId: set1.id, sourceRequirementId: R('other:B3'), targetRequirementId: R('twin:A2'), strength: 'INTERSECT' } });
            },
        ];
        for (let i = 0; i < 4; i++) { await acts[0](prisma as never); await acts[1](prisma as never); }

        const steps: { at: Date; state: Awaited<ReturnType<typeof live>>; covered: number; evidenced: number; reach: object }[] = [];
        for (let i = 0; i < 200; i++) {
            const act = chance(0.3) ? pick(acts.slice(2, 5)) : pick(acts);
            if (chance(0.15)) {
                // Undone: the ids it made never were.
                const kept = [ids, alive].map((x) => ({ controls: [...x.controls], evidence: [...x.evidence] }));
                await prisma.$transaction(async (tx) => { await act(tx as never); throw new Error('undone'); }).catch((e: Error) => expect(e.message).toBe('undone'));
                [ids, alive].forEach((x, k) => Object.assign(x, kept[k]));
            } else {
                await act(prisma as never);
            }
            const at = await clock();
            steps.push({
                at,
                state: await live(T, at),
                covered: (await computeCoverage(fx.ctx(T), own.key)).mapped,
                evidenced: await evidencedNow(T, own.id, FAMILY, at),
                reach: (await computeInheritedCoverage(fx.ctx(T), own.key, { now: at })).summary,
            });
        }

        for (const [i, step] of steps.entries()) expect([i, await recorded(T, ids, step.at)]).toEqual([i, step.state]);
        // It is not one picture over and over.
        expect(new Set(steps.map((s) => JSON.stringify(s.state))).size).toBeGreaterThan(80);
        expect(new Set(steps.map((s) => JSON.stringify([s.covered, s.evidenced, s.reach]))).size).toBeGreaterThan(20);

        const figures = ({ covered, evidenced, reach }: (typeof steps)[number]) => {
            const { partiallyCovered, reviewNeeded, notCovered } = reach as { partiallyCovered: number; reviewNeeded: number; notCovered: number };
            return notCovered === 5 ? null : { total: 5, covered, evidenced: covered > 0 ? evidenced : null, partiallyCovered, reviewNeeded, notCovered };
        };
        const controlsOn = (step: (typeof steps)[number], code: string) => {
            const there = new Set(step.state.controls.map((c) => JSON.parse(c).controlId as string));
            const [a, b] = [R(`own:${code}`), R(`twin:${code}`)];
            return [...new Set(step.state.requirementLinks.map((l) => JSON.parse(l)).filter((l) => [a, b].includes(l.requirementId) && there.has(l.controlId)).map((l) => l.controlId as string))].sort();
        };
        for (let i = 0; i < 60; i++) {
            const [a, b] = [pick(steps), pick(steps)].sort((x, y) => x.at.getTime() - y.at.getTime());
            const compared = await compareAt(T, [a.at, b.at]);
            expect([compared.before, compared.after]).toEqual([figures(a), figures(b)]);
            for (const code of ['A1', 'A2', 'A3', 'A4', 'A5']) {
                const change = compared.changes.find((c) => c.code === code);
                const then = controlsOn(a, code).filter((id) => !change?.controlsRemoved.some((c) => c.controlId === id));
                expect([...then, ...(change?.controlsAdded.map((c) => c.controlId) ?? [])].sort()).toEqual(controlsOn(b, code));
                if (change?.direction === 'DOWN' || change?.direction === 'UP') expect(change.before).not.toEqual(change.after);
            }
            if (a.at.getTime() === b.at.getTime()) expect(compared.changes).toEqual([]);
        }
        expect(otherTwin.id).toBeTruthy();
    });

    describe('what is said', () => {
        const T = `${P}-said`;
        const names: Record<string, string> = {};
        let before: Date;
        let compared: Compared;

        beforeAll(async () => {
            await fx.tenant(T);
            await prisma.requirementMapping.deleteMany({ where: { id: { startsWith: P } } });
            await fx.mappings(other, own, [['s1', 'B1', 'A3', 'INTERSECT'], ['s2', 'B2', 'A4', 'INTERSECT']]);
            names.kept = await fx.control(T, 'KEPT', [R('own:A1')]);
            names.gone = await fx.control(T, 'GONE', [R('own:A2'), R('own:A1')]);
            names.unlinked = await fx.control(T, 'UNLINKED', [R('twin:A2')]);
            names.mapped = await fx.control(T, 'MAPPED', [R('otwin:B1')]);
            names.scoped = await fx.control(T, 'SCOPED', [R('own:A1')]);
            for (const why of ['EXPIRED', 'ARCHIVED', 'DELETED', 'UNLINKED', 'STATUS', 'stays']) names[why] = await fx.evidence(T, `Item ${why}`, [names.kept]);
            await fx.evidence(T, 'Of the control that goes', [names.gone]);
            before = await clock();

            await prisma.evidence.update({ where: { id: names.EXPIRED }, data: { expiredAt: new Date(Date.now() - 1000) } });
            await prisma.evidence.update({ where: { id: names.ARCHIVED }, data: { isArchived: true } });
            await prisma.$executeRawUnsafe(`DELETE FROM "Evidence" WHERE "id" = $1`, names.DELETED);
            await prisma.evidenceControlLink.deleteMany({ where: { evidenceId: names.UNLINKED } });
            await prisma.evidence.update({ where: { id: names.STATUS }, data: { status: 'NEEDS_REVIEW' } });
            names.fresh = await fx.evidence(T, 'Item fresh', [names.kept]);
            await prisma.$executeRawUnsafe(`UPDATE "Control" SET "deletedAt" = now() WHERE "id" = $1`, names.gone);
            await prisma.controlRequirementLink.deleteMany({ where: { controlId: names.unlinked } });
            await prisma.control.update({ where: { id: names.scoped }, data: { applicability: 'NOT_APPLICABLE' } });
            await prisma.requirementMapping.update({ where: { id: `${P}-s1` }, data: { strength: 'RELATED' } });
            await prisma.controlRequirementLink.create({ data: { tenantId: T, controlId: names.mapped, requirementId: R('other:B2') } });
            compared = await compareAt(T, [before, await clock()]);
        });

        it('why each evidence item stopped counting, and which came', () => {
            const a1 = compared.changes.find((c) => c.code === 'A1')!;
            const by = (x: { cause: string }, y: { cause: string }) => (x.cause < y.cause ? -1 : 1);
            const control = { controlId: names.kept, control: { code: 'KEPT', name: 'Control KEPT' }, controlWithheld: false };
            expect([...a1.evidenceLost].sort(by)).toEqual([
                { ...control, evidenceId: names.ARCHIVED, title: 'Item ARCHIVED', cause: 'ARCHIVED' },
                { ...control, evidenceId: names.DELETED, title: null, cause: 'DELETED' },
                { ...control, evidenceId: names.EXPIRED, title: 'Item EXPIRED', cause: 'EXPIRED' },
                { ...control, evidenceId: names.STATUS, title: 'Item STATUS', cause: 'STATUS', status: 'NEEDS_REVIEW' },
                { ...control, evidenceId: names.UNLINKED, title: 'Item UNLINKED', cause: 'UNLINKED' },
            ]);
            expect(a1.evidenceGained).toEqual([{ ...control, evidenceId: names.fresh, title: 'Item fresh' }]);
            // One item stays, so the requirement stands where it did.
            expect(a1.direction).toBe('SAME');
            expect(a1.applicabilityChanged).toEqual([{ controlId: names.scoped, control: { code: 'SCOPED', name: 'Control SCOPED' }, controlWithheld: false, applicable: false }]);
        });

        it('a requirement that lost its controls comes first, with what became of each; a deleted one has no name', () => {
            expect(compared.changes[0]).toMatchObject({
                code: 'A2', direction: 'DOWN',
                before: { covered: true, evidenced: true, reach: 'DIRECT' },
                after: { covered: false, evidenced: false, reach: 'NOT_COVERED' },
            });
            expect(compared.changes[0].controlsRemoved).toHaveLength(2);
            expect(compared.changes[0].controlsRemoved).toEqual(expect.arrayContaining([
                { controlId: names.gone, control: null, controlWithheld: false, cause: 'CONTROL_DELETED' },
                { controlId: names.unlinked, control: { code: 'UNLINKED', name: 'Control UNLINKED' }, controlWithheld: false, cause: 'UNLINKED' },
            ]));
        });

        it('a mapping that weakened, and one that reaches because a control was linked', () => {
            const route = (code: string) => compared.changes.find((c) => c.code === code)!;
            expect(route('A3')).toMatchObject({
                direction: 'DOWN', before: { reach: 'PARTIALLY_COVERED' }, after: { reach: 'REVIEW_NEEDED' },
                routes: [{ framework: { name: other.key }, code: 'B1', title: `${other.key} B1`, before: 'INTERSECT', after: 'RELATED', because: 'MAPPING' }],
            });
            expect(route('A4')).toMatchObject({ direction: 'UP', routes: [{ code: 'B2', before: null, after: 'INTERSECT', because: 'CONTROLS' }] });
            expect(compared.changes.map((c) => c.direction)).toEqual(['DOWN', 'DOWN', 'UP', 'SAME']);
        });

        it('another workspace sees none of it', async () => {
            const B = `${P}-stranger`;
            await fx.tenant(B);
            expect(await compareAt(B, [before, await clock()])).toEqual({ status: 'NOT_ASSESSED', evidence: 'SHOWN', before: null, after: null, changes: [] });
        });
    });

    describe('the two dates', () => {
        const T = `${P}-dates`;
        const noon = Date.parse(`${new Date().toISOString().slice(0, 10)}T12:00:00.000Z`);
        const ago = (n: number) => new Date(noon - n * 86_400_000);
        const daysAgo = (n: number) => ago(n).toISOString().slice(0, 10);
        /** Later the same day than anything this suite writes. */
        const NOW = new Date(noon + 86_400_000 / 2 - 1);
        let started: Date;
        let dated = BigInt(0);
        /** Give the rows just written another day. Only this test may: the triggers are off for it. */
        const onDay = (n: number) => prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRawUnsafe(`UPDATE "CoverageHistoryEvent" SET "at" = $2::timestamp WHERE "tenantId" = $1 AND "id" > $3::bigint`, T, ago(n).toISOString().replace('Z', ''), String(dated));
            [{ last: dated }] = await tx.$queryRawUnsafe<{ last: bigint }[]>(`SELECT max("id") AS last FROM "CoverageHistoryEvent" WHERE "tenantId" = $1`, T);
        });
        const startedAt = (at: Date) => prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRawUnsafe(`UPDATE "CoverageHistoryCapture" SET "startedAt" = $1::timestamp`, at.toISOString().replace('Z', ''));
        });
        const ask = (from: string, to: string, ctx = fx.ctx(T), caps = {}) => compareCoverageOverTime(ctx, own.key, { from, to }, { now: NOW, caps });
        const refused = (from: string, to: string, ctx = fx.ctx(T)) => ask(from, to, ctx).then(() => null, (e: AppError) => [e.status, e.details]);

        beforeAll(async () => {
            started = (await prisma.coverageHistoryCapture.findFirstOrThrow()).startedAt;
            await fx.tenant(T);
            await prisma.tenant.update({ where: { id: T }, data: { createdAt: ago(30) } });
            await prisma.tenantSecuritySettings.create({ data: { tenantId: T, coverageHistoryEnabled: true } });
            const c = await fx.control(T, 'ONE', [R('own:A1')]);
            await onDay(5);
            await startedAt(ago(5));
            await fx.evidence(T, 'Added later', [c]);
            await onDay(1);
            await prisma.controlRequirementLink.deleteMany({ where: { controlId: c } });
            await onDay(0);
        });
        afterAll(() => startedAt(started));

        it('a day stands for its end, and today for now', async () => {
            const answer = await ask(daysAgo(5), daysAgo(1));
            expect(answer).toMatchObject({
                enabled: true, framework: { key: own.key, name: own.key }, startsOn: daysAgo(5), today: daysAgo(0),
                comparison: { from: daysAgo(5), to: daysAgo(1), status: 'COMPARED', before: { covered: 1, evidenced: 0 }, after: { covered: 1, evidenced: 1 } },
            });
            expect(await ask(daysAgo(1), daysAgo(0))).toMatchObject({ comparison: { status: 'COMPARED', before: { covered: 1 }, after: null } });
        });

        it('without dates, only which days there are', async () => {
            expect(await compareCoverageOverTime(fx.ctx(T), own.key, null, { now: NOW })).toEqual({
                enabled: true, framework: { key: own.key, name: own.key }, startsOn: daysAgo(5), today: daysAgo(0), comparison: null,
            });
        });

        it('refuses a date before the history, one that has not come, and two that are not in order, each by name', async () => {
            const by = (reason: string, startsOn = daysAgo(5)) => [400, { reason, startsOn }];
            expect(await refused(daysAgo(6), daysAgo(1))).toEqual(by('DATE_BEFORE_HISTORY'));
            expect(await refused(daysAgo(2), daysAgo(-1))).toEqual(by('DATE_IN_FUTURE'));
            expect(await refused(daysAgo(2), daysAgo(2))).toEqual(by('DATES_NOT_IN_ORDER'));
            expect(await refused(daysAgo(1), daysAgo(3))).toEqual(by('DATES_NOT_IN_ORDER'));
            // A younger workspace has no days before its own first.
            const young = `${P}-young`;
            await fx.tenant(young);
            await prisma.tenantSecuritySettings.create({ data: { tenantId: young, coverageHistoryEnabled: true } });
            expect(await refused(daysAgo(3), daysAgo(1), fx.ctx(young))).toEqual(by('DATE_BEFORE_HISTORY', daysAgo(0)));
        });

        it('evidence is withheld from a reader who may not see it, and the rest is not', async () => {
            const appPermissions = getPermissionsForRole('READER');
            const answer = await ask(daysAgo(5), daysAgo(1), fx.ctx(T, 'OWNER', { appPermissions: { ...appPermissions, evidence: { ...appPermissions.evidence, view: false } } }));
            expect(answer).toMatchObject({ comparison: { evidence: 'WITHHELD', before: { covered: 1, evidenced: null }, after: { covered: 1, evidenced: null }, changes: [] } });
            expect(JSON.stringify(answer)).not.toContain('Added later');
        });

        it('a custom role that does not show controls is told a control changed, not its name, and not that it is deleted', async () => {
            const customRole = { controls: { view: false }, evidence: { view: true }, frameworks: { view: true } };
            const ctx = fx.ctx(T, 'READER', { appPermissions: parsePermissionsJson(customRole, 'READER') });
            const removed = async (by: typeof ctx) => {
                const answer = await ask(daysAgo(5), daysAgo(0), by);
                if (!answer.enabled || answer.comparison?.status !== 'COMPARED') throw new Error('not compared');
                return answer.comparison.changes[0].controlsRemoved;
            };
            const controlId = expect.any(String);
            const [named] = await removed(fx.ctx(T));
            expect(named).toEqual({ controlId, control: { code: expect.anything(), name: expect.any(String) }, controlWithheld: false, cause: 'UNLINKED' });
            expect(await removed(ctx)).toEqual([{ controlId, control: null, controlWithheld: true, cause: 'UNLINKED' }]);
            expect(JSON.stringify(await ask(daysAgo(5), daysAgo(0), ctx))).not.toContain(named.control!.name);
        });

        it('needs the framework’s own permission', async () => {
            const appPermissions = getPermissionsForRole('READER');
            const ctx = fx.ctx(T, 'OWNER', { appPermissions: { ...appPermissions, frameworks: { ...appPermissions.frameworks, view: false } } });
            await expect(ask(daysAgo(5), daysAgo(1), ctx)).rejects.toMatchObject({ status: 403 });
        });

        it.each(Object.keys(COVERAGE_HISTORY_READ_CAPS))('a cut read of %s gives no comparison, names itself and tells the operator', async (read) => {
            const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
            const second = await fx.control(T, `CUT-${read}`, [R('own:A2'), R('own:A3')]);
            await fx.evidence(T, 'x', [second]);
            await fx.evidence(T, 'y', [second]);
            const answer = await ask(daysAgo(1), daysAgo(0), fx.ctx(T), { [read]: 1 });
            const { comparison } = answer as Extract<typeof answer, { enabled: true }>;
            expect(comparison).toEqual({ from: daysAgo(1), to: daysAgo(0), status: 'INCOMPLETE', read, cap: 1 });
            expect(warn).toHaveBeenCalledWith(expect.stringContaining('not compared'), expect.objectContaining({ read, cap: 1, tenantId: T }));
            warn.mockRestore();
        });

        it('the switch is off until an admin turns it on, each change audited with both values, and the page asks through its own route', async () => {
            const W = `${P}-switch`;
            await fx.tenant(W);
            const ctx = fx.ctx(W);
            authMock.mockResolvedValue({
                user: {
                    id: ctx.userId, tenantId: W, role: 'OWNER', mfaPending: false, mfaPendingTenantIds: [], signInMethod: 'oauth',
                    memberships: [{ slug: W, role: 'OWNER', tenantId: W }], membershipsTruncated: false,
                },
            });
            const get = async (query = '') => {
                const res = await GET(new NextRequest(`http://localhost/api/t/${W}/frameworks/${own.key}?action=history${query}`), { params: Promise.resolve({ tenantSlug: W, frameworkKey: own.key }) } as never);
                return [res.status, await res.json()];
            };
            expect(await get()).toEqual([200, { enabled: false }]);
            for (const on of [true, true, false, true]) await updateTenantSecurityConfig(ctx, { coverageHistoryEnabled: on });
            const changes = await prisma.auditLog.findMany({ where: { tenantId: W, action: 'COVERAGE_HISTORY_SWITCH_CHANGED' }, orderBy: { createdAt: 'asc' } });
            expect(changes.map((c) => { const d = c.detailsJson as { before: object; after: object }; return [d.before, d.after]; })).toEqual(
                [[false, true], [true, false], [false, true]].map((pair) => pair.map((v) => ({ coverageHistoryEnabled: v }))),
            );
            expect(await get()).toEqual([200, expect.objectContaining({ enabled: true, comparison: null })]);
            const [status, refusal] = await get('&from=2001-01-01&to=2001-01-02');
            expect([status, refusal.error.details.reason]).toEqual([400, 'DATE_BEFORE_HISTORY']);
            // One date, a date that is none, and a word that is not asked for.
            for (const query of ['&from=2027-01-01', '&from=2027-13-01&to=2027-01-02', '&from=yesterday&to=today']) expect((await get(query))[0]).toBe(400);
        });
    });
});
