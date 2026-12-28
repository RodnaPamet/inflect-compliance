/**
 * The inventory register (Infleqt Audit 7a), against a real database.
 *
 *   - search, filters and order answer as a reference worked out in memory does,
 *     over a list with everything a client's file can hold;
 *   - a page is followed by the next without losing or repeating an item;
 *   - what is missing is said by its name, and never as a zero;
 *   - the balance in the accounts is added and never changed, and its difference
 *     is the lists less the accounts;
 *   - nobody outside the workspace, and no workspace outside the edition, reads any
 *     of it.
 */
import { randomUUID } from 'crypto';
import { Role, type Prisma, type PrismaClient } from '@prisma/client';

const enqueue = jest.fn(async (..._args: unknown[]) => ({ id: 'j' }));
jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: (...args: unknown[]) => enqueue(...args) }));
jest.mock('@/lib/audit-datasets/quiet-hours', () => jest.requireActual('../helpers/dataset-work').hours);
jest.mock('@/app-layer/services/upload-disk-room', () => jest.requireActual('../helpers/dataset-work').disk);
// A list of ten lines is long here, so that a long one need not be made.
const USUAL = { names: 200_000, byValue: 10_000, readMs: 15_000, balances: 200 };
const limits = { ...USUAL };
jest.mock('@/lib/audit-inventory/register', () =>
    Object.defineProperties(
        { ...jest.requireActual('@/lib/audit-inventory/register') },
        { REGISTER_NAMES_WHILE_TYPING_MAX: { get: () => limits.names }, REGISTER_BY_VALUE_MAX: { get: () => limits.byValue }, REGISTER_READ_TIMEOUT_MS: { get: () => limits.readMs } },
    ),
);
jest.mock('@/lib/audit-inventory/ledger', () => Object.defineProperties({ ...jest.requireActual('@/lib/audit-inventory/ledger') }, { LEDGER_BALANCES_PER_AUDIT: { get: () => limits.balances } }));

import { prismaTestClient } from '../helpers/db';
import { resetMachine } from '../helpers/dataset-work';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { runInTenantContext } from '@/lib/db-context';
import { DATASET_KIND_SPECS, toMillionths, type DatasetKind } from '@/lib/audit-datasets/kinds';
import { REGISTER_PAGE, groupChoice, type RegisterItem } from '@/lib/audit-inventory/register';
import { DATASET_SUMMARY_TRIES } from '@/lib/audit-datasets/limits';
import { AuditDatasetRepository, type CanonicalLine } from '@/app-layer/repositories/AuditDatasetRepository';
import { AuditInventoryReadRepository } from '@/app-layer/repositories/AuditInventoryReadRepository';
import { loadDataset } from '@/app-layer/services/audit-dataset-loader';
import { summariseDataset } from '@/app-layer/services/audit-dataset-summary';
import { deleteAuditDataset, removeAuditDatasetLines } from '@/app-layer/usecases/audit-datasets';
import { assertInventoryAccess, getInventoryFacets, getInventoryItem, getInventoryReadiness, listInventoryItems } from '@/app-layer/usecases/audit-inventory';
import { listLedgerBalances, recordLedgerBalance } from '@/app-layer/usecases/audit-inventory-ledger';
import { InventoryItemsQuerySchema, RecordLedgerBalanceSchema } from '@/app-layer/schemas/audit-inventory.schemas';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const RUN = `inv${randomUUID().slice(0, 8)}`;
/** Two workspaces of one firm, and one outside the audit edition. */
const [A, B, COMPLIANCE] = [`${RUN}-a`, `${RUN}-b`, `${RUN}-c`];
const TENANTS = [A, B, COMPLIANCE];
const [FIRM, COMPANY] = [`${RUN}-firm`, `${RUN}-company`];
const EMAIL = `person@${RUN}.test`;
const DAY = '2025-12-31';
let person = '';
const place: Record<string, { audit: string; request: string; item: string }> = {};

const ctxOf = (tenantId: string, role: Role = Role.ADMIN, overrides: Partial<RequestContext> = {}) => makeRequestContext(role, { tenantId, tenantSlug: tenantId, userId: person, ...overrides });

async function clearWork() {
    await prisma.auditInventoryLedgerBalance.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await prisma.auditDataset.deleteMany({ where: { tenantId: { in: TENANTS } } });
}
async function clear() {
    await clearWork();
    for (const tenantId of TENANTS) {
        await prisma.audit.deleteMany({ where: { tenantId } });
        await prisma.fileRecord.deleteMany({ where: { tenantId } });
    }
    await prisma.notification.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: { in: [FIRM, COMPANY] } } });
    await prisma.user.deleteMany({ where: { emailHash: hashForLookup(EMAIL) } });
}

beforeAll(async () => {
    await clear();
    person = (await prisma.user.create({ data: { email: EMAIL, emailHash: hashForLookup(EMAIL), name: 'The Manager' } })).id;
    await prisma.organization.create({ data: { id: FIRM, name: FIRM, slug: FIRM, productEdition: 'AUDIT' } });
    await prisma.organization.create({ data: { id: COMPANY, name: COMPANY, slug: COMPANY } });
    for (const tenantId of TENANTS) {
        await prisma.tenant.create({ data: { id: tenantId, name: tenantId, slug: tenantId, organizationId: tenantId === COMPLIANCE ? COMPANY : FIRM } });
        const audit = await prisma.audit.create({ data: { tenantId, title: 'FY2025', status: 'IN_PROGRESS' } });
        const request = await prisma.auditEvidenceRequest.create({ data: { tenantId, auditId: audit.id, number: 1, title: 'Stock', status: 'OPEN', openedAt: new Date(), openedByUserId: person, createdByUserId: person } });
        const file = await prisma.fileRecord.create({
            data: { tenantId, pathKey: `tenants/${tenantId}/${randomUUID()}`, originalName: 'x.csv', mimeType: 'text/csv', sizeBytes: 10, sha256: 'a'.repeat(64), status: 'STORED', uploadedByUserId: person },
        });
        const item = await prisma.auditEvidenceRequestClientItem.create({ data: { tenantId, requestId: request.id, kind: 'FILE', fileRecordId: file.id, title: 'x.csv', addedByUserId: person } });
        place[tenantId] = { audit: audit.id, request: request.id, item: item.id };
    }
});
afterEach(async () => {
    Object.assign(limits, USUAL);
    jest.restoreAllMocks();
    resetMachine();
    await clearWork();
    await prisma.audit.updateMany({ where: { tenantId: { in: TENANTS } }, data: { status: 'IN_PROGRESS' } });
});
afterAll(async () => {
    await clear();
    await prisma.$disconnect();
});

type Cells = Record<string, string | null>;
type Of = { tenantId?: string; label?: string; day?: string; from?: string | null; currency?: string | null };

/** Import these lines, all but the reading of a file. Line 1 of the file is its headers. */
async function sealed(kind: DatasetKind, lines: Cells[], { tenantId = A, label = 'Client data', day = DAY, from, currency }: Of = {}): Promise<string> {
    const present = DATASET_KIND_SPECS[kind].columns.filter((column) => lines.some((cells) => cells[column] !== undefined));
    const oneDay = kind === 'STOCK_LIST' || kind === 'PRICE_LIST';
    const money = present.some((column) => ['unitCost', 'unitPrice', 'amount', 'costAmount'].includes(column));
    const data: Prisma.AuditDatasetUncheckedCreateInput = {
        tenantId,
        auditId: place[tenantId]!.audit,
        requestId: place[tenantId]!.request,
        sourceItemId: place[tenantId]!.item,
        datasetKind: kind,
        label,
        sourceFileName: 'x.csv',
        sourceFileBytes: 10,
        sourceFileSha256: randomUUID().replace(/-/g, '').repeat(2),
        sourceFileKind: 'csv',
        readingJson: {},
        mappingJson: {},
        presentColumns: present,
        currency: money ? (currency ?? 'EUR') : null,
        vatBasis: kind === 'SALES_LINES' || kind === 'PRICE_LIST' ? 'EXCLUDED' : null,
        periodStart: oneDay ? null : new Date(from ?? '2025-01-01'),
        periodEnd: new Date(day),
        createdByUserId: person,
    };
    const { id } = await prisma.auditDataset.create({ data });
    const holder = randomUUID();
    await runInTenantContext(ctxOf(tenantId), (db) => AuditDatasetRepository.takeLease(db, { tenantId }, id, holder));
    const canonical: CanonicalLine[] = lines.map((cells, n) => ({ lineNo: n + 2, values: DATASET_KIND_SPECS[kind].columns.map((column) => cells[column] ?? null) }));
    const source = {
        async *lines() {
            yield* canonical;
        },
        seen: () => ({ leftOutAbove: 0, leftOutBelow: 0, leftOutOfPeriod: 0, roundedCells: {} }),
    };
    expect(await loadDataset(ctxOf(tenantId), id, holder, source)).toEqual({ status: 'COMPLETE' });
    await prisma.auditDataset.updateMany({ where: { id, leaseHolder: { not: null } }, data: { leaseHolder: null, leaseExpiresAt: null } });
    return id;
}
async function ready(kind: DatasetKind, lines: Cells[], of: Of = {}): Promise<string> {
    const id = await sealed(kind, lines, of);
    expect(await summariseDataset({ tenantId: of.tenantId ?? A, datasetId: id })).toEqual({ status: 'READY' });
    return id;
}

async function refusal(p: Promise<unknown>): Promise<unknown[] | null> {
    const err = await p.then(
        () => null,
        (e: unknown) => e as { status?: number; details?: { reason?: string } },
    );
    return err && [err.status, err.details?.reason ?? null];
}

const readiness = (tenantId = A, role?: Role) => getInventoryReadiness(ctxOf(tenantId, role), { auditId: place[tenantId]!.audit });
const page = (datasetId: string, query: object = {}, ctx = ctxOf(A)) => listInventoryItems(ctx, InventoryItemsQuerySchema.parse({ datasetId, ...query }));

/** Every page of a query, one after the other. */
async function all(datasetId: string, query: object = {}): Promise<RegisterItem[]> {
    const items: RegisterItem[] = [];
    let after: string | undefined;
    for (let pages = 0; pages < 200; pages++) {
        const read = await page(datasetId, { ...query, ...(after === undefined ? {} : { after }) });
        items.push(...read.items);
        if (read.nextAfter === null) return items;
        expect(read.items).toHaveLength(REGISTER_PAGE);
        after = read.nextAfter;
    }
    throw new Error('it has no end');
}

const byBytes = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));
const sum = (values: (string | null | undefined)[]) => values.reduce<bigint | null>((total, value) => (value == null ? total : (total ?? BigInt(0)) + toMillionths(value)), null);

describe('the register against a reference in memory', () => {
    // Codes a client's file holds: short and long, both alphabets, both cases, and signs a search could take for its own.
    const HEADS = ['A-', 'a-', 'AB', 'Ab', 'ab', '00', '100%', '1_', 'Б-', 'б-', 'Ж', 'é', 'Z\\', '𝔸'];
    const WORDS = ['Kettle', 'KETTLE red', 'кана', 'Кана червена', '50% off', 'under_score', 'back\\slash', 'Ünit', ''];
    const GROUPS = [null, 'none', 'Bolts, small', 'bolts', '=x', '50%', 'Болтове'];
    /** The same list in every run. */
    let seed = 7;
    const next = (n: number) => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) % n;

    interface Wanted {
        code: string;
        name: string | null;
        group: string | null;
        units: Set<string>;
        lines: number;
        quantity: bigint | null;
        value: bigint | null;
        valued: number;
    }
    const wanted = new Map<string, Wanted>();
    let id = '';

    async function make() {
        const lines: Cells[] = [];
        for (let i = 0; i < 2_000; i++) {
            const itemCode = `${HEADS[next(HEADS.length)]}${next(4) === 0 ? '' : next(30)}${i}`.slice(0, 100);
            const itemName = WORDS[next(WORDS.length)] || null;
            const productGroup = GROUPS[next(GROUPS.length)]!;
            for (let n = 0; n <= (next(6) === 0 ? 1 : 0); n++) {
                const quantity = ['0', '1', '-3', '12.5', '7'][next(5)]!;
                // Few different values, so that many items are worth the same.
                const unitCost = [null, '0', '2', '2', '10.01', '99999.999999'][next(6)]!;
                lines.push({ itemCode, itemName, productGroup, quantity, unitCost, amount: null, unit: ['pcs', 'pcs', 'box'][next(3)]! });
            }
        }
        id = await ready('STOCK_LIST', lines);
        const cells = new Map<string, Cells[]>();
        for (const line of lines) cells.set(line.itemCode!, [...(cells.get(line.itemCode!) ?? []), line]);
        for (const [code, its] of cells) {
            const values = its.map(({ quantity, unitCost }) => (unitCost === null ? null : String((toMillionths(quantity!) * toMillionths(unitCost!)) / BigInt(1_000_000))));
            wanted.set(code, {
                code,
                name: its[0]!.itemName!,
                group: its[0]!.productGroup!,
                units: new Set(its.map(({ unit }) => unit!)),
                lines: its.length,
                quantity: sum(its.map(({ quantity }) => quantity)),
                value: values.every((value) => value === null) ? null : values.reduce((total, value) => total + BigInt(value ?? 0), BigInt(0)),
                valued: values.filter((value) => value !== null).length,
            });
        }
    }

    /** What the register should answer. */
    function expected(keep: (item: Wanted) => boolean, order: 'code' | 'value'): string[] {
        const rank = (value: bigint | null) => value;
        return [...wanted.values()]
            .filter(keep)
            .sort((a, b) => {
                const [x, y] = [rank(a.value), rank(b.value)];
                if (order === 'value' && x !== y) return x === null ? 1 : y === null ? -1 : x > y ? -1 : 1;
                return byBytes(a.code, b.code);
            })
            .map(({ code }) => code);
    }
    const codes = (items: RegisterItem[]) => items.map(({ code }) => code);

    it('finds, filters and orders the same, a page after another', async () => {
        await make();
        expect(wanted.size).toBeGreaterThan(1_900);
        for (const order of ['code', 'value'] as const) {
            expect(codes(await all(id, { order }))).toEqual(expected(() => true, order));

            for (const typed of ['A-', 'ab', 'AB', '100%', '1_', 'б-', 'é', 'Z\\', '𝔸', '00', 'zz', ' a- ']) {
                const text = typed.trim();
                const begins = (code: string) => [text, text.toUpperCase()].some((start) => code.startsWith(start));
                // Three letters or more look into the names as well, in either case.
                const holds = (name: string | null) => [...text].length >= 3 && name !== null && name.toLowerCase().includes(text.toLowerCase());
                expect([typed, codes(await all(id, { order, q: typed }))]).toEqual([typed, expected(({ code, name }) => begins(code) || holds(name), order)]);
            }
            for (const typed of ['kettle', 'кана', '50% o', 'r_s', 'k\\s', 'Ünit', 'none of them']) {
                const found = codes(await all(id, { order, q: typed }));
                expect([typed, found]).toEqual([typed, expected(({ code, name }) => code.startsWith(typed) || (name ?? '').toLowerCase().includes(typed.toLowerCase()), order)]);
                expect(found.length > 0).toBe(typed !== 'none of them');
            }
            for (const group of GROUPS) {
                expect([group, codes(await all(id, { order, group: groupChoice(group) }))]).toEqual([group, expected((item) => item.group === group, order)]);
            }
            const looks: [string, (item: Wanted) => boolean][] = [
                ['COST_MISSING', ({ valued, lines }) => valued < lines],
                ['ZERO_QUANTITY', ({ quantity }) => quantity === BigInt(0)],
                ['BELOW_ZERO', ({ quantity, value }) => (quantity ?? BigInt(0)) < BigInt(0) || (value ?? BigInt(0)) < BigInt(0)],
                ['SEVERAL_UNITS', ({ units }) => units.size > 1],
            ];
            for (const [look, keep] of looks) {
                expect([look, codes(await all(id, { order, look }))]).toEqual([look, expected(keep, order)]);
                expect(expected(keep, order).length).toBeGreaterThan(20);
            }
            // All of them at once.
            expect(codes(await all(id, { order, q: 'kettle', group: groupChoice('bolts'), look: 'COST_MISSING' }))).toEqual(
                expected(({ code, name, group, valued, lines }) => (code.startsWith('kettle') || (name ?? '').toLowerCase().includes('kettle')) && group === 'bolts' && valued < lines, order),
            );
        }

        const facets = await getInventoryFacets(ctxOf(A), { datasetId: id });
        const count = (keep: (item: Wanted) => boolean) => [...wanted.values()].filter(keep).length;
        expect(facets).toMatchObject({
            items: wanted.size,
            cut: false,
            looks: { COST_MISSING: count(({ valued, lines }) => valued < lines), ZERO_QUANTITY: count(({ quantity }) => quantity === BigInt(0)), SEVERAL_UNITS: count(({ units }) => units.size > 1) },
        });
        expect(new Map(facets.groups.map(({ name, items }) => [name, items]))).toEqual(new Map(GROUPS.map((group) => [group, count((item) => item.group === group)])));
        expect(facets.groups.map(({ items }) => items)).toEqual([...facets.groups.map(({ items }) => items)].sort((a, b) => b - a));

        // Its order by code is by bytes whatever the database's own order is.
        expect(expected(() => true, 'code')).not.toEqual([...wanted.keys()].sort((a, b) => a.localeCompare(b)));
    });
});

describe('an item', () => {
    const LIST: Cells[] = [
        { itemCode: 'K1', itemName: 'Kettle', productGroup: 'Kitchen', quantity: '4', unit: 'pcs', warehouse: 'Main', unitCost: '3', lastMovementOn: '2025-04-01' },
        { itemCode: 'K2', itemName: 'Pan', productGroup: 'Kitchen', quantity: '4', unit: 'pcs', warehouse: 'Main', unitCost: null, lastMovementOn: null },
        { itemCode: 'K1', itemName: 'Kettle', productGroup: 'Kitchen', quantity: '3', unit: 'pcs', warehouse: 'Shop', unitCost: '3', lastMovementOn: null },
    ];

    it('has its figures, its rows with their places, and what the other data says of the same code', async () => {
        const id = await ready('STOCK_LIST', LIST);
        await ready('STOCK_LIST', LIST.map((line) => ({ ...line, warehouse: 'Other' })), { label: 'Another list' });
        await ready('STOCK_MOVEMENTS', [{ itemCode: 'K1', onDate: '2025-11-02', flow: 'IN', quantity: '1', unitCost: '3.5' }, { itemCode: 'K1', onDate: '2025-12-05', flow: 'OUT', quantity: '-1', unitCost: '3' }], { label: 'Movements' });
        await ready('SALES_LINES', [{ itemCode: 'k1', onDate: '2025-11-02', quantity: '1', amount: '9' }], { label: 'Sales' });

        const { item, rows, elsewhere, currency } = await getInventoryItem(ctxOf(A), { datasetId: id, code: 'K1' });
        expect(currency).toBe('EUR');
        expect(item).toMatchObject({
            code: 'K1', name: 'Kettle', group: 'Kitchen', unit: 'pcs', severalUnits: false, lines: 2, severalNames: false, severalGroups: false,
            quantity: { value: '7', whole: true }, value: { value: '21', whole: true }, unitCost: '3',
            // One of its two rows has no date.
            lastMovementOn: { day: '2025-04-01', whole: false },
        });
        expect(rows).toMatchObject({ removed: false, more: false });
        // The columns the file had, and no other.
        expect(rows.columns).toEqual(DATASET_KIND_SPECS.STOCK_LIST.columns.filter((column) => column in LIST[0]!));
        const place = rows.columns.indexOf('warehouse');
        expect(rows.lines.map(({ lineNo, values }) => [lineNo, values[place]])).toEqual([[2, 'Main'], [4, 'Shop']]);
        // A code in small letters is another item, and another stock list is not a different source.
        expect(elsewhere).toMatchObject([{ label: 'Movements', datasetKind: 'STOCK_MOVEMENTS', lastInOn: '2025-11-02', lastOutOn: '2025-12-05', latestUnitValue: '3.5' }]);

        // A missing cost is missing, not zero.
        expect((await getInventoryItem(ctxOf(A), { datasetId: id, code: 'K2' })).item).toMatchObject({ value: { value: null, whole: false }, unitCost: null });
        expect(await refusal(getInventoryItem(ctxOf(A), { datasetId: id, code: 'K' }))).toEqual([404, null]);
    });

    it('keeps its figures when the rows are removed, and says that they are', async () => {
        const id = await ready('STOCK_LIST', LIST);
        await prisma.audit.update({ where: { id: place[A]!.audit }, data: { status: 'COMPLETED' } });
        await removeAuditDatasetLines(ctxOf(A), id);
        const { item, rows } = await getInventoryItem(ctxOf(A), { datasetId: id, code: 'K1' });
        expect(item).toMatchObject({ quantity: { value: '7' }, value: { value: '21' } });
        expect(rows).toMatchObject({ removed: true, lines: [] });
        expect((await page(id)).items).toHaveLength(2);
    });
});

describe('a code typed in the letters of the other alphabet', () => {
    it('is found when nothing begins with it as typed, page after page, and that is said', async () => {
        // The client's own А is Cyrillic; one code has a Latin A.
        const LINES: Cells[] = Array.from({ length: 60 }, (_, i) => ({ itemCode: `\u0410-${100 + i}`, quantity: '1', unitCost: String(i) }));
        const id = await ready('STOCK_LIST', [...LINES, { itemCode: 'A-9', quantity: '1', unitCost: '1' }]);
        expect(await page(id, { q: 'A-9' })).toMatchObject({ items: [{ code: 'A-9' }], lookAlikes: false });
        for (const order of ['code', 'value']) {
            const first = await page(id, { q: 'a-1', order });
            expect(first).toMatchObject({ lookAlikes: true, narrow: false });
            const second = await page(id, { q: 'a-1', order, after: first.nextAfter! });
            expect(new Set([...first.items, ...second.items].map(({ code }) => code))).toEqual(new Set(LINES.map(({ itemCode }) => itemCode)));
            expect(second).toMatchObject({ nextAfter: null, lookAlikes: true });
        }
        expect(await page(id, { q: 'A-777' })).toMatchObject({ items: [], lookAlikes: false });
    });
});

describe('a read that takes too long', () => {
    it('is stopped by the database and named', async () => {
        const id = await ready('STOCK_LIST', [{ itemCode: 'K', quantity: '1', unitCost: '2' }]);
        limits.readMs = 100;
        const slow = async (db: Parameters<typeof AuditInventoryReadRepository.items>[0]) => (await db.$queryRaw`SELECT pg_sleep(5)::text`) as never;
        jest.spyOn(AuditInventoryReadRepository, 'items').mockImplementation(slow);
        jest.spyOn(AuditInventoryReadRepository, 'facets').mockImplementation(slow);
        expect(await refusal(page(id))).toEqual([409, 'SEARCH_TOO_SLOW']);
        expect(await refusal(getInventoryFacets(ctxOf(A), { datasetId: id }))).toEqual([409, 'SEARCH_TOO_SLOW']);
        // Nothing else that fails is called slow.
        jest.spyOn(AuditInventoryReadRepository, 'items').mockImplementation(async (db) => (await db.$queryRaw`SELECT 1 / 0`) as never);
        expect((await refusal(page(id)))?.[1]).not.toBe('SEARCH_TOO_SLOW');
    });
});

describe('a long list', () => {
    const LINES: Cells[] = Array.from({ length: 130 }, (_, i) => ({ itemCode: `C${String(i).padStart(3, '0')}`, itemName: i === 7 ? 'C00 kettle' : 'pan', quantity: '1', unitCost: String(1_000 - i) }));

    it('is searched by name only when that is asked for', async () => {
        const id = await ready('STOCK_LIST', LINES);
        limits.names = 100;
        expect(await page(id, { q: 'kettle' })).toMatchObject({ items: [], namesLeftOut: true });
        expect(await page(id, { q: 'kettle', names: '1' })).toMatchObject({ items: [{ code: 'C007' }], namesLeftOut: false });
        // The codes are searched all the same, and two letters never look into names.
        expect(await page(id, { q: 'c007' })).toMatchObject({ items: [{ code: 'C007' }], namesLeftOut: true });
        expect(await page(id, { q: 'C0' })).toMatchObject({ namesLeftOut: false });
    });

    it('is counted from the top as far as the limit, and then says so', async () => {
        const id = await ready('STOCK_LIST', LINES);
        limits.byValue = 120;
        const third = await page(id, { order: 'value', after: '100' });
        expect(third).toMatchObject({ narrow: true, nextAfter: null });
        expect(third.items.map(({ code }) => code)).toEqual(LINES.slice(100, 120).map(({ itemCode }) => itemCode));
        // By code there is no such limit.
        expect(await all(id)).toHaveLength(130);
        limits.byValue = 130;
        expect(await page(id, { order: 'value', after: '100' })).toMatchObject({ narrow: false, nextAfter: null });
    });
});

describe('what is missing', () => {
    const stock = (cells: Cells = {}): Cells => ({ itemCode: 'K', quantity: '1', unitCost: '2', ...cells });
    const movement = (cells: Cells = {}): Cells => ({ itemCode: 'K', onDate: DAY, flow: 'IN', quantity: '1', docNo: 'D1', ...cells });
    const why = async (n = 0) => Object.fromEntries((await readiness()).lists[n]!.readiness.map((r) => [r.procedure, r.why]));

    it('is named: no list, one that is not a stock list, one still being added up', async () => {
        expect(await readiness()).toMatchObject({ lists: [], withoutList: ['COUNT', 'VALUATION', 'SLOW_MOVING', 'CUT_OFF'].map((procedure) => ({ procedure, why: 'NO_STOCK_LIST' })) });
        const movements = await ready('STOCK_MOVEMENTS', [movement()]);
        expect(await refusal(page(movements))).toEqual([409, 'NOT_A_STOCK_LIST']);
        expect((await readiness()).lists).toEqual([]);

        const pending = await sealed('STOCK_LIST', [stock()]);
        expect((await readiness()).lists).toMatchObject([{ id: pending, why: 'DATASET_NOT_SUMMARISED', total: '2' }]);
        for (const read of [page(pending), getInventoryFacets(ctxOf(A), { datasetId: pending }), getInventoryItem(ctxOf(A), { datasetId: pending, code: 'K' })]) {
            expect(await refusal(read)).toEqual([409, 'DATASET_NOT_SUMMARISED']);
        }
        await summariseDataset({ tenantId: A, datasetId: pending });
        expect((await readiness()).lists).toMatchObject([{ id: pending, why: null }]);
        await deleteAuditDataset(ctxOf(A), pending);
        expect(await refusal(page(pending))).toEqual([404, null]);
        expect((await readiness()).lists).toEqual([]);
    });

    it('is a summary that failed for good, which is not on its way and can be asked for again', async () => {
        const id = await sealed('STOCK_LIST', [stock()]);
        const failed = (summaryTries: number) => prisma.auditDataset.update({ where: { id }, data: { summaryStatus: 'FAILED', summaryFailure: 'UNEXPECTED', summaryTries } });
        await failed(1);
        expect((await readiness()).lists[0]!.why).toBe('DATASET_NOT_SUMMARISED');
        await failed(DATASET_SUMMARY_TRIES);
        expect((await readiness()).lists[0]).toMatchObject({ why: 'DATASET_SUMMARY_FAILED', readiness: Array(4).fill({ why: 'DATASET_SUMMARY_FAILED' }) });
        expect(await refusal(page(id))).toEqual([409, 'DATASET_SUMMARY_FAILED']);
    });

    it('is a column that is there and blank on every row', async () => {
        const blank = { warehouse: null, lastMovementOn: null };
        await ready('STOCK_LIST', [stock(blank), stock({ ...blank, itemCode: 'L' })]);
        await ready('STOCK_MOVEMENTS', [movement({ docNo: null })], { day: '2026-01-31' });
        expect(await why()).toEqual({ COUNT: null, VALUATION: 'NO_PRICE_TO_COMPARE', SLOW_MOVING: null, CUT_OFF: 'DOCUMENT_NUMBER_MISSING' });
        expect((await readiness()).lists[0]!.readiness[0]).toEqual({ procedure: 'COUNT', why: null, without: ['NO_PLACE_COLUMN'] });
        await prisma.auditDataset.deleteMany({ where: { tenantId: A, datasetKind: 'STOCK_MOVEMENTS' } });
        expect(await why()).toMatchObject({ SLOW_MOVING: 'NO_MOVEMENT_DATES' });
        // One row that has it is enough.
        await clearWork();
        await ready('STOCK_LIST', [stock(blank), stock({ itemCode: 'L', warehouse: 'W', lastMovementOn: '2025-04-01' })]);
        expect((await readiness()).lists[0]!.readiness.map((r) => [r.procedure, r.why, r.without])).toMatchObject([['COUNT', null, []], ['VALUATION', 'NO_PRICE_TO_COMPARE', []], ['SLOW_MOVING', null, []], ['CUT_OFF', 'NO_MOVEMENTS', []]]);
    });

    it('for each piece of the work, of the list’s own day', async () => {
        await ready('STOCK_LIST', [stock()]);
        expect(await why()).toEqual({ COUNT: null, VALUATION: 'NO_PRICE_TO_COMPARE', SLOW_MOVING: 'NO_MOVEMENT_DATES', CUT_OFF: 'NO_MOVEMENTS' });
        await ready('PRICE_LIST', [{ itemCode: 'K', unitPrice: '3' }]);
        await ready('STOCK_MOVEMENTS', [movement({ onDate: '2025-06-01', docNo: undefined as unknown as string })], { day: '2025-06-30' });
        expect(await why()).toEqual({ COUNT: null, VALUATION: null, SLOW_MOVING: 'PERIOD_NOT_COVERED', CUT_OFF: 'DOCUMENT_NUMBER_MISSING' });
        // January alone shows what was booked too late, but not when an item last moved.
        await ready('STOCK_MOVEMENTS', [movement({ onDate: '2026-01-05' })], { from: '2026-01-01', day: '2026-01-31' });
        expect(await why()).toMatchObject({ SLOW_MOVING: 'PERIOD_NOT_COVERED', CUT_OFF: null });
        await ready('STOCK_MOVEMENTS', [movement()], { day: '2026-01-31' });
        expect(await why()).toEqual({ COUNT: null, VALUATION: null, SLOW_MOVING: null, CUT_OFF: null });
    });

    it('is no value when a list adds up to nothing but holds items with one', async () => {
        const id = await ready('STOCK_LIST', [stock({ quantity: '500', unitCost: '1', warehouse: 'W' }), stock({ itemCode: 'L', quantity: '-500', unitCost: '1' })]);
        const [list] = (await readiness()).lists;
        expect(list).toMatchObject({ id, total: '0' });
        expect(list!.readiness.find(({ procedure }) => procedure === 'COUNT')).toEqual({ procedure: 'COUNT', why: null, without: [] });
        await clearWork();
        await ready('STOCK_LIST', [stock({ unitCost: '0' })]);
        const [worthless] = (await readiness()).lists;
        expect(worthless!.readiness.slice(0, 2)).toEqual([
            { procedure: 'COUNT', why: null, without: ['STOCK_VALUE_MISSING', 'NO_PLACE_COLUMN'] },
            { procedure: 'VALUATION', why: 'STOCK_VALUE_MISSING', without: [] },
        ]);
    });

    it('is the rows, once they were removed: whether the file is there to import, and which list has them again', async () => {
        const LINES = [stock({ lastMovementOn: '2025-04-01' })];
        const id = await ready('STOCK_LIST', LINES);
        await prisma.audit.update({ where: { id: place[A]!.audit }, data: { status: 'COMPLETED' } });
        await removeAuditDatasetLines(ctxOf(A), id);
        expect(await readiness()).toMatchObject({ closed: true, can: { record: false, import: false, request: false } });
        await prisma.audit.update({ where: { id: place[A]!.audit }, data: { status: 'IN_PROGRESS' } });

        const [removed] = (await readiness()).lists;
        expect(removed).toMatchObject({ why: null, rowsRemoved: { file: { itemId: place[A]!.item }, againId: null } });
        expect(await why()).toMatchObject({ COUNT: 'DATASET_LINES_REMOVED', SLOW_MOVING: null });

        const { fileRecordId } = await prisma.auditEvidenceRequestClientItem.findUniqueOrThrow({ where: { id: place[A]!.item } });
        // As the daily job deletes it once an audit is over.
        await prisma.auditEvidenceRequestClientItem.update({ where: { id: place[A]!.item }, data: { fileRecordId: null, deletedFileName: 'x.csv', fileDeletedAt: new Date() } });
        try {
            expect((await readiness()).lists[0]!.rowsRemoved).toMatchObject({ file: null, againId: null });
        } finally {
            const fresh = await prisma.auditEvidenceRequestClientItem.create({ data: { tenantId: A, requestId: place[A]!.request, kind: 'FILE', fileRecordId, title: 'x.csv', addedByUserId: person } });
            place[A]!.item = fresh.id;
        }
        // The same lines are taken again, because the first has none.
        const again = await ready('STOCK_LIST', LINES);
        expect((await readiness()).lists.map(({ id: list, rowsRemoved }) => [list, rowsRemoved?.againId])).toEqual([[again, undefined], [id, again]]);
        // One balance takes them once: together their total would be added twice.
        const balance = (datasetIds: string[]) => recordLedgerBalance(ctxOf(A), RecordLedgerBalanceSchema.parse({ auditId: place[A]!.audit, datasetIds, balance: '2', accounts: '302', readFrom: 'TB', commandKey: randomUUID() }));
        expect(await refusal(balance([id, again]))).toEqual([400, 'LIST_TWICE']);
        expect(await balance([again])).toMatchObject({ listTotal: '2', difference: '0' });
    });
});

describe('the balance in the accounts', () => {
    const list = (total: string, of: Of = {}) => ready('STOCK_LIST', [{ itemCode: `K${total}`, quantity: '1', unitCost: total }], of);
    const asked = (datasetIds: string[], more: object = {}) =>
        RecordLedgerBalanceSchema.parse({ auditId: place[A]!.audit, datasetIds, balance: '2512000', accounts: '302, 303', readFrom: 'Trial balance', commandKey: randomUUID(), ...more });
    const balances = async (ctx = ctxOf(A)) => (await listLedgerBalances(ctx, { auditId: place[A]!.audit })).balances;

    it('stands beside the lists of its day, and the difference is the lists less the accounts', async () => {
        const [main, shop] = [await list('1500000', { label: 'Main' }), await list('1000000', { label: 'Shop' })];
        const recorded = await recordLedgerBalance(ctxOf(A), asked([main, shop], { note: 'Goods on the way' }));
        expect(recorded).toMatchObject({
            number: 1, day: DAY, currency: 'EUR', balance: '2512000', listTotal: '2500000', difference: '-12000', accounts: '302, 303', readFrom: 'Trial balance', note: 'Goods on the way',
            recordedBy: { id: person, name: 'The Manager' },
            lists: [{ datasetId: main, label: 'Main', total: '1500000', linesWithoutValue: 0, deleted: false }, { datasetId: shop, label: 'Shop', total: '1000000' }],
        });
        // Why they differ is the auditor's text: kept encrypted.
        const [raw] = await prisma.$queryRaw<{ note: string }[]>`SELECT "ledgerDifferenceNote" AS "note" FROM "AuditInventoryLedgerBalance" WHERE "id" = ${recorded.id}`;
        expect(raw!.note).toMatch(/^v[12]:/);

        // A correction is another record, and the first stays.
        await recordLedgerBalance(ctxOf(A), asked([main, shop], { balance: '2500000' }));
        expect((await balances()).map(({ number, difference }) => [number, difference])).toEqual([[2, '0'], [1, '-12000']]);

        const trail = await prisma.auditLog.findMany({ where: { tenantId: A, action: { startsWith: 'INVENTORY_' }, entityId: { in: (await balances()).map(({ id }) => id) } }, orderBy: { createdAt: 'asc' } });
        expect(trail.map(({ action, detailsJson }) => [action, detailsJson])).toEqual([
            ['INVENTORY_LEDGER_BALANCE_RECORDED', expect.objectContaining({ auditId: place[A]!.audit, number: 1, lists: 2, agrees: false, rowsWithoutValue: 0, explained: true })],
            ['INVENTORY_LEDGER_BALANCE_RECORDED', expect.objectContaining({ number: 2, agrees: true, explained: false })],
        ]);
        expect(JSON.stringify(trail)).not.toMatch(/2512000|2500000|302, 303|Goods on|Trial balance/);
    });

    it('agrees to the cent, with the whole difference beside it, and not while rows have no value', async () => {
        const agrees = async () => (await prisma.auditLog.findFirstOrThrow({ where: { tenantId: A, action: 'INVENTORY_LEDGER_BALANCE_RECORDED' }, orderBy: { createdAt: 'desc' } })).detailsJson;
        const rounded = await ready('STOCK_LIST', [{ itemCode: 'K', quantity: '3', unitCost: '3.3333' }]);
        expect(await recordLedgerBalance(ctxOf(A), asked([rounded], { balance: '10.00' }))).toMatchObject({ listTotal: '9.9999', difference: '-0.0001' });
        expect(await agrees()).toMatchObject({ agrees: true, rowsWithoutValue: 0 });
        const part = await ready('STOCK_LIST', [{ itemCode: 'K', quantity: '1', unitCost: '5' }, { itemCode: 'L', quantity: '1', unitCost: null }]);
        await recordLedgerBalance(ctxOf(A), asked([part], { balance: '5' }));
        expect(await agrees()).toMatchObject({ agrees: false, rowsWithoutValue: 1 });
    });

    it('is refused when the audit holds as many as it can', async () => {
        const id = await list('100');
        limits.balances = 2;
        const last = asked([id]);
        await recordLedgerBalance(ctxOf(A), asked([id]));
        await recordLedgerBalance(ctxOf(A), last);
        expect(await refusal(recordLedgerBalance(ctxOf(A), asked([id])))).toEqual([409, 'TOO_MANY_BALANCES']);
        // The last one, sent again, is still answered.
        expect(await recordLedgerBalance(ctxOf(A), last)).toMatchObject({ number: 2 });
        expect(await balances()).toHaveLength(2);
    });

    it('records the same request once, and refuses another under its key', async () => {
        const id = await list('100');
        const input = asked([id]);
        const [first, second] = await Promise.all([recordLedgerBalance(ctxOf(A), input), recordLedgerBalance(ctxOf(A), input)]);
        expect(second).toEqual(first);
        expect(await balances()).toHaveLength(1);
        expect(await refusal(recordLedgerBalance(ctxOf(A), { ...input, balance: '1' }))).toEqual([409, 'COMMAND_KEY_REUSED']);
        // Two people at once take two numbers.
        await Promise.all([recordLedgerBalance(ctxOf(A), asked([id])), recordLedgerBalance(ctxOf(A), asked([id]))]);
        expect((await balances()).map(({ number }) => number)).toEqual([3, 2, 1]);
    });

    it('is refused for another day, another currency, a list without costs, another audit’s list and a completed audit', async () => {
        const id = await list('100');
        const says = async (ids: string[], more: object = {}) => refusal(recordLedgerBalance(ctxOf(A), asked(ids, more)));
        expect(await says([id, await list('200', { day: '2025-11-30' })])).toEqual([400, 'LISTS_DIFFER']);
        expect(await says([id, await list('300', { currency: 'USD' })])).toEqual([400, 'LISTS_DIFFER']);
        expect(await says([await ready('STOCK_LIST', [{ itemCode: 'N', quantity: '1' }])])).toEqual([400, 'STOCK_VALUE_MISSING']);
        expect(await says([await ready('PRICE_LIST', [{ itemCode: 'K', unitPrice: '3' }])])).toEqual([400, 'NOT_A_STOCK_LIST']);
        expect(await says([id, await list('400', { tenantId: B })])).toEqual([404, null]);
        expect(await says([id], { accounts: '<b></b>' })).toEqual([400, 'SOURCE_NEEDED']);
        await prisma.audit.update({ where: { id: place[A]!.audit }, data: { status: 'COMPLETED' } });
        expect(await says([id])).toEqual([409, 'AUDIT_CLOSED']);
        expect(await balances()).toEqual([]);
    });

    it('is never changed or deleted, by the application or by its owner', async () => {
        const recorded = await recordLedgerBalance(ctxOf(A), asked([await list('100')]));
        const where = { id: recorded.id };
        for (const change of [
            () => runInTenantContext(ctxOf(A), (db) => db.auditInventoryLedgerBalance.update({ where, data: { accounts: '1' } })),
            () => runInTenantContext(ctxOf(A), (db) => db.auditInventoryLedgerBalance.delete({ where })),
            () => runInTenantContext(ctxOf(A), (db) => db.auditInventoryLedgerBalanceList.deleteMany({ where: { balanceId: recorded.id } })),
            () => prisma.auditInventoryLedgerBalance.update({ where, data: { balance: '1' } }),
            () => prisma.auditInventoryLedgerBalance.update({ where, data: { ledgerDifferenceNote: 'another' } }),
            () => prisma.auditInventoryLedgerBalanceList.updateMany({ where: { balanceId: recorded.id }, data: { listTotal: '1' } }),
        ]) {
            await expect(change()).rejects.toThrow();
        }
        expect(await balances()).toMatchObject([{ id: recorded.id, balance: '2512000', accounts: '302, 303' }]);
    });

    it('goes with its audit', async () => {
        const audit = await prisma.audit.create({ data: { tenantId: A, title: 'Another', status: 'IN_PROGRESS' } });
        const home = place[A]!;
        const request = await prisma.auditEvidenceRequest.create({ data: { tenantId: A, auditId: audit.id, number: 9, title: 'Stock', status: 'OPEN', openedAt: new Date(), openedByUserId: person, createdByUserId: person } });
        const item = await prisma.auditEvidenceRequestClientItem.create({ data: { tenantId: A, requestId: request.id, kind: 'LINK', webAddress: 'https://example.com', title: 'x', addedByUserId: person } });
        place[A] = { audit: audit.id, request: request.id, item: item.id };
        try {
            await recordLedgerBalance(ctxOf(A), asked([await list('100')]));
            await prisma.audit.delete({ where: { id: audit.id } });
            expect(await prisma.auditInventoryLedgerBalance.count({ where: { auditId: audit.id } })).toBe(0);
        } finally {
            place[A] = home;
        }
    });

    it('stays for the same list imported again', async () => {
        const id = await list('100');
        await recordLedgerBalance(ctxOf(A), asked([id], { balance: '100' }));
        const { contentHash } = (await readiness()).lists[0]!;
        await deleteAuditDataset(ctxOf(A), id);
        await list('100');
        expect((await readiness()).lists[0]!.contentHash).toBe(contentHash);
        expect(await balances()).toMatchObject([{ lists: [{ contentHash, deleted: true, label: 'Client data' }] }]);
    });
});

describe('who reads and who records', () => {
    const LINES: Cells[] = [{ itemCode: 'K', quantity: '1', unitCost: '2' }];
    const reads = (ctx: RequestContext, auditId: string, datasetId: string): (() => Promise<unknown>)[] => [
        () => assertInventoryAccess(ctx),
        () => getInventoryReadiness(ctx, { auditId }),
        () => page(datasetId, {}, ctx),
        () => getInventoryFacets(ctx, { datasetId }),
        () => getInventoryItem(ctx, { datasetId, code: 'K' }),
        () => listLedgerBalances(ctx, { auditId }),
    ];
    const record = (ctx: RequestContext, auditId: string, datasetId: string) => () =>
        recordLedgerBalance(ctx, RecordLedgerBalanceSchema.parse({ auditId, datasetIds: [datasetId], balance: '2', accounts: '302', readFrom: 'TB', commandKey: randomUUID() }));

    it('a Client and an External auditor read nothing of it', async () => {
        const id = await ready('STOCK_LIST', LINES);
        for (const role of [Role.CLIENT, Role.EXTERNAL_AUDITOR]) {
            const ctx = ctxOf(A, role);
            for (const act of [...reads(ctx, place[A]!.audit, id), record(ctx, place[A]!.audit, id)]) expect([role, (await refusal(act()))?.[0]]).toEqual([role, 403]);
        }
    });

    it('nor does an API key, an agent or a job, whatever its role: a client’s stock is read by a person', async () => {
        const id = await ready('STOCK_LIST', LINES);
        for (const who of [{ apiKeyId: 'key' }, { agentId: 'agent' }, { actorType: 'JOB' as const }]) {
            const ctx = ctxOf(A, Role.OWNER, who);
            for (const act of [...reads(ctx, place[A]!.audit, id), record(ctx, place[A]!.audit, id)]) expect([who, await refusal(act())]).toEqual([who, [403, 'NOT_A_PERSON']]);
        }
        expect(await prisma.auditInventoryLedgerBalance.count({ where: { tenantId: A } })).toBe(0);
    });

    it('a reader reads and records nothing; an auditor records', async () => {
        const id = await ready('STOCK_LIST', LINES);
        const reader = ctxOf(A, Role.READER);
        for (const read of reads(reader, place[A]!.audit, id)) expect(await refusal(read())).toBeNull();
        expect(await readiness(A, Role.READER)).toMatchObject({ can: { record: false, import: false, request: false } });
        expect((await refusal(record(reader, place[A]!.audit, id)()))?.[0]).toBe(403);
        // Nor does somebody whose own role leaves the audits out.
        const without = { ...reader, appPermissions: { ...reader.appPermissions, audits: { ...reader.appPermissions.audits, view: false } } };
        for (const read of reads(without, place[A]!.audit, id)) expect((await refusal(read()))?.[0]).toBe(403);
        expect(await refusal(record(ctxOf(A, Role.AUDITOR), place[A]!.audit, id)())).toBeNull();
    });

    it('another workspace of the same firm finds nothing', async () => {
        const id = await ready('STOCK_LIST', LINES);
        const ctx = ctxOf(B, Role.OWNER);
        for (const act of [...reads(ctx, place[A]!.audit, id).slice(1), record(ctx, place[A]!.audit, id), record(ctx, place[B]!.audit, id)]) expect((await refusal(act()))?.[0]).toBe(404);
        // Nor do the statements themselves, asked for that workspace with this one's list.
        await runInTenantContext(ctx, async (db) => {
            const query = { datasetId: id, search: null, group: undefined, look: undefined, order: 'code' as const, afterCode: null, skip: 0, take: 10 };
            expect(await AuditInventoryReadRepository.items(db, { tenantId: B }, query)).toEqual([]);
            expect(await AuditInventoryReadRepository.items(db, { tenantId: A }, query)).toEqual([]);
            expect(await AuditInventoryReadRepository.item(db, { tenantId: A }, id, 'K')).toBeNull();
            expect(await AuditInventoryReadRepository.itemLines(db, { tenantId: A }, id, 'K', 10)).toEqual([]);
            expect([...(await AuditInventoryReadRepository.listsWithValue(db, { tenantId: A }, [id]))]).toEqual([]);
        });
    });

    it('a workspace outside the audit edition has none of it', async () => {
        const ctx = ctxOf(COMPLIANCE, Role.OWNER);
        for (const act of [...reads(ctx, place[COMPLIANCE]!.audit, 'any'), record(ctx, place[COMPLIANCE]!.audit, 'any')]) expect(await refusal(act())).toEqual([403, 'NOT_IN_EDITION']);
    });
});
