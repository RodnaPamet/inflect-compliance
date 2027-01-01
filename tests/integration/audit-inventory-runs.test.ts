/**
 * What is kept of a valuation and what the auditor makes of it (Infleqt Audit 7c),
 * against a real database. The numbers are `audit-inventory-valuation.test.ts`'s.
 *
 *   - A run is made once, whole or not at all; each thing that cannot be compared is
 *     refused by name, also when it only became so while the run was made.
 *   - A large one waits for imports, for the night and for another large one.
 *   - Data a run stands on cannot be deleted until the run is set aside.
 *   - A decision speaks of a listed item, a conclusion of the whole; another person
 *     reviews; what a test count found damaged is said and makes a conclusion old.
 *   - The Excel file holds all of it, with nothing in it that runs.
 *   - Nobody outside the workspace or without the standing does any of it.
 */
import { randomUUID } from 'crypto';
import JSZip from 'jszip';
import { Role, type PrismaClient } from '@prisma/client';

jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: jest.fn(async () => ({ id: 'j' })) }));
jest.mock('@/lib/audit-datasets/quiet-hours', () => jest.requireActual('../helpers/dataset-work').hours);
jest.mock('@/app-layer/services/upload-disk-room', () => jest.requireActual('../helpers/dataset-work').disk);
const USUAL = { hour: 1_000, live: 20, kept: 100, large: 200_000, listed: 10_000 };
const limits = { ...USUAL };
jest.mock('@/lib/audit-inventory/runs', () =>
    Object.defineProperties({ ...jest.requireActual('@/lib/audit-inventory/runs') }, {
        CALCULATIONS_AN_HOUR: { get: () => limits.hour }, RUNS_LIVE_MAX: { get: () => ({ VALUATION: limits.live, AGEING: 20, COUNT_COMPARISON: 100 }) }, RUNS_KEPT_MAX: { get: () => limits.kept },
        LARGE_CALCULATION_ROWS: { get: () => limits.large }, RESULTS_LISTED_MAX: { get: () => limits.listed },
    }),
);

import { prismaTestClient } from '../helpers/db';
import { machine, resetMachine } from '../helpers/dataset-work';
import { inventoryWorld, refusal, refusalDetails } from '../helpers/inventory-world';
import { runInTenantContext } from '@/lib/db-context';
import { clearAllRateLimits } from '@/lib/security/rate-limit';
import { AuditDatasetRepository } from '@/app-layer/repositories/AuditDatasetRepository';
import { AuditInventoryReadRepository } from '@/app-layer/repositories/AuditInventoryReadRepository';
import { AuditInventoryRunRepository } from '@/app-layer/repositories/AuditInventoryRunRepository';
import { nextTurnAt } from '@/app-layer/services/audit-dataset-turn';
import { deleteAuditDataset } from '@/app-layer/usecases/audit-datasets';
import { getInventoryItem, getInventoryReadiness } from '@/app-layer/usecases/audit-inventory';
import { setInventoryCountAside, startInventoryCount } from '@/app-layer/usecases/audit-inventory-counts';
import { recordInventoryEntry } from '@/app-layer/usecases/audit-inventory-counting';
import { purgeSoftDeletedTenants } from '@/app-layer/usecases/tenant-purge';
import { exportInventoryRun } from '@/app-layer/usecases/audit-inventory-run-export';
import { concludeInventoryRun, decideInventoryResult, reviewInventoryRun } from '@/app-layer/usecases/audit-inventory-run-judgement';
import { getInventoryRun, listInventoryResults, listInventoryRuns, makeInventoryRun, setInventoryRunAside, type ResultRow, type RunView } from '@/app-layer/usecases/audit-inventory-runs';
import {
    ConcludeInventoryCountSchema, DecideInventoryResultSchema, MakeInventoryRunSchema, RecordInventoryEntrySchema, ReviewInventoryCountSchema, SetInventoryCountAsideSchema, SetInventoryRunAsideSchema, StartInventoryCountSchema,
} from '@/app-layer/schemas/audit-inventory.schemas';
import type { ValuationOutcome } from '@/lib/audit-inventory/valuation';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const world = inventoryWorld(prisma);
const { A, B, COMPLIANCE, at, ctxOf, dataset, stockList } = world;

beforeAll(world.make);
beforeEach(clearAllRateLimits);
afterEach(async () => {
    Object.assign(limits, USUAL);
    jest.restoreAllMocks();
    resetMachine();
    await world.clearWork();
});
afterAll(async () => {
    await world.clear();
    await prisma.$disconnect();
});

const ann = () => ctxOf(A);
/** An assistant: does fieldwork, reviews nothing. */
const boris = () => ctxOf(A, Role.EDITOR, { userId: world.people.boris });
const manager = () => ctxOf(A, Role.ADMIN, { userId: world.people.boris });

/** КОД-1 can be sold for 155 less than it is carried at; КОД-2 is right; КОД-3 has no price. */
const LIST = [
    { itemCode: 'КОД-1', quantity: '100', amount: '1200', itemName: 'Меден чайник', productGroup: 'Съдове', unit: 'бр' },
    { itemCode: 'КОД-2', quantity: '50', amount: '400', itemName: '=1+1', productGroup: 'Съдове', unit: 'бр' },
    { itemCode: 'КОД-3', quantity: '3', amount: '900', itemName: 'Тиган', productGroup: null, unit: 'бр' },
];
const PRICES = [{ itemCode: 'КОД-1', unitPrice: '13.2', unit: 'бр' }, { itemCode: 'КОД-2', unitPrice: '18', unit: 'бр' }];
const prices = (tenantId = A) => dataset('PRICE_LIST', PRICES, { vatIncluded: true, tenantId, label: 'Цени' });
const fromPrices = (datasetId: string, more: object = {}) => ({ from: 'PRICE_LIST', datasetId, sellingCost: '5', completionCost: '0', vatRate: '20', discount: '0', later: { days: 90, used: true }, ...more });
const making = (datasetId: string, choices: object = {}, tenantId = A) =>
    MakeInventoryRunSchema.parse({ auditId: at[tenantId]!.audit, procedure: 'VALUATION', datasetId, groups: null, selling: null, purchases: null, smallest: { amount: '1', percent: '0' }, commandKey: randomUUID(), ...choices });
const make = (datasetId: string, choices: object = {}, ctx = ann()) => makeInventoryRun(ctx, making(datasetId, choices));

async function example(more: object = {}): Promise<{ run: RunView; list: string; priceList: string }> {
    const [list, priceList] = [await stockList(LIST), await prices()];
    return { run: await make(list, { selling: fromPrices(priceList), ...more }), list, priceList };
}
const rowsOf = async (run: { id: string }, outcome: ValuationOutcome = 'ABOVE_SELLING_PRICE', ctx = ann()): Promise<ResultRow[]> => (await listInventoryResults(ctx, run.id, { outcome })).rows;
const decision = (more: object = {}) => DecideInventoryResultSchema.parse({ outcome: 'ABOVE_SELLING_PRICE', rank: 1, after: 0, code: 'ERROR', note: 'Говорихме с продавача', commandKey: randomUUID(), ...more });
const decide = (run: { id: string }, more: object = {}, ctx = ann()) => decideInventoryResult(ctx, run.id, decision(more));
const conclude = (run: { id: string }, { standsOn, lastSignOff }: Pick<RunView, 'standsOn' | 'lastSignOff'>, conclusion = 'Обезценката трябва да се осчетоводи', ctx = ann()) =>
    concludeInventoryRun(ctx, run.id, ConcludeInventoryCountSchema.parse({ conclusion, standsOn, after: lastSignOff, commandKey: randomUUID() }));
const review = (run: { id: string }, conclusion: number, ctx = manager()) => reviewInventoryRun(ctx, run.id, ReviewInventoryCountSchema.parse({ conclusion, commandKey: randomUUID() }));
const asideFor = (code: string, note: string | null = null) => SetInventoryRunAsideSchema.parse({ setAside: { code, note } });
const setAside = (run: { id: string }, ctx = ann()) => setInventoryRunAside(ctx, run.id, asideFor('WRONG_SETTINGS'));

describe('a run', () => {
    it('is kept with what it was made with, and read back', async () => {
        const { run, list, priceList } = await example();
        const [stock, price] = await Promise.all([list, priceList].map((id) => prisma.auditDataset.findUniqueOrThrow({ where: { id } })));
        expect(run).toMatchObject({
            number: 1, procedure: 'VALUATION', formulaVersion: 1, formulasChanged: false, closed: false, newer: null, warnings: [], setAside: null, conclusion: null, conclusions: [], conclusionOutOfDate: false, changedSince: null, lastSignOff: 0, damaged: [],
            list: { datasetId: list, label: 'Stock', day: '2025-12-31', currency: 'EUR', contentHash: stock!.contentHash, kind: 'STOCK_LIST', warnings: [], rowsRemoved: false, deleted: false },
            sources: [{ role: 'PRICE', datasetId: priceList, label: 'Цени', contentHash: price!.contentHash, day: '2025-12-31', currency: 'EUR', kind: 'PRICE_LIST', deleted: false }],
            parameters: { groups: null, selling: { from: 'PRICE_LIST', datasetId: priceList, sellingCost: '5', completionCost: '0', vatRate: '20', discount: '0', later: { days: 90, used: true } }, purchases: null, smallest: { amount: '1', percent: '0' } },
            audit: { id: at[A]!.audit, title: 'FY2025', status: 'IN_PROGRESS' }, madeBy: { id: world.people.ann, name: 'Ann Auditor' },
            decided: { ABOVE_SELLING_PRICE: { items: 0, amount: '0', explained: '0' } },
            can: { record: true, review: false, export: true },
        });
        expect(await getInventoryRun(ann(), run.id)).toEqual(run);
        const listed = await listInventoryRuns(ann(), { auditId: at[A]!.audit, procedure: 'VALUATION' });
        expect(listed).toMatchObject({ audit: { title: 'FY2025' }, closed: false, newestId: run.id, can: { make: true } });
        expect(listed.runs).toEqual([Object.fromEntries(Object.keys(listed.runs[0]!).map((key) => [key, (run as unknown as Record<string, unknown>)[key]]))]);
        const [row] = await rowsOf(run);
        expect(row).toMatchObject({ outcome: 'ABOVE_SELLING_PRICE', rank: 1, code: 'КОД-1', name: 'Меден чайник', group: 'Съдове', unit: 'бр', about: '155', left: '155', decisions: [], damaged: [], canDecide: true });
    });

    it('sent again is the same one, and with other choices it is refused; twice at once it is one', async () => {
        const [list, priceList] = [await stockList(LIST), await prices()];
        const input = making(list, { selling: fromPrices(priceList) });
        const [one, two] = await Promise.allSettled([makeInventoryRun(ann(), input), makeInventoryRun(ann(), input)]);
        // The second waits for nothing: it is told that the first is being made, and finds it when it asks again.
        const made = [one, two].flatMap((settled) => (settled.status === 'fulfilled' ? [settled.value.id] : []));
        expect(new Set(made).size).toBe(1);
        for (const settled of [one, two]) if (settled.status === 'rejected') expect(await refusal(Promise.reject(settled.reason))).toEqual([409, 'CALCULATION_WAITS']);
        expect((await makeInventoryRun(ann(), input)).id).toBe(made[0]);
        // Written another way it is the same choice.
        expect((await makeInventoryRun(ann(), { ...input, smallest: { amount: '1.00', percent: '0.0' } })).id).toBe(made[0]);
        expect(await refusal(makeInventoryRun(ann(), { ...input, smallest: { amount: '2', percent: '0' } }))).toEqual([409, 'COMMAND_KEY_REUSED']);
        expect(await refusal(makeInventoryRun(boris(), input))).toEqual([409, 'COMMAND_KEY_REUSED']);
        expect(await prisma.auditInventoryRun.count({ where: { tenantId: A } })).toBe(1);
    });

    it('sent again and let in only after the first was kept is the first, and no second one', async () => {
        const [list, priceList] = [await stockList(LIST), await prices()];
        const input = making(list, { selling: fromPrices(priceList) });
        const asItIs = AuditInventoryReadRepository.takeDrawTurn.bind(AuditInventoryReadRepository);
        let first: RunView | undefined;
        jest.spyOn(AuditInventoryReadRepository, 'takeDrawTurn').mockImplementationOnce(async (...args) => {
            first = await makeInventoryRun(ann(), input);
            return asItIs(...args);
        });
        expect((await makeInventoryRun(ann(), input)).id).toBe(first!.id);
        expect(await prisma.auditInventoryRun.count({ where: { tenantId: A } })).toBe(1);
    });

    it('is of one audit: the list and the prices of another one in the workspace are not found', async () => {
        const [list, priceList] = [await stockList(LIST), await prices()];
        const other = await prisma.audit.create({ data: { tenantId: A, title: 'FY2024', status: 'IN_PROGRESS' } });
        const asked = (datasetId: string, choices: object) => refusal(makeInventoryRun(ann(), { ...making(datasetId, choices), auditId: other.id }));
        expect(await asked(list, { selling: fromPrices(priceList) })).toEqual([404, null]);
        await make(list, { selling: fromPrices(priceList) });
        const { runs, choices } = await listInventoryRuns(ann(), { auditId: other.id, procedure: 'VALUATION' });
        expect([runs, choices.stockLists, choices.priceLists]).toEqual([[], [], []]);
        await prisma.audit.delete({ where: { id: other.id } });
    });

    it('two at once are two with their own numbers, or one waits by name', async () => {
        const [list, priceList] = [await stockList(LIST), await prices()];
        const settled = await Promise.allSettled([1, 2, 3].map(() => make(list, { selling: fromPrices(priceList) })));
        const numbers = settled.flatMap((one) => (one.status === 'fulfilled' ? [one.value.number] : []));
        expect(numbers.length).toBeGreaterThan(0);
        expect([...numbers].sort()).toEqual(numbers.map((_, i) => i + 1));
        for (const one of settled) if (one.status === 'rejected') expect(await refusalDetails(Promise.reject(one.reason))).toEqual({ reason: 'CALCULATION_WAITS', waitsFor: 'ANOTHER_CALCULATION' });
    });

    it('lists the largest, and says how many there are when it cannot list all', async () => {
        limits.listed = 2;
        const list = await stockList(Array.from({ length: 5 }, (_, i) => ({ itemCode: `КОД-${i}`, quantity: '1', amount: String(100 + i) })));
        const run = await make(list, { selling: fromPrices(await dataset('PRICE_LIST', Array.from({ length: 5 }, (_, i) => ({ itemCode: `КОД-${i}`, unitPrice: '10' })), { vatIncluded: false }), { vatRate: null }) });
        expect([run.figures.selling!.above.items, run.figures.listed.ABOVE_SELLING_PRICE]).toEqual([5, 2]);
        expect(await listInventoryResults(ann(), run.id, { outcome: 'ABOVE_SELLING_PRICE' })).toMatchObject({ rows: [{ code: 'КОД-4', rank: 1 }, { code: 'КОД-3', rank: 2 }], nextAfter: null, listed: 2 });
        const sheets = await sheetsIn((await exportInventoryRun(ann(), run.id, 'en')).bytes);
        expect(sheets['Above selling price']!.at(-1)!.filter((cell) => cell !== null)).toEqual(['2 of 5 items are listed here, the largest first. The figures in the summary are of all of them.']);
        expect(new Map(sheets.Summary!.map(([what, value]) => [what, value])).get('Carried above what it can be sold for: items listed')).toBe('2 of 5, the largest first');
    });

    it('is paged by fifty', async () => {
        const codes = Array.from({ length: 120 }, (_, i) => `КОД-${String(i).padStart(3, '0')}`);
        const run = await make(await stockList(codes.map((itemCode) => ({ itemCode, quantity: '1', amount: '20' }))), { purchases: { datasetId: await dataset('PURCHASE_COSTS', codes.map((itemCode) => ({ itemCode, onDate: '2025-12-01', unitCost: '7' })), { from: '2025-01-01' }), includesVat: false, vatRate: null } });
        const seen: string[] = [];
        const sizes: number[] = [];
        for (let after: string | undefined; ; ) {
            const page: Awaited<ReturnType<typeof listInventoryResults>> = await listInventoryResults(ann(), run.id, { outcome: 'ABOVE_LAST_PURCHASE', after });
            sizes.push(page.rows.length);
            seen.push(...page.rows.map(({ code }) => code));
            if (page.nextAfter === null) break;
            after = page.nextAfter;
        }
        expect([sizes, seen]).toEqual([[50, 50, 20], codes]);
    });

    it('over chosen groups judges only those, and "without a group" is one of them', async () => {
        const [list, priceList] = [await stockList(LIST), await prices()];
        const some = await make(list, { groups: ['Съдове'], selling: fromPrices(priceList) });
        expect(some.figures.all).toEqual({ items: 2, value: '1600' });
        expect(await refusal(make(list, { groups: [null], selling: fromPrices(priceList) }))).toEqual([409, 'NO_ITEM_IN_COMMON']);
        expect(await refusal(make(list, { groups: ['съдове'], selling: fromPrices(priceList) }))).toEqual([400, 'GROUP_NOT_IN_LIST']);
    });
});

describe('what cannot be compared is refused by name, and nothing is kept', () => {
    it('for what is chosen', async () => {
        const [list, priceList] = [await stockList(LIST), await prices()];
        const sales = await dataset('SALES_LINES', [{ itemCode: 'КОД-1', onDate: '2026-01-05', quantity: '1', amount: '10' }], { from: '2026-01-01', day: '2026-01-31', vatIncluded: false });
        const costs = await dataset('PURCHASE_COSTS', [{ itemCode: 'КОД-1', onDate: '2025-12-05', unitCost: '10' }], { from: '2025-01-01' });
        const strange = await dataset('PRICE_LIST', [{ itemCode: '1', unitPrice: '10' }], { vatIncluded: false });
        const withoutValue = await stockList([{ itemCode: 'КОД-1', quantity: '1' }]);
        const fromSales = (more: object = {}) => ({ from: 'SALES', datasetId: sales, sellingCost: '0', completionCost: '0', vatRate: null, firstDay: '2026-01-01', lastDay: '2026-01-31', smallestShare: '1', ...more });
        const bought = (more: object) => ({ purchases: { datasetId: costs, includesVat: false, vatRate: null, ...more } });
        const cases: Array<[Promise<unknown>, number, string]> = [
            [make(list), 409, 'NO_PRICE_TO_COMPARE'],
            [make(priceList, { selling: fromPrices(priceList) }), 409, 'NOT_A_STOCK_LIST'],
            [make(withoutValue, { selling: fromPrices(priceList) }), 409, 'STOCK_VALUE_MISSING'],
            [make(list, { selling: fromPrices(sales) }), 400, 'WRONG_KIND_OF_DATA'],
            [make(list, { selling: fromPrices(priceList, { sellingCost: '60', completionCost: '40' }) }), 400, 'COSTS_TAKE_THE_WHOLE_PRICE'],
            [make(list, { selling: fromPrices(priceList, { vatRate: null }) }), 400, 'VAT_RATE_NEEDED'],
            [make(list, { selling: fromPrices(strange) }), 400, 'VAT_RATE_NOT_NEEDED'],
            [make(list, { selling: fromPrices(strange, { vatRate: null }) }), 409, 'NO_ITEM_IN_COMMON'],
            [make(list, { selling: fromSales({ firstDay: '2026-01-31', lastDay: '2026-01-01' }) }), 400, 'DAYS_NOT_IN_ORDER'],
            [make(list, { selling: fromSales({ firstDay: '2025-12-31' }) }), 400, 'SALES_DAYS_NOT_COVERED'],
            [make(list, { selling: fromSales({ lastDay: '2026-02-01' }) }), 400, 'SALES_DAYS_NOT_COVERED'],
            [make(list, bought({ includesVat: true })), 400, 'VAT_RATE_NEEDED'],
            [make(list, bought({ vatRate: '20' })), 400, 'VAT_RATE_NOT_NEEDED'],
        ];
        for (const [asked, status, reason] of cases) expect([reason, await refusal(asked).catch((err) => err)]).toEqual([reason, [status, reason]]);
        // Which of the files it is about, so that the form says it beside that one.
        const sideOf = async (asked: Promise<unknown>) => (await refusalDetails(asked))?.side;
        expect(await sideOf(make(priceList, { selling: fromPrices(priceList) }))).toBe('LIST');
        expect(await sideOf(make(list, { selling: fromPrices(sales) }))).toBe('SELLING');
        expect(await sideOf(make(list, { purchases: { datasetId: sales, includesVat: false, vatRate: null } }))).toBe('PURCHASES');
        expect(await refusal(make('nothing', { selling: fromPrices(priceList) }))).toEqual([404, null]);
        expect(await refusal(make(list, { selling: fromPrices('nothing') }))).toEqual([404, null]);
        expect(await prisma.auditInventoryRun.count({ where: { tenantId: A } })).toBe(0);
    });

    it('for the state of the client’s data', async () => {
        const [list, priceList] = [await stockList(LIST), await prices()];
        const asked = () => refusal(make(list, { selling: fromPrices(priceList) }));
        /** As it stood before a seal or after a failure, which no act of a person brings about. */
        const put = (id: string, set: string) =>
            prisma.$transaction(async (owner) => {
                await owner.$executeRawUnsafe('SET LOCAL session_replication_role = replica');
                await owner.$executeRawUnsafe(`UPDATE "AuditDataset" SET ${set} WHERE "id" = '${id}'`);
            });
        for (const [set, reason] of [
            [`"summaryStatus" = 'PENDING', "summarisedAt" = NULL`, 'DATASET_NOT_SUMMARISED'],
            [`"summaryStatus" = 'FAILED', "summarisedAt" = NULL, "summaryFailure" = 'STALLED', "summaryTries" = 99`, 'DATASET_SUMMARY_FAILED'],
            [`"summaryStatus" = 'READY', "summarisedAt" = now(), "summaryFailure" = NULL, "summaryTries" = 1`, null],
        ] as const) {
            await put(list, set);
            expect([reason, await asked()]).toEqual([reason, reason && [409, reason]]);
        }
        await prisma.auditDataset.update({ where: { id: priceList }, data: { linesRemovedAt: new Date(), linesRemovedByUserId: world.people.ann } });
        expect(await asked()).toEqual([409, 'DATASET_LINES_REMOVED']);
        expect(await refusalDetails(make(list, { selling: fromPrices(priceList) }))).toMatchObject({ side: 'SELLING' });
    });

    it('for the size of a decimal, a day that is none and a key nobody asked for', () => {
        const base = { auditId: 'a', procedure: 'VALUATION', datasetId: 'd', groups: null, selling: null, purchases: null, smallest: { amount: '1', percent: '0' }, commandKey: randomUUID() };
        expect(MakeInventoryRunSchema.safeParse(base).success).toBe(true);
        const sales = { from: 'SALES', datasetId: 's', sellingCost: '0', completionCost: '0', vatRate: null, firstDay: '2026-01-01', lastDay: '2026-01-31', smallestShare: '1' };
        for (const wrong of [{ groups: [] }, { groups: ['a', 'a'] }, { smallest: { amount: '-1', percent: '0' } }, { smallest: { amount: '1', percent: '100' } }, { smallest: { amount: '1.001', percent: '0' } }, { tenantId: 'x' }, { procedure: 'COUNT_COMPARISON' }, { selling: { ...sales, firstDay: '2026-02-30' } }, { selling: { ...sales, discount: '1' } }, { selling: { ...sales, vatRate: '1e1' } }, { selling: { ...sales, sellingCost: undefined } }, { purchases: { datasetId: 'p' } }]) {
            expect([wrong, MakeInventoryRunSchema.safeParse({ ...base, ...wrong }).success]).toEqual([wrong, false]);
        }
    });

    it('when it only became so while the run was made: the audit completed, a list deleted, prices removed', async () => {
        const [list, priceList] = [await stockList(LIST), await prices()];
        const asked = () => refusal(make(list, { selling: fromPrices(priceList) }));
        const { audit } = at[A]!;
        const during = (when: 'prepare' | 'planAsUsual', change: () => Promise<unknown>) => {
            const asItIs = AuditInventoryRunRepository[when].bind(AuditInventoryRunRepository) as (...args: unknown[]) => Promise<void>;
            jest.spyOn(AuditInventoryRunRepository, when).mockImplementationOnce(async (...args: unknown[]) => {
                await asItIs(...args);
                await change();
            });
        };
        // Before its statement and after it: either way everything of it is taken back.
        for (const when of ['prepare', 'planAsUsual'] as const) {
            during(when, () => prisma.audit.update({ where: { id: audit }, data: { status: 'COMPLETED' } }));
            expect([when, await asked()]).toEqual([when, [409, 'AUDIT_CLOSED']]);
            await prisma.audit.update({ where: { id: audit }, data: { status: 'IN_PROGRESS' } });
        }
        during('planAsUsual', () => prisma.auditDataset.update({ where: { id: priceList }, data: { linesRemovedAt: new Date(), linesRemovedByUserId: world.people.ann } }));
        expect(await asked()).toEqual([409, 'DATASET_LINES_REMOVED']);
        let otherPrices = await dataset('PRICE_LIST', PRICES.slice(0, 1), { vatIncluded: true });
        const other = await stockList(LIST.slice(0, 2));
        // Deleted by hand, with nothing standing on it yet.
        for (const id of [otherPrices, other]) {
            during('prepare', () => deleteAuditDataset(ann(), id));
            expect(await refusal(make(other, { selling: fromPrices(otherPrices) }))).toEqual([404, null]);
            if (id === otherPrices) otherPrices = await dataset('PRICE_LIST', PRICES.slice(1), { vatIncluded: true });
        }
        expect(await prisma.auditInventoryRun.count({ where: { tenantId: A } })).toBe(0);
        expect(await prisma.auditInventoryResult.count({ where: { tenantId: A } })).toBe(0);
    });

    it('when there are too many, and one set aside makes room until a hundred were kept', async () => {
        Object.assign(limits, { live: 2, kept: 3 });
        const { run, list, priceList } = await example();
        const again = () => make(list, { selling: fromPrices(priceList) });
        await again();
        expect(await refusalDetails(again())).toEqual({ reason: 'RUNS_MAX', max: 2, of: 'LIVE' });
        await setAside(run);
        const third = await again();
        expect(third.number).toBe(3);
        await setAside(third);
        expect(await refusalDetails(again())).toEqual({ reason: 'RUNS_MAX', max: 3, of: 'KEPT' });
    });

    it('when it takes too long: it is stopped and nothing is left', async () => {
        const [list, priceList] = [await stockList(LIST), await prices()];
        jest.spyOn(AuditInventoryRunRepository, 'planAsUsual').mockImplementationOnce(async (db) => {
            await db.$queryRaw`SELECT set_config('statement_timeout', '50', true)`;
            await db.$queryRaw`SELECT pg_sleep(5)::text`;
        });
        expect(await refusal(make(list, { selling: fromPrices(priceList) }))).toEqual([409, 'CALCULATION_TOO_LONG']);
        expect(await prisma.auditInventoryRun.count({ where: { tenantId: A } })).toBe(0);
    });
});

it('has the database stop it: a usual one after a minute, a large one after three', async () => {
    const [list, priceList] = [await stockList(LIST), await prices()];
    const said: string[] = [];
    const asItIs = AuditInventoryRunRepository.planAsUsual.bind(AuditInventoryRunRepository);
    jest.spyOn(AuditInventoryRunRepository, 'planAsUsual').mockImplementation(async (db) => {
        const [now] = await db.$queryRaw<Array<{ at: string }>>`SELECT current_setting('statement_timeout') AS "at"`;
        said.push(now!.at);
        await asItIs(db);
    });
    await make(list, { selling: fromPrices(priceList) });
    limits.large = 4;
    await make(list, { selling: fromPrices(priceList) });
    expect(said).toEqual(['1min', '3min']);
});

describe('a large one takes its turn', () => {
    it('beside imports, the night and another large one; a small one asks nobody', async () => {
        const [list, priceList] = [await stockList(LIST), await prices()];
        const again = () => refusalDetails(make(list, { selling: fromPrices(priceList) }));
        jest.spyOn(AuditDatasetRepository, 'countTurns').mockResolvedValue({ working: 1 } as Awaited<ReturnType<typeof AuditDatasetRepository.countTurns>>);
        expect(await again()).toBeUndefined();
        limits.large = 4;
        expect(await again()).toEqual({ reason: 'CALCULATION_WAITS', waitsFor: 'CLIENT_DATA' });
        jest.restoreAllMocks();
        machine.quietUntil = new Date('2026-01-02T05:30:00Z');
        expect(await again()).toEqual({ reason: 'CALCULATION_WAITS', waitsFor: 'QUIET_HOURS', after: '2026-01-02T05:30:00.000Z' });
        machine.quietUntil = null;
        await prisma.$transaction(async (other) => {
            expect(await AuditDatasetRepository.takeCalculationPlace(other)).toBe(true);
            expect(await again()).toEqual({ reason: 'CALCULATION_WAITS', waitsFor: 'ANOTHER_CALCULATION' });
        });
        expect(await again()).toBeUndefined();
    });

    it('and holds the turn of an import until it ends', async () => {
        limits.large = 4;
        const [list, priceList] = [await stockList(LIST), await prices()];
        const turns: Array<Date | null> = [];
        const asItIs = AuditInventoryRunRepository.planAsUsual.bind(AuditInventoryRunRepository);
        jest.spyOn(AuditInventoryRunRepository, 'planAsUsual').mockImplementationOnce(async (db) => {
            await asItIs(db);
            turns.push(await prisma.$transaction((owner) => nextTurnAt(owner)));
        });
        await make(list, { selling: fromPrices(priceList) });
        turns.push(await prisma.$transaction((owner) => nextTurnAt(owner)));
        expect([turns[0] instanceof Date, turns[1]]).toEqual([true, null]);
    });

    it('and a workspace starts so many in an hour: one that was refused was work too, one told to wait or already made was not', async () => {
        limits.hour = 2;
        const [list, priceList, input] = await example().then(({ list: l, priceList: p }) => [l, p, making(l, { selling: fromPrices(p) })] as const);
        await prisma.$transaction(async (other) => {
            await AuditInventoryReadRepository.takeDrawTurn(other, ann());
            expect(await refusal(makeInventoryRun(ann(), input))).toEqual([409, 'CALCULATION_WAITS']);
        });
        const elsewhere = await dataset('PRICE_LIST', [{ itemCode: 'ДРУГ', unitPrice: '10' }], { vatIncluded: true });
        expect(await refusal(make(list, { selling: fromPrices(elsewhere) }))).toEqual([409, 'NO_ITEM_IN_COMMON']);
        expect(await refusalDetails(make(list, { selling: fromPrices(priceList) }))).toEqual({ reason: 'CALCULATION_WAITS', waitsFor: 'HOUR_IS_FULL', after: expect.stringMatching(/^\d{4}-/) });
    });
});

describe('the client’s data under a run', () => {
    it('cannot be deleted, neither the list nor the prices, until the run is set aside', async () => {
        const { run, list, priceList } = await example();
        for (const id of [list, priceList]) {
            expect(await refusalDetails(deleteAuditDataset(ann(), id))).toEqual({ reason: 'DATASET_IN_USE', uses: [{ kind: 'VALUATION', id: run.id, number: 1 }] });
        }
        expect(await refusal(setInventoryRunAside(ann(), run.id, asideFor('OTHER_REASON')))).toEqual([400, 'NOTE_NEEDED']);
        const aside = await setInventoryRunAside(ann(), run.id, asideFor('OTHER_REASON', 'Грешен файл'));
        expect(aside).toMatchObject({ setAside: { code: 'OTHER_REASON', note: 'Грешен файл', by: { name: 'Ann Auditor' } }, newer: null, can: { record: false, review: false, export: true } });
        expect(await setInventoryRunAside(ann(), run.id, asideFor('OTHER_REASON', 'Грешен файл'))).toEqual(aside);
        expect(await refusal(setAside(run))).toEqual([409, 'RUN_SET_ASIDE']);
        for (const act of [decide(run), conclude(run, aside), review(run, 1)]) expect(await refusal(act)).toEqual([409, 'RUN_SET_ASIDE']);
        await deleteAuditDataset(ann(), list);
        // What was found is still there, and says that the list is gone.
        expect(await getInventoryRun(ann(), run.id)).toMatchObject({ list: { deleted: true, label: 'Stock' }, sources: [{ deleted: false }], figures: run.figures });
        expect((await rowsOf(run))[0]).toMatchObject({ code: 'КОД-1', excess: '155', canDecide: false });
    });

    it('what can be chosen says why it cannot, and whose header says what of VAT', async () => {
        const list = await stockList(LIST);
        const bare = await stockList([{ itemCode: 'КОД-1', quantity: '1' }], { label: 'Bare' });
        const own = await stockList([{ itemCode: 'КОД-1', quantity: '1', unitCost: '1', amount: '1' }], { label: 'Own' });
        const priceList = await prices();
        const costs = await dataset('PURCHASE_COSTS', [{ itemCode: 'КОД-1', onDate: '2025-12-05', unitCost: '10' }], { from: '2025-01-01', headers: { unitCost: 'Цена с ДДС' } });
        await prisma.auditDataset.update({ where: { id: priceList }, data: { linesRemovedAt: new Date(), linesRemovedByUserId: world.people.ann } });
        const { choices } = await listInventoryRuns(ann(), { auditId: at[A]!.audit, procedure: 'VALUATION' });
        expect(choices).toEqual({
            stockLists: [
                { datasetId: own, label: 'Own', currency: 'EUR', rows: 1, day: '2025-12-31', why: null, ownArithmetic: true },
                { datasetId: bare, label: 'Bare', currency: null, rows: 1, day: '2025-12-31', why: 'STOCK_VALUE_MISSING', ownArithmetic: false },
                { datasetId: list, label: 'Stock', currency: 'EUR', rows: 3, day: '2025-12-31', why: null, ownArithmetic: false },
            ],
            priceLists: [{ datasetId: priceList, label: 'Цени', currency: 'EUR', rows: 2, why: 'DATASET_LINES_REMOVED', periodStart: null, periodEnd: '2025-12-31', vatIncluded: true }],
            sales: [],
            purchases: [{ datasetId: costs, label: 'PURCHASE_COSTS', currency: 'EUR', rows: 1, why: null, periodStart: '2025-01-01', periodEnd: '2025-12-31', costHeader: 'Цена с ДДС', headerSaysVat: 'INCLUDED' }],
        });
    });
});

describe('a decision', () => {
    it('explains a part of one difference, with its sign, and the last one counts', async () => {
        const list = await stockList([{ itemCode: 'КОД-1', quantity: '10', unitCost: '10', amount: '80' }]);
        const run = await make(list);
        const about = { outcome: 'DOES_NOT_MULTIPLY' as const };
        expect((await rowsOf(run, 'DOES_NOT_MULTIPLY'))[0]).toMatchObject({ multiplied: '-20', about: '-20', left: '-20' });
        const first = await decide(run, { ...about, code: 'UNIT_DIFFERENCE', explained: '5+2.5', note: 'В кашони' });
        expect(first.row).toMatchObject({ left: '-12.5', decisions: [{ ordinal: 1, about: '-20', explained: '-7.5', code: 'UNIT_DIFFERENCE', note: 'В кашони', by: { name: 'Ann Auditor' } }] });
        expect(first.run.decided.DOES_NOT_MULTIPLY).toEqual({ items: 1, amount: '20', explained: '7.5' });
        const second = await decide(run, { ...about, after: 1 }, boris());
        expect(second.row).toMatchObject({ left: '-20', decisions: [{ ordinal: 1 }, { ordinal: 2, explained: '0', code: 'ERROR', by: { name: 'Борис Преброител' } }] });
        expect(second.run.decided.DOES_NOT_MULTIPLY).toEqual({ items: 1, amount: '20', explained: '0' });
        expect(second.run.standsOn).not.toBe(first.run.standsOn);
    });

    it('is taken about the largest difference client data can make, and is told in the figures', async () => {
        const most = '999999999999999.999999';
        const run = await make(await stockList([{ itemCode: 'КОД-1', quantity: most, unitCost: most, amount: '1' }, { itemCode: 'КОД-1', quantity: most, unitCost: most, amount: '1' }]));
        const [row] = await rowsOf(run, 'DOES_NOT_MULTIPLY');
        expect(row!.about).toBe('-1999999999999999999995999999998');
        const { row: decided } = await decide(run, { outcome: 'DOES_NOT_MULTIPLY', code: 'UNIT_DIFFERENCE', explained: '1' });
        expect(decided.decisions[0]).toMatchObject({ about: row!.about, explained: '-1' });
    });

    it('is refused with its reason, and sent again it is one', async () => {
        const { run } = await example();
        const explained = { code: 'PRICE_NOT_TYPICAL' };
        for (const [more, status, reason] of [
            [{ note: '   ' }, 400, 'NOTE_NEEDED'],
            [{ ...explained, explained: 'сто' }, 400, 'AMOUNT_INVALID'],
            [{ ...explained, explained: '0' }, 400, 'EXPLAINED_NEEDED'],
            [{ ...explained, explained: '155.01' }, 400, 'EXPLAINED_TOO_MUCH'],
            [{ after: 1 }, 409, 'DECISION_CHANGED'],
        ] as const) expect([reason, await refusal(decide(run, more))]).toEqual([reason, [status, reason]]);
        for (const more of [{ rank: 2 }, { outcome: 'ABOVE_LAST_PURCHASE' }]) expect([more, await refusal(decide(run, more))]).toEqual([more, [404, null]]);
        // What was not tested has no difference to decide about.
        for (const wrong of [{ outcome: 'NOT_TESTED' }, { code: 'ERROR', explained: '1' }, { code: 'OTHER' }, { code: 'GOODS_IN_TRANSIT', explained: '1' }]) expect([wrong, DecideInventoryResultSchema.safeParse({ ...decision(), ...wrong }).success]).toEqual([wrong, false]);
        const input = decision({ ...explained, explained: '155' });
        const sent = await Promise.all([decideInventoryResult(ann(), run.id, input), decideInventoryResult(ann(), run.id, input)]);
        expect(sent.map(({ row }) => [row.left, row.decisions.length])).toEqual([['0', 1], ['0', 1]]);
        expect(await refusal(decideInventoryResult(ann(), run.id, { ...input, note: 'Друго' }))).toEqual([409, 'COMMAND_KEY_REUSED']);
        // Two who read the same page: the second reads the first.
        const both = await Promise.allSettled([decide(run, { after: 1 }), decide(run, { after: 1 }, boris())]);
        expect(both.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    });
});

describe('a conclusion and its review', () => {
    it('is given on what was read, reviewed by another person, and grows old with the first decision', async () => {
        const { run } = await example();
        expect(await refusal(review(run, 1))).toEqual([409, 'NOT_CONCLUDED']);
        expect(await refusal(conclude(run, run, '  '))).toEqual([400, 'CONCLUSION_NEEDED']);
        const { run: decided } = await decide(run, { code: 'PRICE_NOT_TYPICAL', explained: '55' });
        expect(await refusal(conclude(run, run))).toEqual([409, 'RESULTS_CHANGED']);
        const concluded = await conclude(run, decided);
        const figures = { found: { ABOVE_SELLING_PRICE: { items: 1, amount: '155', decided: { items: 1, amount: '155', explained: '55' } }, ABOVE_LAST_PURCHASE: { items: 0, amount: '0', decided: { items: 0, amount: '0', explained: '0' } }, DOES_NOT_MULTIPLY: { items: 0, amount: '0', decided: { items: 0, amount: '0', explained: '0' } } }, notTested: { items: 1, value: '900', unknown: 0 }, tested: { all: { items: 3, value: '2500' }, selling: { items: 2, value: '1600' }, purchases: null, ownRows: null }, damaged: [] };
        expect(concluded).toMatchObject({ lastSignOff: 1, conclusionOutOfDate: false, conclusion: { by: { name: 'Ann Auditor' }, outOfDate: false, reviewed: null } });
        expect(concluded.conclusions).toEqual([{ ordinal: 1, text: 'Обезценката трябва да се осчетоводи', by: { id: world.people.ann, name: 'Ann Auditor' }, at: expect.any(String), review: null, figures }]);
        expect(await refusal(conclude(run, decided))).toEqual([409, 'CONCLUSION_CHANGED']);
        expect(await refusal(review(run, 1, ann()))).toEqual([403, 'OWN_CONCLUSION']);
        // Offered to whom it is not refused.
        const offered = async (ctx = manager()) => (await getInventoryRun(ctx, run.id)).can.review;
        expect([await offered(), await offered(ann())]).toEqual([true, false]);
        const reviewed = await review(run, 1);
        expect(reviewed.conclusions[0]!.review).toMatchObject({ by: { name: 'Борис Преброител' } });
        expect(await refusal(review(run, 1))).toEqual([409, 'ALREADY_REVIEWED']);
        expect(await offered()).toBe(false);
        expect(reviewed.changedSince).toBeNull();
        const { run: later } = await decide(run, { after: 1 });
        expect(later).toMatchObject({ conclusionOutOfDate: true, conclusion: { outOfDate: true } });
        // What was recorded after it, so that nobody has to look for it.
        expect(later.changedSince).toEqual({ decisions: [{ outcome: 'ABOVE_SELLING_PRICE', rank: 1, code: 'КОД-1', name: 'Меден чайник', decision: 'ERROR', by: { id: world.people.ann, name: 'Ann Auditor' }, at: expect.any(String) }], more: false, damaged: [] });
        expect((await conclude(run, later, 'Втора мисъл', manager())).conclusions.map(({ ordinal, text }) => [ordinal, text])).toEqual([[3, 'Втора мисъл'], [1, 'Обезценката трябва да се осчетоводи']]);
        expect(await refusal(review(run, 1, ann()))).toEqual([409, 'CONCLUSION_CHANGED']);
        await decide(run, { after: 2 });
        expect(await refusal(review(run, 3, ann()))).toEqual([409, 'CONCLUSION_OUT_OF_DATE']);
        expect(await offered(ann())).toBe(false);
        // The figures it was given on stay.
        expect((await getInventoryRun(ann(), run.id)).conclusions[1]!.figures).toEqual(figures);
    });

    it('sent again is one, and of a completed audit there is none, though everything is read and exported', async () => {
        const { run } = await example();
        const input = ConcludeInventoryCountSchema.parse({ conclusion: 'Вярно', standsOn: run.standsOn, after: 0, commandKey: randomUUID() });
        await concludeInventoryRun(ann(), run.id, input);
        const reviewing = ReviewInventoryCountSchema.parse({ conclusion: 1, commandKey: randomUUID() });
        await reviewInventoryRun(manager(), run.id, reviewing);
        await prisma.audit.update({ where: { id: at[A]!.audit }, data: { status: 'COMPLETED' } });
        expect((await concludeInventoryRun(ann(), run.id, input)).lastSignOff).toBe(2);
        expect((await reviewInventoryRun(manager(), run.id, reviewing)).lastSignOff).toBe(2);
        expect(await refusal(concludeInventoryRun(ann(), run.id, { ...input, conclusion: 'Невярно' }))).toEqual([409, 'COMMAND_KEY_REUSED']);
        for (const act of [decide(run), conclude(run, { standsOn: run.standsOn, lastSignOff: 2 }), review(run, 1), setAside(run)]) expect(await refusal(act)).toEqual([409, 'AUDIT_CLOSED']);
        expect(await refusal(make(run.list.datasetId, { selling: run.parameters.selling }))).toEqual([409, 'AUDIT_CLOSED']);
        expect(await getInventoryRun(ann(), run.id)).toMatchObject({ closed: true, can: { record: false, review: false, export: true } });
        expect((await rowsOf(run))[0]!.canDecide).toBe(false);
        expect((await exportInventoryRun(ann(), run.id, 'bg')).fileName).toBe('valuation-1.xlsx');
    });
});

it('what a test count of the list found damaged is said beside its item, and makes a conclusion old', async () => {
    const { run, list } = await example();
    await conclude(run, run);
    const count = await startInventoryCount(ann(), StartInventoryCountSchema.parse({ auditId: at[A]!.audit, label: 'Годишно', countedOn: '2025-12-31', countMoment: 'END_OF_DAY', commandKey: randomUUID(), draw: { method: 'RANDOM', datasetId: list, asked: 3, sizeReason: 'Всички' } }));
    const lineOf = (code: string) => count.lines.find((line) => line.code === code)!.id;
    const enter = (code: string, typed: string, damaged: string) => recordInventoryEntry(ann(), count.id, RecordInventoryEntrySchema.parse({ lineId: lineOf(code), kind: 'COUNTED', round: 1, knownParts: 0, typed, damaged, countedOn: '2025-12-31', commandKey: randomUUID() }));
    await enter('КОД-1', '100', '7');
    await enter('КОД-2', '50', '2');
    await enter('КОД-3', '3', '0');
    const said = await getInventoryRun(ann(), run.id);
    const by = { count: { id: count.id, number: 1, label: 'Годишно', countedOn: '2025-12-31' } };
    expect(said.damaged).toEqual([
        { code: 'КОД-1', name: 'Меден чайник', group: 'Съдове', unit: 'бр', ...by, damaged: '7', counted: '100', listed: [{ outcome: 'ABOVE_SELLING_PRICE', rank: 1 }] },
        { code: 'КОД-2', name: '=1+1', group: 'Съдове', unit: 'бр', ...by, damaged: '2', counted: '50', listed: [] },
    ]);
    expect(said).toMatchObject({ conclusionOutOfDate: true, changedSince: { decisions: [], damaged: ['КОД-1', 'КОД-2'] } });
    // Another list of the audit is other goods, whatever their codes are.
    const elsewhere = await make(await stockList([{ itemCode: 'КОД-1', quantity: '1', amount: '900', unit: 'бр' }], { label: 'Другият склад' }), { selling: run.parameters.selling });
    expect([elsewhere.damaged, (await rowsOf(elsewhere))[0]!.signs]).toEqual([[], []]);
    expect((await rowsOf(run))[0]).toMatchObject({ signs: ['DAMAGED_AT_COUNT'], damaged: [{ damaged: '7', counted: '100' }] });
    // The run itself found the same as before.
    expect(said.figures).toEqual(run.figures);
    // Over other groups it is nobody's business, and a count set aside says nothing.
    expect((await make(list, { groups: [null], purchases: { datasetId: await dataset('PURCHASE_COSTS', [{ itemCode: 'КОД-3', onDate: '2025-12-01', unitCost: '1' }], { from: '2025-01-01' }), includesVat: false, vatRate: null } })).damaged).toEqual([]);
    const { version } = await prisma.auditInventoryCount.findUniqueOrThrow({ where: { id: count.id } });
    await setInventoryCountAside(ann(), count.id, SetInventoryCountAsideSchema.parse({ expectedVersion: version, setAside: { code: 'WRONG_SETTINGS', note: null } }));
    expect(await getInventoryRun(ann(), run.id)).toMatchObject({ damaged: [], conclusionOutOfDate: false });
});

/** The sheets of a workbook, as text and numbers. */
async function sheetsIn(bytes: Uint8Array): Promise<Record<string, Array<Array<string | number | null>>>> {
    const zip = await JSZip.loadAsync(bytes);
    const read = (path: string) => zip.file(path)!.async('string');
    const plain = (text: string) => text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&apos;', "'").replaceAll('&amp;', '&');
    const names = [...(await read('xl/workbook.xml')).matchAll(/<sheet name="([^"]*)"/g)].map((match) => plain(match[1]!));
    const found: Record<string, Array<Array<string | number | null>>> = {};
    for (const [i, name] of names.entries()) {
        const xml = await read(`xl/worksheets/sheet${i + 1}.xml`);
        expect(xml).not.toContain('<f>');
        found[name] = [...xml.matchAll(/<row [^>]*?(?:\/>|>([^]*?)<\/row>)/g)].map((row) => {
            const cells: Array<string | number | null> = [];
            for (const cell of (row[1] ?? '').matchAll(/<c r="([A-Z]+)\d+"[^>]*?(?:\/>|>([^]*?)<\/c>)/g)) {
                const column = [...cell[1]!].reduce((at, letter) => at * 26 + letter.charCodeAt(0) - 64, 0) - 1;
                while (cells.length < column) cells.push(null);
                const text = /<t[^>]*>([^]*?)<\/t>/.exec(cell[2] ?? '');
                const number = /<v>(.*?)<\/v>/.exec(cell[2] ?? '');
                cells.push(text ? plain(text[1]!) : number ? Number(number[1]) : null);
            }
            return cells;
        });
    }
    return found;
}

describe('the Excel file', () => {
    it('has what was compared, every figure, the items, the decisions and the conclusions', async () => {
        const list = await stockList([...LIST, { itemCode: '=КОД-4', quantity: '10', amount: '123456789012.345678', unit: 'бр' }]);
        const costs = await dataset('PURCHASE_COSTS', [{ itemCode: 'КОД-1', onDate: '2025-12-10', unitCost: '11.4', unit: 'бр' }], { from: '2025-01-01', label: 'Доставки' });
        const run = await make(list, { selling: fromPrices(await prices()), purchases: { datasetId: costs, includesVat: false, vatRate: null } });
        await decide(run, { code: 'OTHER', explained: '55', note: '@виж фактурата' });
        const { run: decided } = await decide(run, { after: 1, code: 'PRICE_NOT_TYPICAL', explained: '100' });
        await conclude(run, decided, '+Обезценка');
        await review(run, 1);
        const { bytes, fileName } = await exportInventoryRun(boris(), run.id, 'en');
        expect(fileName).toBe('valuation-1.xlsx');
        const { Summary: summary, 'Above selling price': above, 'Above purchase cost': dearer, 'Not tested': notTested, Decisions: decisions, 'No purchase to compare': notCompared, 'Damaged at a count': damaged, Conclusions: conclusions, ...none } = await sheetsIn(bytes);
        expect(none).toEqual({});
        const said = new Map(summary!.map(([what, value]) => [what, value]));
        expect(said.get('How the net realisable value is worked out')).toMatch(/less the usual discount/);
        expect(Object.fromEntries([...said].filter(([what]) => !/SHA-256|^This file|^Calculated by|^Concluded by|^Reviewed by|^How|^What counts|^What this/.test(String(what))))).toEqual({
            What: 'Value', Client: `${A} Ltd`, 'Audit firm': expect.stringMatching(/-firm$/), Audit: 'FY2025', Calculation: 'Valuation 1', State: 'In use', 'Version of the formulas': 1,
            'Stock list': 'Stock', 'Currency of the stock list, and of every figure worked out': 'EUR', 'Day of the stock list': '2025-12-31', 'File of the client with the stock list': 'stock.csv', 'Product group': 'All',
            'Price list': 'Цени', 'Currency of the price list': 'EUR', 'Day of the price list, from which a price without a date counts': '2025-12-31', 'File of the client with the prices': 'stock.csv',
            'Usual discount, % of the price': 0, 'Lower prices looked for so many days after the list': 90, 'A later lower price is compared with': 'Yes', 'VAT in the selling prices, %, taken off': 20, 'Costs of selling, % of the price without VAT and after the discount': 5, 'Costs of completing, % of the same price': 0,
            'Purchase costs': 'Доставки', 'Currency of the purchase costs': 'EUR', 'Last day the purchases cover': '2025-12-31', 'File of the client with the purchases': 'stock.csv', 'VAT in the purchase costs, %, taken off': 'The prices are without VAT', 'Smallest difference listed': 1, 'Smallest difference listed, % of the value': 0,
            'Items of the list': 4, 'What they are carried at, together': '123456791512.345678', 'Of that, items carried above zero': '123456791512.345678', 'Items carried below zero': 0, 'What those below zero are carried at': 0, 'Items without a value, or with only a part of it': 0, 'Items with neither quantity nor value': 0,
            'Items of the stock list that are in the price list': 2, 'Items tested against a selling price': 2, 'What the items tested against a selling price are carried at, of those above zero': 1_600, 'Items carried above what they can be sold for': 1,
            'Items above what they can be sold for by no more than your smallest difference, not listed': 0, 'Items not tested against a selling price. Not in the price list': 2, 'What those not tested against a selling price are carried at. Not in the price list': '123456789912.345678',
            'Items of the stock list that are in the purchases': 1, 'Items compared with the last purchase': 1, 'What the items compared with the last purchase are carried at, of those above zero': 1_200, 'Items carried above the last purchase cost': 1,
            'Items above the last purchase only by rounding or by no more than your smallest difference, not listed': 0, 'Items not compared with a purchase. No purchase of it up to the day of the stock list': 3, 'What those not compared with a purchase are carried at. No purchase of it up to the day of the stock list': '123456790312.345678',
            'By how much they are carried above what they can be sold for, after the costs of selling': 155, 'By how much those are above what they can be sold for': 0, 'By how much they are carried above the last purchase cost': 60, 'By how much those are above the last purchase': 0,
            'Carried above what it can be sold for: items listed': 1, 'Carried above the last purchase cost: items listed': 1, 'Not tested: items listed': 2, 'Not compared with a purchase: items listed': 3,
            'Carried above what it can be sold for: items decided on': 1, 'Carried above what it can be sold for: difference decided on': 155, 'Carried above what it can be sold for: explained of it': 100, 'Items found damaged at a test count': 0,
            Conclusion: '+Обезценка', 'Given before the last change': 'No',
        });
        expect(summary!.map(([what]) => what).filter((what, i, all) => all.indexOf(what) !== i && what !== 'What counts only as rounding')).toEqual([]);
        const column = (sheet: Array<Array<string | number | null>>, name: string) => sheet.slice(1).map((row) => row[sheet[0]!.indexOf(name)] ?? null);
        expect([column(above!, 'Code'), column(above!, 'Selling price for one, without VAT and after the discount (EUR)'), column(above!, 'Net realisable value: can be sold for, less the costs of selling and completing (EUR)'), column(above!, 'Carried above the net realisable value by (EUR)'), column(above!, 'Last decision'), column(above!, 'Left as an error (EUR)')]).toEqual([['КОД-1'], [11], [1_045], [155], ['The price is not a usual one'], [55]]);
        expect([column(dearer!, 'Last purchase cost for one, without VAT (EUR)'), column(dearer!, 'Bought on'), column(dearer!, 'Carried above the last purchase cost by (EUR)')]).toEqual([[11.4], ['2025-12-10'], [60]]);
        expect([column(notTested!, 'Code'), column(notTested!, 'Value in the list (EUR)'), column(notTested!, 'Why it was not tested against a selling price')]).toEqual([['=КОД-4', 'КОД-3'], ['123456789012.345678', 900], ['Not in the price list', 'Not in the price list']]);
        expect(decisions!.slice(1).map((row) => row.slice(1, 9))).toEqual([['КОД-1', 'Меден чайник', 1, 155, 'Another reason', 55, '@виж фактурата', 'No'], ['КОД-1', 'Меден чайник', 2, 155, 'The price is not a usual one', 100, 'Говорихме с продавача', 'Yes']]);
        expect(column(notCompared!, 'Why it was not compared with a purchase')).toEqual(Array(3).fill('No purchase of it up to the day of the stock list'));
        expect(damaged!.slice(1).flat().filter((cell) => cell !== null)).toEqual(['No test count of this list found damaged goods.']);
        expect([column(conclusions!, 'Conclusion'), column(conclusions!, 'Now'), column(conclusions!, 'Reviewed by')]).toEqual([['+Обезценка'], ['The last one'], ['Борис Преброител']]);
        expect(String(column(conclusions!, 'What the calculation said then')[0])).toBe('Carried above what it can be sold for: 1 item, 155.00 EUR.\nCarried above the last purchase cost: 1 item, 60.00 EUR.\nTested against a selling price: 2 of 4 items, 1,600.00 EUR of 123,456,791,512.35 EUR.\nNot tested: 2 items, 123,456,789,912.35 EUR.\nCarried above what it can be sold for. Decided: 1. Explained: 100.00 EUR.');
    });

    it('names the currency of each file, where the two differ, and has every row of the list’s arithmetic', async () => {
        const list = await stockList([{ itemCode: 'КОД-1', quantity: '10', unitCost: '10', amount: '80' }, { itemCode: 'КОД-2', quantity: '1', unitCost: '5', amount: '15' }, { itemCode: 'КОД-2', quantity: '1', unitCost: '5', amount: '-5' }], { currency: 'BGN' });
        const run = await make(list, { selling: fromPrices(await dataset('PRICE_LIST', [{ itemCode: 'КОД-1', unitPrice: '1' }, { itemCode: 'КОД-2', unitPrice: '100' }], { vatIncluded: false }), { vatRate: null }) });
        const { Summary: summary, 'Above selling price': above, Arithmetic: own, 'With a note': marked } = await sheetsIn((await exportInventoryRun(ann(), run.id, 'en')).bytes);
        const said = new Map(summary!.map(([what, value]) => [what, value]));
        expect([said.get('Currency of the stock list, and of every figure worked out'), said.get('Currency of the price list')]).toEqual(['BGN', 'EUR']);
        const at_ = (sheet: typeof above, name: string) => { expect(sheet![0]).toContain(name); return sheet![1]![sheet![0]!.indexOf(name)]; };
        expect([at_(above, 'Selling price for one in the file (EUR)'), at_(above, 'Carried above the net realisable value by (BGN)')]).toEqual([1, 61.419615]);
        expect(['Rows compared', 'Quantity in those rows', 'Unit cost, when it is one row (BGN)', 'Quantity by unit cost, added up (BGN)', 'Amounts of those rows, added up (BGN)', 'Amount less quantity by unit cost (BGN)'].map((name) => at_(own, name))).toEqual([1, 10, 10, 100, 80, -20]);
        expect(['Code', 'Amount less quantity by unit cost (BGN)', 'Differences of the single rows, added up (BGN)', 'Notes'].map((name) => at_(marked, name))).toEqual(['КОД-2', 0, 20, 'Differences in its rows cancel each other out']);
    });

    it('says the same on every sheet, also when somebody decides while it is made', async () => {
        const { run } = await example();
        const asItIs = AuditInventoryRunRepository.results.bind(AuditInventoryRunRepository);
        jest.spyOn(AuditInventoryRunRepository, 'results').mockImplementationOnce(async (...args) => {
            await decide(run);
            return asItIs(...args);
        });
        const during = await sheetsIn((await exportInventoryRun(ann(), run.id, 'en')).bytes);
        expect(during.Decisions!.slice(1).flat().filter((cell) => cell !== null)).toEqual(['No decision was made about an item.']);
        expect((await sheetsIn((await exportInventoryRun(ann(), run.id, 'en')).bytes)).Decisions).toHaveLength(2);
    });

    it('in either language has a word for everything', async () => {
        const list = await stockList([{ itemCode: 'КОД-1', quantity: '10', unitCost: '10', amount: '80', unit: 'бр' }, { itemCode: 'КОД-2', quantity: '5000', unitCost: '1', amount: '5000' }], { currency: 'BGN' });
        const sales = await dataset('SALES_LINES', [{ itemCode: 'КОД-1', onDate: '2026-01-05', quantity: '9', amount: '9' }, { itemCode: 'КОД-1', onDate: '2026-01-06', quantity: '-1', amount: '-1' }, { itemCode: 'КОД-2', onDate: '2026-01-06', quantity: '1', amount: '9' }], { from: '2026-01-01', day: '2026-01-31', vatIncluded: false });
        const costs = await dataset('PURCHASE_COSTS', [{ itemCode: 'КОД-1', onDate: '2025-12-10', unitCost: '1' }, { itemCode: 'КОД-2', onDate: '2025-12-10', unitCost: '0' }], { from: '2025-01-01', headers: { unitCost: 'с ДДС' } });
        const run = await make(list, { groups: [null], selling: { from: 'SALES', datasetId: sales, sellingCost: '0', completionCost: '0', vatRate: null, firstDay: '2026-01-01', lastDay: '2026-01-31', smallestShare: '1' }, purchases: { datasetId: costs, includesVat: false, vatRate: null } });
        expect(run.warnings).toEqual(['LEV_AND_EURO_COMPARED', 'COST_HEADER_SAYS_VAT']);
        await conclude(run, (await decide(run, { outcome: 'DOES_NOT_MULTIPLY' })).run);
        await setAside(run);
        for (const locale of ['en', 'bg'] as const) {
            const text = JSON.stringify(await sheetsIn((await exportInventoryRun(ann(), run.id, locale)).bytes));
            // A key without a text is shown as its own path.
            expect(text.match(/valuationWorkbook|auditInventoryValuation|MISSING/g)).toBeNull();
        }
    });
});

it('the audit says how many of its valuations have no conclusion, an old one or no review, those set aside left out', async () => {
    const { list, priceList, run } = await example();
    const [second, third] = [await make(list, { selling: fromPrices(priceList) }), await make(list, { selling: fromPrices(priceList) })];
    const seen = async () => (await getInventoryReadiness(ann(), { auditId: at[A]!.audit })).valuations;
    expect(await seen()).toEqual({ all: 3, withoutConclusion: 3, conclusionOutOfDate: 0, notReviewed: 0 });
    await setInventoryRunAside(ann(), third.id, asideFor('WRONG_SETTINGS'));
    await conclude(run, run);
    await conclude(second, second);
    expect(await seen()).toEqual({ all: 2, withoutConclusion: 0, conclusionOutOfDate: 0, notReviewed: 2 });
    await review(run, 1);
    await decide(second);
    expect(await seen()).toEqual({ all: 2, withoutConclusion: 0, conclusionOutOfDate: 1, notReviewed: 0 });
});

it('the register says what the newest valuation of a list found, and the sheet of an item what each one did', async () => {
    const listOf = async (id: string) => (await getInventoryReadiness(ann(), { auditId: at[A]!.audit })).lists.find((one) => one.id === id)!.valuation;
    const itemOf = async (datasetId: string, code: string) => (await getInventoryItem(ann(), { datasetId, code })).valuations;
    const other = await stockList([{ itemCode: 'КОД-1', quantity: '1', amount: '2' }]);
    expect([await listOf(other), await itemOf(other, 'КОД-1')]).toEqual([null, []]);
    const { list, priceList, run } = await example();
    await decide(run, { code: 'OTHER', explained: '54.5' });
    const second = await make(list, { selling: fromPrices(priceList), groups: ['Съдове'] });
    expect(await listOf(other)).toBeNull();
    expect(await listOf(list)).toEqual({
        id: second.id, number: 2, someGroups: true, notTested: { items: 0, value: '0', unknown: 0 }, conclusion: 'none',
        tested: { all: { items: 2, value: '1600' }, selling: { items: 2, value: '1600' }, purchases: null, ownRows: null },
        found: { ABOVE_SELLING_PRICE: { items: 1, amount: '155' }, ABOVE_LAST_PURCHASE: { items: 0, amount: '0' }, DOES_NOT_MULTIPLY: { items: 0, amount: '0' } },
    });
    const row = { outcome: 'ABOVE_SELLING_PRICE', rank: 1, about: '155', left: '155', whyNot: null, signs: [], decision: null };
    expect(await itemOf(list, 'КОД-1')).toEqual([
        { id: second.id, number: 2, setAside: false, currency: 'EUR', otherList: false, rows: [row] },
        { id: run.id, number: 1, setAside: false, currency: 'EUR', otherList: false, rows: [{ ...row, left: '100.5', decision: 'OTHER' }] },
    ]);
    // Of another list of this audit, and with a reason where nothing was compared.
    expect((await itemOf(other, 'КОД-1')).map(({ number, otherList }) => [number, otherList])).toEqual([[2, true], [1, true]]);
    expect(await itemOf(list, 'КОД-3')).toMatchObject([{ number: 1, rows: [{ outcome: 'NOT_TESTED', about: null, left: null, whyNot: 'NOT_IN_PRICES' }] }]);
    expect(await itemOf(list, 'КОД-2')).toEqual([]);
    await setAside(second);
    expect(await listOf(list)).toMatchObject({ number: 1, someGroups: false, notTested: { items: 1, value: '900' } });
    expect((await itemOf(list, 'КОД-1')).map(({ number, setAside: aside }) => [number, aside])).toEqual([[2, true], [1, false]]);
});

it('the audit trail names no item, amount, person or word', async () => {
    const since = new Date();
    const { run } = await example();
    const { run: decided } = await decide(run, { code: 'OTHER', explained: '54.5', note: 'Дума на решение' });
    await conclude(run, decided, 'Дума на заключение');
    await review(run, 1);
    await exportInventoryRun(ann(), run.id, 'en');
    await setInventoryRunAside(ann(), run.id, asideFor('OTHER_REASON', 'Дума за настрана'));
    const rows = await prisma.auditLog.findMany({ where: { tenantId: A, createdAt: { gte: since }, entity: { startsWith: 'AuditInventory' } }, orderBy: { createdAt: 'asc' } });
    expect(rows.map(({ action }) => action)).toEqual(['INVENTORY_RUN_MADE', 'INVENTORY_DIFFERENCE_DECIDED', 'INVENTORY_CONCLUDED', 'INVENTORY_REVIEWED', 'INVENTORY_EXPORTED', 'INVENTORY_RUN_SET_ASIDE']);
    const said = JSON.stringify(rows.map(({ details, detailsJson, diffJson }) => ({ details, detailsJson, diffJson })));
    // The numbers each on their own: an id, a hash or a time may hold one by chance.
    const holds = (text: string, secret: string) => new RegExp(`(?<!\\w)${secret.replace('.', '\\.')}(?!\\w)`).test(text);
    expect(['{"excess":"155"}', '{"excess":-155.5}', '{"standsOn":"9f155c"}', '{"at":"10:00:00.155Z"}'].map((text) => holds(text, '155'))).toEqual([true, true, false, false]);
    for (const secret of ['155', '54.5', '1200']) expect([secret, holds(said, secret)]).toEqual([secret, false]);
    for (const secret of ['КОД', 'Дума', 'чайник', 'Съдове', 'Цени', 'Ann Auditor', 'Борис', 'sellingCost']) expect([secret, said.includes(secret)]).toEqual([secret, false]);
    const [raw] = await prisma.$queryRaw<Array<{ text: string }>>`SELECT "setAsideNote" AS "text" FROM "AuditInventoryRun" WHERE "id" = ${run.id}`;
    expect(raw!.text).toMatch(/^v[12]:/);
});

it('nothing is added to a finished run, for every role: no row, no file', async () => {
    const { run } = await example();
    const { periods: _periods, ...row } = await prisma.auditInventoryResult.findFirstOrThrow({ where: { runId: run.id, outcome: 'ABOVE_SELLING_PRICE' } });
    const source = await prisma.auditInventoryRunSource.findFirstOrThrow({ where: { runId: run.id } });
    await expect(prisma.auditInventoryResult.create({ data: { ...row, rank: 2 } })).rejects.toThrow(/INVENTORY_RUN_IS_WHOLE/);
    await expect(prisma.auditInventoryRunSource.create({ data: { ...source, role: 'PURCHASES' } })).rejects.toThrow(/INVENTORY_RUN_IS_WHOLE/);
    await expect(runInTenantContext(ann(), (db) => db.auditInventoryResult.create({ data: { ...row, rank: 2 } }))).rejects.toThrow(/INVENTORY_RUN_IS_WHOLE|permission denied/);
    expect(await rowsOf(run)).toHaveLength(1);
});

it('no run, source or row is changed, for every role; the app’s own only sets a run aside', async () => {
    const { run } = await example();
    const where = { id: run.id };
    for (const data of [{ figures: {} }, { number: 9 }, { stockDatasetHash: 'x' }, { warnings: ['x'] }]) await expect(prisma.auditInventoryRun.updateMany({ where, data })).rejects.toThrow(/AUDIT_INVENTORY/);
    await expect(prisma.auditInventoryResult.updateMany({ where: { runId: run.id }, data: { excess: '1' } })).rejects.toThrow('AUDIT_INVENTORY_ADDED_ONLY');
    await expect(prisma.auditInventoryRunSource.updateMany({ where: { runId: run.id }, data: { contentHash: 'x' } })).rejects.toThrow('AUDIT_INVENTORY_ADDED_ONLY');
    for (const verb of ['DELETE FROM "AuditInventoryRun"', 'DELETE FROM "AuditInventoryResult"', 'DELETE FROM "AuditInventoryRunSource"', 'UPDATE "AuditInventoryRun" SET "figures" = \'{}\'', 'UPDATE "AuditInventoryResult" SET "excess" = 1', 'UPDATE "AuditInventoryRunSource" SET "contentHash" = \'x\'']) {
        await expect(runInTenantContext(ann(), (db) => db.$executeRawUnsafe(verb))).rejects.toThrow(/permission denied/);
    }
    await setInventoryRunAside(ann(), run.id, asideFor('OTHER_REASON', 'Стар'));
    for (const data of [{ setAsideAt: null, setAsideByUserId: null, setAsideCode: null, setAsideNote: null }, { setAsideCode: 'WRONG_DATA' }]) await expect(prisma.auditInventoryRun.updateMany({ where, data })).rejects.toThrow(/AUDIT_INVENTORY/);
    // A key rotation wraps the text again, under the workspace's key or the deployment's.
    for (const version of ['v2:', 'v1:']) await prisma.$executeRaw`UPDATE "AuditInventoryRun" SET "setAsideNote" = ${version} || substr("setAsideNote", 4) WHERE "id" = ${run.id}`;

    // The last line behind the usecases.
    const stored = await prisma.auditInventoryRun.findUniqueOrThrow({ where });
    const { id: _r, number: _n, commandKey: _c, setAsideAt: _1, setAsideByUserId: _2, setAsideCode: _3, setAsideNote: _4, ...same } = stored;
    const again = (wrong: object) => prisma.auditInventoryRun.create({ data: { ...same, parameters: {}, figures: {}, number: 9, commandKey: randomUUID(), ...wrong } });
    for (const wrong of [{ procedure: 'ELSE' }, { currency: null }, { number: 0 }, { formulaVersion: 0 }, { setAsideAt: new Date() }]) await expect(again(wrong)).rejects.toThrow(/AuditInventoryRun_/);
    const { periods: _periods, ...row } = await prisma.auditInventoryResult.findFirstOrThrow({ where: { runId: run.id, outcome: 'ABOVE_SELLING_PRICE' } });
    for (const wrong of [{ outcome: 'NOT_MOVED' }, { rank: 0 }, { rank: 10_001 }, { excess: null }, { excess: '-1' }]) await expect(prisma.auditInventoryResult.create({ data: { ...row, rank: 2, ...wrong } })).rejects.toThrow(/AuditInventoryResult_/);
    const live = await make(run.list.datasetId, { selling: run.parameters.selling });
    await decide(live);
    const { id: _d, ordinal: _o, commandKey: _k, ...decided } = await prisma.auditInventoryDecision.findFirstOrThrow({ where: { runId: live.id } });
    for (const wrong of [{ explained: '-1' }, { explained: '156', decisionCode: 'OTHER' }, { decisionCode: 'ELSE', explained: '1' }, { runId: null }, { resultRank: null }, { source: 'COUNT' }]) {
        await expect(prisma.auditInventoryDecision.create({ data: { ...decided, ordinal: 9, commandKey: randomUUID(), ...wrong } })).rejects.toThrow(/AuditInventoryDecision_/);
    }
    // Of a row that is not listed there is no decision.
    await expect(prisma.auditInventoryDecision.create({ data: { ...decided, ordinal: 1, resultRank: 2, commandKey: randomUUID() } })).rejects.toThrow(/Foreign key/i);
});

describe('who may', () => {
    const acts = (ctx: RequestContext, run: RunView, tenantId = A) => ({
        list: () => listInventoryRuns(ctx, { auditId: at[tenantId]!.audit, procedure: 'VALUATION' }),
        read: () => getInventoryRun(ctx, run.id),
        rows: () => rowsOf(run, 'ABOVE_SELLING_PRICE', ctx),
        make: () => makeInventoryRun(ctx, making(run.list.datasetId, { selling: run.parameters.selling, smallest: { amount: '5', percent: '0' } })),
        decide: () => decide(run, { after: 5 }, ctx),
        conclude: () => conclude(run, { standsOn: 'a'.repeat(64), lastSignOff: 0 }, 'x', ctx),
        review: () => review(run, 1, ctx),
        export: () => exportInventoryRun(ctx, run.id, 'en'),
        aside: () => setInventoryRunAside(ctx, run.id, asideFor('OTHER_REASON')),
    });
    const asked = async (ctx: RequestContext, run: RunView) => {
        const answers: Record<string, unknown> = {};
        for (const [act, go] of Object.entries(acts(ctx, run))) answers[act] = (await refusal(go()))?.[0] ?? null;
        return answers;
    };

    it('a Client, an External auditor, a key, an agent and a job do nothing; a reader reads; a manager alone reviews', async () => {
        const { run } = await example();
        const nothing = Object.fromEntries(Object.keys(acts(ann(), run)).map((act) => [act, 403]));
        for (const role of [Role.CLIENT, Role.EXTERNAL_AUDITOR]) expect([role, await asked(ctxOf(A, role), run)]).toEqual([role, nothing]);
        for (const as of [{ apiKeyId: 'key' }, { agentId: 'agent' }, { actorType: 'JOB' } as Partial<RequestContext>]) expect([as, await asked(ctxOf(A, Role.OWNER, as), run)]).toEqual([as, nothing]);
        for (const role of [Role.READER, Role.AI_ADMIN]) expect([role, await asked(ctxOf(A, role), run)]).toEqual([role, { ...nothing, list: null, read: null, rows: null }]);
        expect((await getInventoryRun(ctxOf(A, Role.READER), run.id)).can).toEqual({ record: false, review: false, export: false });
        expect((await rowsOf(run, 'ABOVE_SELLING_PRICE', ctxOf(A, Role.READER)))[0]!.canDecide).toBe(false);
        // Staff do the work: what stops them here is the run, not who they are.
        const staff = { list: null, read: null, rows: null, make: null, decide: 409, conclude: 409, review: 403, export: null, aside: 400 };
        for (const role of [Role.EDITOR, Role.AUDITOR]) expect([role, await asked(ctxOf(A, role, { userId: world.people.boris }), run)]).toEqual([role, staff]);
        expect(await asked(manager(), run)).toEqual({ ...staff, review: 409 });
    });

    it('another workspace of the same firm finds nothing, and one outside the edition is refused before anything is read', async () => {
        const { run } = await example();
        for (const [act, go] of Object.entries(acts(ctxOf(B), run))) expect([act, (await refusal(go()))?.[0]]).toEqual([act, act === 'aside' ? 400 : 404]);
        for (const [act, go] of Object.entries(acts(ctxOf(COMPLIANCE), run))) expect([act, await refusal(go())]).toEqual([act, [403, 'NOT_IN_EDITION']]);
        // Its own audit with the data of another workspace.
        const [mine, theirs] = [await stockList(LIST, { tenantId: B }), run.parameters.selling];
        expect(await refusal(makeInventoryRun(ctxOf(B), making(mine, { selling: theirs }, B)))).toEqual([404, null]);
        expect((await listInventoryRuns(ctxOf(B), { auditId: at[B]!.audit, procedure: 'VALUATION' })).runs).toEqual([]);
        // The database keeps the workspaces apart too.
        const seen = await runInTenantContext(ctxOf(B), async (db) => [await db.$queryRaw`SELECT 1 FROM "AuditInventoryRun"`, await db.$queryRaw`SELECT 1 FROM "AuditInventoryRunSource"`, await db.$queryRaw`SELECT 1 FROM "AuditInventoryResult"`]);
        expect(seen).toEqual([[], [], []]);
        const { id: _i, number: _n, commandKey: _c, parameters: _p, figures: _f, ...same } = await prisma.auditInventoryRun.findUniqueOrThrow({ where: { id: run.id } });
        const copy = (tenantId: string, auditId: string) => ({ ...same, tenantId, auditId, parameters: {}, figures: {}, number: 7, commandKey: randomUUID() });
        await expect(runInTenantContext(ctxOf(B), (db) => db.auditInventoryRun.create({ data: copy(A, same.auditId) }))).rejects.toThrow(/row-level security/);
        await expect(prisma.auditInventoryRun.create({ data: copy(B, at[B]!.audit) })).rejects.toThrow(/Foreign key/i);
    });
});

it('a run goes with its audit and with its workspace, with everything said about it', async () => {
    const TABLES = ['AuditInventoryRun', 'AuditInventoryRunSource', 'AuditInventoryResult', 'AuditInventoryDecision', 'AuditInventorySignOff'];
    const kept = (db: Pick<PrismaClient, '$queryRawUnsafe'> = prisma) => Promise.all(TABLES.map(async (table) => (await db.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS "n" FROM "${table}" WHERE "tenantId" = '${B}'`))[0]!.n));
    const ctx = ctxOf(B);
    const run = await makeInventoryRun(ctx, making(await stockList(LIST, { tenantId: B }), { selling: fromPrices(await prices(B)) }, B));
    await conclude(run, (await decide(run, {}, ctx)).run, 'Вярно', ctx);
    const all = [1, 1, 2, 1, 1];
    expect(await kept()).toEqual(all);
    const none = TABLES.map(() => 0);
    let without: number[] = [];
    await expect(
        prisma.$transaction(async (db) => {
            await db.audit.delete({ where: { id: at[B]!.audit } });
            without = await kept(db);
            throw new Error('put back');
        }),
    ).rejects.toThrow('put back');
    expect([without, await kept()]).toEqual([none, all]);
    await purgeSoftDeletedTenants({ tenantId: B });
    expect(await kept()).toEqual(none);
});
