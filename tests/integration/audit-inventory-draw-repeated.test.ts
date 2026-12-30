/**
 * A draw repeated from the client's own file (Infleqt Audit 7b): the file goes in
 * through the real importer, a sample is drawn, and then the same lines are found
 * from the raw text of the file and nothing but what the count's page is told.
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

/** The page's steps, done by hand on the raw file. */
function repeated(count: CountView): { units: Unit[]; certain: string[]; drawn: Array<[name: string, hits: number]>; first: string } {
    const { reading, byPlace, interval, seed } = count.draw!;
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
    const kept = [...units.values()].filter(({ units: said, quantity, value }) => said.size === 1 && quantity > BigInt(0) && value > BigInt(0));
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

it('the raw file and what the page says of the draw are enough to draw the same lines, also after the list was deleted', async () => {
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
    // Steps of 150, and 251.14 is left to them: the first is whole, so its hit always draws a line.
    const draw = { method: 'VALUE', datasetId: id, tolerable: '450', certainty: 95 };
    const count = await startInventoryCount(ctxOf(A), StartInventoryCountSchema.parse({ auditId: at[A]!.audit, label: 'Year end', countedOn: '2025-12-31', countMoment: 'END_OF_DAY', commandKey: randomUUID(), draw }));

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
    const name = ({ code, place }: { code: string | null; place: string }) => `${code}@${place}`;
    expect(same.certain).toEqual(['К 1@Север', 'К 3@Север']);
    expect(same.certain).toEqual(drawn('CERTAIN').map(name));
    expect(same.drawn).toEqual(drawn('DRAWN').map((line) => [name(line), line.secondHitAt === null ? 1 : 2]));
    expect(Number(count.draw!.startAt).toFixed(2)).toBe(same.first);
    expect(same.drawn.length).toBeGreaterThan(0);

    await setInventoryCountAside(ctxOf(A), count.id, { setAside: { code: 'WRONG_LIST', note: null }, expectedVersion: 1 });
    await deleteAuditDataset(ctxOf(A), id);
    expect((await getInventoryCount(ctxOf(A), count.id)).draw).toEqual(count.draw);
});
