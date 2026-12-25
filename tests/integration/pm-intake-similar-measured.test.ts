/**
 * HOW WELL "SIMILAR" DOES BY WORDS (roadmap 7.2a), on sixty labelled requests
 * (`tests/fixtures/pm-similar-requests.ts`), with the module's own dictionary in
 * a real Postgres: precision (of what is shown, how much is the same request)
 * and recall (of what is the same, how much is shown), over the whole answer a
 * person gets, five at most.
 *
 * IT HOLDS A FLOOR. The numbers below are the measured ones, rounded down. A
 * change that makes either worse goes red here: mend it, or lower the number in
 * the same change and say what was gained for it. A change that makes one better
 * raises it. `npx jest … pm-intake-similar-measured` prints the table without
 * `--silent`, thresholds around the chosen one included.
 *
 * What it does not say: how well it does in a workspace. The set is made up, and
 * made hard.
 */
import type { PrismaClient } from '@prisma/client';

import { SIMILAR_MIN_SCORE, similarByWords, wordsToStem, type ComparedText } from '@/app-layer/domain/pm/intake-similar';
import { SearchVectorRepository } from '@/app-layer/repositories/pm/SearchVectorRepository';
import { findSimilarToRequest } from '@/app-layer/usecases/pm/intake-similar';
import { runInPmReadContext } from '@/lib/pm/db-context';
import { SIMILAR_SHOWN } from '@/lib/pm/intake/types';

import { LABELLED_REQUESTS } from '../fixtures/pm-similar-requests';
import { prismaTestClient } from '../helpers/db';
import { PmKnowledgeWorld } from '../helpers/pm-knowledge-world';
import { DB_AVAILABLE } from './db-helper';

/** Measured on 25 December 2026, rounded down to two places. */
const FLOOR = {
    requests: { precision: 0.77, recall: 0.76 },
    items: { precision: 0.76, recall: 0.72 },
} as const;

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const world = new PmKnowledgeWorld(prisma, 'pm-simset');

/** What was shown for the request at `asked`, as places in the set. */
type Shown = ReadonlyMap<number, readonly number[]>;

const sameAs = (asked: number) => LABELLED_REQUESTS.flatMap((r, i) => (i !== asked && r.about !== null && r.about === LABELLED_REQUESTS[asked]!.about ? [i] : []));

function measure(shown: Shown, lang?: 'en' | 'bg') {
    const asked = [...shown.keys()].filter((i) => !lang || LABELLED_REQUESTS[i]!.lang === lang);
    const count = (of: (i: number) => number) => asked.reduce((sum, i) => sum + of(i), 0);
    const right = count((i) => shown.get(i)!.filter((j) => sameAs(i).includes(j)).length);
    const all = count((i) => shown.get(i)!.length);
    const wanted = count((i) => sameAs(i).length);
    return { precision: right / all, recall: right / wanted, right, shown: all, wanted };
}

const line = (name: string, m: ReturnType<typeof measure>) =>
    `${name.padEnd(28)} precision ${m.precision.toFixed(3)}  recall ${m.recall.toFixed(3)}  (${m.right} right of ${m.shown} shown, ${m.wanted} to find)`;

describeFn('"Similar" by words, on the labelled set', () => {
    const report: string[] = [];
    const send = async (i: number) => {
        const { title, body } = LABELLED_REQUESTS[i]!;
        const { tenantId, userId } = world.owner();
        return (
            await prisma.intakeRequest.create({
                data: { tenantId, projectId: i % 2 ? world.one : world.two, channel: 'INTERNAL_FORM', requesterUserId: userId, title, requestBody: body },
                select: { id: true },
            })
        ).id;
    };
    /** The answer for a request, as places in the set. `own`: the place of the request itself, where its twin is among the records. */
    const placesShown = async (id: string, ids: readonly string[], own?: number) => {
        const { hits } = await findSimilarToRequest(world.owner(), id);
        expect(hits.length).toBeLessThanOrEqual(SIMILAR_SHOWN);
        return hits.map((h) => ids.indexOf(h.id)).filter((i) => i !== own);
    };
    const hold = (name: string, shown: Shown, floor: { precision: number; recall: number }) => {
        const all = measure(shown);
        report.push(line(name, all), line('  English', measure(shown, 'en')), line('  Bulgarian', measure(shown, 'bg')));
        expect(all.precision).toBeGreaterThanOrEqual(floor.precision);
        expect(all.recall).toBeGreaterThanOrEqual(floor.recall);
    };

    beforeAll(async () => {
        await world.open();
        delete process.env.PM_KNOWLEDGE;
    });
    afterAll(async () => {
        console.log(`\n${report.join('\n')}\n`);
        await world.close();
        await prisma.$disconnect();
    });

    it('the set is what it says: sixty, half in each language', () => {
        expect(LABELLED_REQUESTS).toHaveLength(60);
        expect(LABELLED_REQUESTS.filter((r) => r.lang === 'bg')).toHaveLength(30);
        expect(LABELLED_REQUESTS.filter((r, i) => r.about !== null && sameAs(i).length === 0)).toEqual([]);
    });

    it('requests among themselves', async () => {
        const ids: string[] = [];
        for (const i of LABELLED_REQUESTS.keys()) ids.push(await send(i));
        const shown = new Map<number, number[]>();
        for (const [i, id] of ids.entries()) shown.set(i, await placesShown(id, ids));
        await prisma.intakeRequest.deleteMany({ where: { tenantId: world.tenantId } });
        hold('Requests', shown, FLOOR.requests);
    });

    it('a request among the same sixty as work items', async () => {
        const ids: string[] = [];
        for (const r of LABELLED_REQUESTS) ids.push(await world.item(r.title, { description: r.body ?? undefined }));
        const shown = new Map<number, number[]>();
        for (const i of ids.keys()) {
            const id = await send(i);
            shown.set(i, await placesShown(id, ids, i));
            await prisma.intakeRequest.deleteMany({ where: { id } });
        }
        hold('Work items', shown, FLOOR.items);
    });

    it('the threshold is the one this set chooses', async () => {
        const texts = LABELLED_REQUESTS.map((r): ComparedText => ({ title: r.title, text: r.body }));
        const stems = await runInPmReadContext(world.owner(), (db) => SearchVectorRepository.stemsOf(db, wordsToStem(texts)));
        const at = (min: number) => {
            const shown = new Map(texts.map((t, i) => [i, similarByWords(t, texts.map((o, j) => (j === i ? { title: '', text: null } : o)), stems, min).slice(0, SIMILAR_SHOWN).map((s) => s.index)] as const));
            const m = measure(shown);
            return { ...m, f1: (2 * m.precision * m.recall) / (m.precision + m.recall) };
        };
        const around = [-0.1, -0.05, 0, 0.05, 0.1].map((d) => Number((SIMILAR_MIN_SCORE + d).toFixed(2)));
        for (const min of around) report.push(line(`  from ${min.toFixed(2)}`, at(min)));
        expect(Math.max(...around.map((min) => at(min).f1))).toBe(at(SIMILAR_MIN_SCORE).f1);
    });
});
