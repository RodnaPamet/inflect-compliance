/**
 * A draw repeated from the client's own file (Infleqt Audit 7b): the file goes in
 * through the real importer, a sample is drawn, and then the same lines are found
 * from the raw text of the file and nothing but what the count's page is told. By value
 * with a start in each step, at random from the seed, and (7H) a count of version 1 drawn
 * from one start, as the build before each step had its own start wrote it.
 */
import { createHash, randomUUID } from 'crypto';
import { Readable } from 'stream';
import type { PrismaClient } from '@prisma/client';

jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: jest.fn(async () => ({ id: 'j' })) }));
jest.mock('@/lib/audit-datasets/quiet-hours', () => jest.requireActual('../helpers/dataset-work').hours);
jest.mock('@/app-layer/services/upload-disk-room', () => jest.requireActual('../helpers/dataset-work').disk);

import { prismaTestClient } from '../helpers/db';
import { inventoryWorld } from '../helpers/inventory-world';
import { getProviderByName } from '@/lib/storage';
import { AuditDatasetStartSchema } from '@/app-layer/schemas/audit-dataset.schemas';
import { StartInventoryCountSchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { runDatasetImport } from '@/app-layer/services/audit-dataset-run';
import { summariseDataset } from '@/app-layer/services/audit-dataset-summary';
import { startImport } from '@/app-layer/usecases/audit-dataset-import';
import { deleteAuditDataset } from '@/app-layer/usecases/audit-datasets';
import { getInventoryCount, setInventoryCountAside, startInventoryCount, type CountView } from '@/app-layer/usecases/audit-inventory-counts';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { AuditInventoryCountRepository } from '@/app-layer/repositories/AuditInventoryCountRepository';
import { AuditInventoryReadRepository } from '@/app-layer/repositories/AuditInventoryReadRepository';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);
const world = inventoryWorld(prisma);
const { A, at, ctxOf } = world;

beforeAll(async () => {
    await world.make();
    // The job asks again whether whoever started the import may.
    await prisma.tenantMembership.create({ data: { tenantId: A, userId: world.people.ann, role: 'ADMIN', status: 'ACTIVE' } });
});
afterEach(async () => {
    jest.restoreAllMocks();
    await world.clearWork();
});
afterAll(async () => {
    await world.clear();
    await prisma.$disconnect();
});

/**
 * Two titles above the headers, one item written three ways, an amount that is not
 * quantity by price, two without one, units written in two ways, and the total below.
 * The units that are not taken for certain are worth 251.14 together, more than the
 * draw's step of 200.00, so at least one is drawn wherever the draw starts.
 */
const FILE = [
    'Складова справка;;;;;',
    'към 31.12.2025;;;;;',
    'Код;Склад;Мярка;Количество;Ед. цена;Стойност',
    'К  1;Север;Бр.;10;5,00;50,00',
    'К\u00a01;Север;бр;4;5,00;999,99',
    ' К 1 ;Юг;бр.;2;5,00;',
    'К 2;Север;бр;3;0,33;',
    'К 3;Север;бр;7;100,00;650,00',
    'К 4;Юг;кг;1,5;80,10;',
    'К 5;Юг;бр;8;25,00;200,00',
    'К 5;Юг;кашон;1;25,00;25,00',
    'К 6;Север;бр;-1;40,00;-40,00',
    'К 7;Юг;бр;6;20,00;120,00',
    'Общо;;;;;3000,00',
].join('\r\n');

async function sent(): Promise<string> {
    const body = Buffer.from(FILE);
    jest.spyOn(getProviderByName('local'), 'readStream').mockImplementation((_key, range) => Readable.from([body.subarray(range?.start ?? 0, range?.end === undefined ? undefined : range.end + 1)]));
    const of = { tenantId: A };
    const file = await prisma.fileRecord.create({
        data: { ...of, pathKey: `tenants/${A}/${randomUUID()}`, storageProvider: 'local', originalName: 'stock.csv', mimeType: 'text/csv', sizeBytes: body.length, sha256: createHash('sha256').update(body).digest('hex'), status: 'STORED', uploadedByUserId: world.people.ann },
    });
    const { ann: by, boris } = world.people;
    const request = await prisma.auditEvidenceRequest.create({ data: { ...of, auditId: at[A]!.audit, number: 2, title: 'Stock', status: 'OPEN', openedAt: new Date(), openedByUserId: by, createdByUserId: by } });
    const item = await prisma.auditEvidenceRequestClientItem.create({ data: { ...of, requestId: request.id, kind: 'FILE', fileRecordId: file.id, title: 'stock.csv', addedByUserId: by } });
    const evidence = await prisma.evidence.create({ data: { ...of, title: 'stock.csv', type: 'FILE', fileRecordId: file.id } });
    await prisma.auditEvidenceRequestClientItem.update({ where: { id: item.id }, data: { promotedAt: new Date(), promotedEvidenceId: evidence.id } });
    await prisma.auditEvidenceRequest.update({ where: { id: request.id }, data: { status: 'SUBMITTED', submittedAt: new Date(), submittedByUserId: boris } });
    await prisma.auditEvidenceRequest.update({ where: { id: request.id }, data: { status: 'ACCEPTED', decidedAt: new Date(), decidedByUserId: by } });
    return item.id;
}

/** Whole millionths, half away from zero: what the page says of quantity by price. */
const millionths = (text: string) => BigInt(Math.round(Number(text.replace(',', '.')) * 1e6));
const times = (a: string, b: string) => (millionths(a) * millionths(b) + BigInt(500_000)) / BigInt(1_000_000);

interface Unit { code: string; place: string; line: number; quantity: bigint; value: bigint; units: Set<string>; whole: boolean }

/** The file's lines read as the page says, and added up by item and place: what any draw is made from. */
function unitsOfFile(count: CountView): Unit[] {
    const { reading, byPlace } = count.draw!;
    const columnOf = (field: string) => reading!.columns.find((one) => one.field === field)!;
    const rows = FILE.split('\r\n').map((line) => line.split(';'));
    for (const { column, header } of reading!.columns) expect(rows[reading!.headerLine - 1]![column - 1]).toBe(header);
    const tidy = (text: string) => text.replace(/[\s\u00a0]+/g, ' ').trim();
    const units = new Map<string, Unit>();
    rows.forEach((cells, i) => {
        const line = i + 1;
        if (line < (reading!.firstLine ?? reading!.headerLine + 1) || line > (reading!.lastLine ?? rows.length)) return;
        const cell = (field: string) => tidy(cells[columnOf(field).column - 1]!);
        const [code, place] = [cell('itemCode'), byPlace ? cell('warehouse') : ''];
        const unit = units.get(`${code}\n${place}`) ?? { code, place, line, quantity: BigInt(0), value: BigInt(0), units: new Set<string>(), whole: true };
        unit.quantity += millionths(cell('quantity'));
        unit.value += cell('amount') !== '' ? millionths(cell('amount')) : times(cell('quantity'), cell('unitCost'));
        unit.units.add(cell('unit').toLowerCase().replace(/[. ]/g, ''));
        units.set(`${code}\n${place}`, unit);
    });
    return [...units.values()];
}

/** The page's steps, done by hand on the raw file. */
function repeated(count: CountView): { units: Unit[]; certain: string[]; drawn: Array<[name: string, hits: number]>; first: string } {
    const { interval, seed } = count.draw!;
    const kept = unitsOfFile(count).filter(({ units: said, quantity, value }) => said.size === 1 && quantity > BigInt(0) && value > BigInt(0));
    const J = millionths(interval!);
    const rest = kept.filter(({ value }) => value < J);
    const end = rest.reduce((sum, { value }) => sum + value, BigInt(0));
    const inCents = J / BigInt(10_000);
    const hits: bigint[] = [];
    for (let step = 0; BigInt(step) * J < end; step++) {
        const hash = createHash('sha256').update(Buffer.concat([Buffer.from(seed!), Buffer.from([10]), Buffer.from(String(step))])).digest('hex');
        hits.push(BigInt(step) * J + ((BigInt(`0x${hash}`) % inCents) + BigInt(1)) * BigInt(10_000));
    }
    let R = BigInt(0);
    const drawn = rest.flatMap(({ code, place, value }): Array<[string, number]> => {
        const P = R;
        R += value;
        const on = hits.filter((hit) => hit > P && hit <= R).length;
        return on > 0 ? [[`${code}@${place}`, on]] : [];
    });
    return { units: kept, certain: kept.filter(({ value }) => value >= J).map(({ code, place }) => `${code}@${place}`), drawn, first: (Number(hits[0]!) / 1e6).toFixed(2) };
}

/** The client's file through the real importer, as a complete and summarised stock list. */
async function imported(): Promise<string> {
    const column = (n: number, header: string) => ({ column: n, header });
    const { id } = await startImport(
        ctxOf(A),
        AuditDatasetStartSchema.parse({
            itemId: await sent(), datasetKind: 'STOCK_LIST', label: 'Stock', periodStart: null, periodEnd: '2025-12-31', currency: 'EUR', vatBasis: null,
            mapping: { itemCode: column(1, 'Код'), warehouse: column(2, 'Склад'), unit: column(3, 'Мярка'), quantity: column(4, 'Количество'), unitCost: column(5, 'Ед. цена'), amount: column(6, 'Стойност') },
            reading: { headerLine: 3, lastDataLine: 13 },
        }),
    );
    expect(await runDatasetImport({ tenantId: A, datasetId: id })).toMatchObject({ status: 'COMPLETE' });
    expect(await summariseDataset({ tenantId: A, datasetId: id })).toEqual({ status: 'READY' });
    return id;
}

const started = (draw: object, label = 'Year end') =>
    startInventoryCount(ctxOf(A), StartInventoryCountSchema.parse({ auditId: at[A]!.audit, label, countedOn: '2025-12-31', countMoment: 'END_OF_DAY', commandKey: randomUUID(), draw }));
const nameOf = ({ code, place }: { code: string | null; place: string }) => `${code}@${place}`;

it('the raw file and what the page says of the draw are enough to draw the same lines, also after the list was deleted', async () => {
    const id = await imported();
    // Steps of 150, and 251.14 is left to them: the first is whole, so its hit always draws a line.
    const draw = { method: 'VALUE', datasetId: id, tolerable: '450', certainty: 95 };
    const count = await started(draw);

    expect(count.draw!.reading).toEqual({
        sheet: null, headerLine: 3, firstLine: null, lastLine: 13, leftOutAbove: 0, leftOutBelow: 1,
        columns: [
            { field: 'itemCode', column: 1, header: 'Код' },
            { field: 'quantity', column: 4, header: 'Количество' },
            { field: 'amount', column: 6, header: 'Стойност' },
            { field: 'unitCost', column: 5, header: 'Ед. цена' },
            { field: 'unit', column: 3, header: 'Мярка' },
            { field: 'warehouse', column: 2, header: 'Склад' },
        ],
    });
    const same = repeated(count);
    expect(same.units.length).toBe(count.draw!.populationUnits);
    expect(same.units.reduce((sum, { value }) => sum + value, BigInt(0))).toBe(millionths(count.draw!.populationValue!));
    const drawn = (basis: string) => count.lines.filter((line) => line.basis === basis);
    const name = nameOf;
    expect(same.certain).toEqual(['К 1@Север', 'К 3@Север']);
    expect(same.certain).toEqual(drawn('CERTAIN').map(name));
    expect(same.drawn).toEqual(drawn('DRAWN').map((line) => [name(line), line.secondHitAt === null ? 1 : 2]));
    expect(Number(count.draw!.startAt).toFixed(2)).toBe(same.first);
    expect(same.drawn.length).toBeGreaterThan(0);

    await setInventoryCountAside(ctxOf(A), count.id, { setAside: { code: 'WRONG_LIST', note: null }, expectedVersion: 1 });
    await deleteAuditDataset(ctxOf(A), id);
    expect((await getInventoryCount(ctxOf(A), count.id)).draw).toEqual(count.draw);
});

it('a draw at random: the seed the page shows and the raw file give the same lines (7H)', async () => {
    const id = await imported();
    const count = await started({ method: 'RANDOM', datasetId: id, asked: 3, sizeReason: 'Three of the list' });
    const { seed } = count.draw!;
    expect(seed).toMatch(/^[0-9a-f]{32}$/);
    // By hand: every item in one unit and more than nothing of it, ordered by SHA-256 of the seed, its code and its
    // place, one to a line; the first three. К 1 lies in two places, so it is two items; К 5 is in two units and
    // К 6 below zero, so neither can be drawn.
    const hash = ({ code, place }: Unit) => createHash('sha256').update(`${seed}\n${code}\n${place}`, 'utf8').digest('hex');
    const drawable = unitsOfFile(count).filter(({ units, quantity }) => units.size === 1 && quantity > BigInt(0));
    expect(drawable.map(nameOf).sort()).toEqual(['К 1@Север', 'К 1@Юг', 'К 2@Север', 'К 3@Север', 'К 4@Юг', 'К 7@Юг']);
    const byHand = [...drawable].sort((a, b) => (hash(a) < hash(b) ? -1 : 1)).slice(0, 3).map(nameOf);
    expect(count.lines.map(nameOf).sort()).toEqual([...byHand].sort());
});

it('a count of version 1, drawn from one start, is drawn again from the raw file and what its page says (7H)', async () => {
    const id = await imported();
    const now = await started({ method: 'VALUE', datasetId: id, tolerable: '450', certainty: 95 });
    const inTenant = <T>(work: (db: PrismaTx) => Promise<T>) => runInTenantContext(ctxOf(A), work);
    // As the build before each step had a start of its own wrote it: one start, 37.00, and every step after it.
    const old = await inTenant((db) => AuditInventoryReadRepository.drawByValue(db, { tenantId: A }, { datasetId: id, byPlace: true, places: [] }, { interval: now.draw!.interval! }, { start: '37.00' }));
    const { id: oldId } = await inTenant((db) =>
        AuditInventoryCountRepository.add(
            db,
            ctxOf(A),
            {
                auditId: at[A]!.audit, number: 2, label: 'Before', places: [], byPlace: true, method: 'VALUE', methodVersion: 1, countedOn: new Date('2025-12-31'), countMoment: 'END_OF_DAY', commandKey: randomUUID(),
                datasetId: id, datasetHash: now.list!.contentHash, listDay: new Date('2025-12-31'), currency: 'EUR', sizeBasis: 'FROM_MISSTATEMENT', tolerable: '450', certainty: 95, factor: '3.00',
                populationUnits: old.units, populationValue: old.value, leftOut: old.leftOut as unknown as object[], steps: old.rounds as unknown as object[], interval: old.interval, startAt: old.startAt,
            },
            old.lines.map((line) => ({ basis: line.basis, itemCode: line.code, place: line.place, unit: line.unit, bookQuantity: line.quantity, bookValue: line.value, inList: 'YES', listLineNo: line.line, hitAt: line.hitAt, runningTo: line.runningTo })),
        ),
    );
    const count = await getInventoryCount(ctxOf(A), oldId);
    expect(count.draw).toMatchObject({ methodVersion: 1, seed: null, startAt: '37.00' });

    // By hand, from the raw file: the items worth less than a step, in the order of the file, their values added up
    // as they come; the start and each step after it draws the item whose running total first reaches it.
    const J = millionths(count.draw!.interval!);
    const rest = unitsOfFile(count).filter(({ units, quantity, value }) => units.size === 1 && quantity > BigInt(0) && value > BigInt(0) && value < J);
    let [hit, running] = [millionths(count.draw!.startAt!), BigInt(0)];
    const byHand: string[] = [];
    for (const unit of rest) {
        running += unit.value;
        if (hit > running) continue;
        byHand.push(nameOf(unit));
        hit += J;
    }
    expect(byHand.length).toBeGreaterThan(0);
    expect(count.lines.filter(({ basis }) => basis === 'DRAWN').map(nameOf)).toEqual(byHand);
});
