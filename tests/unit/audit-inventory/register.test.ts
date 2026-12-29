/** The inventory register's pure rules (Infleqt Audit 7a). */
import { costPerPiece, groupChoice, likeText, lookAlikeSearch, readGroupChoice, readSearch, toRegisterItem, whyNoUnitCost, type StoredItem } from '@/lib/audit-inventory/register';
import { InventoryItemQuerySchema, InventoryItemsQuerySchema, InventoryListQuerySchema, RecordLedgerBalanceSchema } from '@/app-layer/schemas/audit-inventory.schemas';

const bytes = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));

describe('what is searched for', () => {
    it('is the beginning of a code as typed and in capitals, and a name from three letters', () => {
        expect(readSearch(undefined)).toBeNull();
        expect(readSearch('  \t ')).toBeNull();
        expect(readSearch(' ab ')).toEqual({ codes: [{ from: 'ab', below: 'ab\u{10FFFF}' }, { from: 'AB', below: 'AB\u{10FFFF}' }], name: null });
        expect(readSearch('AB1')).toEqual({ codes: [{ from: 'AB1', below: 'AB1\u{10FFFF}' }], name: 'AB1' });
        // Three signs, two of which JavaScript counts as four.
        expect(readSearch('𝔸𝔹')!.name).toBeNull();
        expect(readSearch('й')!.codes.map(({ from }) => from)).toEqual(['й', 'Й']);
    });

    it('is a range of bytes that holds every code beginning with it and no other', () => {
        const { from, below } = readSearch('AB')!.codes[0]!;
        const inside = (code: string) => bytes(code, from) >= 0 && bytes(code, below) < 0;
        expect(['AB', 'AB1', 'ABя', 'AB𝔸', 'AB\uFFFF'].filter((code) => !inside(code))).toEqual([]);
        expect(['A', 'AA', 'AC', 'ab', 'aB', ''].filter(inside)).toEqual([]);
    });

    it('is asked again in the letters of the other alphabet that look the same', () => {
        const begins = (typed: string) => lookAlikeSearch(typed)?.codes.map(({ from }) => from) ?? null;
        // Latin A for a Cyrillic one, and the other way round; as typed and in capitals.
        expect(begins('A-1001')).toEqual(['\u0410-1001']);
        expect(begins('\u0410-1001')).toEqual(['A-1001']);
        expect(begins('a1')).toEqual(['\u04301', '\u04101']);
        expect(begins('\u0412E-7')).toEqual(['\u0412\u0415-7', 'BE-7']);
        // No other way to write these.
        expect([begins('1001'), begins('Ж-1'), begins('Z'), begins(' ')]).toEqual([null, null, null, null]);
        expect(lookAlikeSearch('A-1001')!.name).toBeNull();
    });

    it('takes no sign for one of the search’s own', () => {
        expect(likeText('50%_a\\b')).toBe('%50\\%\\_a\\\\b%');
    });
});

describe('the choice of a group', () => {
    it.each([null, 'none', '=', 'a,b', '50%', 'Болтове', ' '])('%p comes back as it was', (group) => {
        expect(groupChoice(group)).not.toContain(',');
        expect(readGroupChoice(groupChoice(group))).toBe(group);
    });
    it('is refused when it is none of them', () => {
        for (const group of ['', 'Bolts', '=', '=%E0%A4%A', '=a%00']) {
            expect([group, InventoryItemsQuerySchema.safeParse({ datasetId: 'd', group }).success]).toEqual([group, false]);
        }
    });
});

describe('a NUL, which Postgres keeps nowhere', () => {
    const NUL = '\u0000';
    const balance = { auditId: 'a', datasetIds: ['d'], balance: '1', accounts: '302', readFrom: 'TB', note: null, commandKey: 'k'.repeat(9) };
    it('is refused in every text of a request, ids and keys too', () => {
        expect(RecordLedgerBalanceSchema.safeParse(balance).success).toBe(true);
        for (const bad of [{ auditId: `a${NUL}` }, { datasetIds: [`d${NUL}`] }, { accounts: NUL }, { readFrom: `x${NUL}` }, { note: NUL }, { commandKey: `${'k'.repeat(9)}${NUL}` }]) {
            expect([Object.keys(bad), RecordLedgerBalanceSchema.safeParse({ ...balance, ...bad }).success]).toEqual([Object.keys(bad), false]);
        }
        const query = { datasetId: `d${NUL}` };
        expect([InventoryListQuerySchema, InventoryItemsQuerySchema].map((schema) => schema.safeParse(query).success)).toEqual([false, false]);
        expect(InventoryItemQuerySchema.safeParse({ datasetId: 'd', code: NUL }).success).toBe(false);
    });
});

describe('where a page goes on', () => {
    it('is a code in the order of codes, and a count in the order of value', () => {
        const ok = (query: object) => InventoryItemsQuerySchema.safeParse({ datasetId: 'd', ...query }).success;
        expect([ok({ after: 'K-1' }), ok({ order: 'value', after: '50' }), ok({ order: 'value', after: 'K-1' }), ok({ order: 'value', after: '-1' }), ok({ order: 'name' })]).toEqual([true, true, false, false, false]);
    });
});

describe('an item as it is shown', () => {
    const stored: StoredItem = { itemCode: 'K', itemName: 'Kettle', productGroup: 'Kitchen', unit: 'pcs', unitVariants: 1, rowCount: 2, quantity: '3', quantityRows: 2, value: '10', valueRows: 2 };
    it('says a cost per piece only where every row has one and all are in one unit', () => {
        expect(toRegisterItem(stored)).toMatchObject({ quantity: { value: '3', whole: true }, value: { value: '10', whole: true }, unitCost: '3.333333', severalUnits: false });
        expect(toRegisterItem({ ...stored, valueRows: 1 })).toMatchObject({ value: { value: '10', whole: false }, unitCost: null });
        expect(toRegisterItem({ ...stored, unitVariants: 2 })).toMatchObject({ severalUnits: true, unitCost: null });
        // Missing is not zero.
        expect(toRegisterItem({ ...stored, value: null, valueRows: null })).toMatchObject({ value: { value: null, whole: false }, unitCost: null });
    });
    it('says why there is no such cost', () => {
        const because = (over: Partial<StoredItem>) => whyNoUnitCost(toRegisterItem({ ...stored, ...over }));
        expect([because({}), because({ unitVariants: 2 }), because({ valueRows: 1 }), because({ value: null, valueRows: null }), because({ quantity: '-4' }), because({ quantity: '0' })]).toEqual([
            null, 'SEVERAL_UNITS', 'VALUE_NOT_WHOLE', 'VALUE_NOT_WHOLE', 'QUANTITY_NOT_ABOVE_ZERO', 'QUANTITY_NOT_ABOVE_ZERO',
        ]);
    });
    it('rounds that cost half away from zero, and says none for nothing or less', () => {
        expect(costPerPiece('0.000001', '2')).toBe('0.000001');
        expect(costPerPiece('-0.000001', '2')).toBe('-0.000001');
        expect(costPerPiece('0', '5')).toBe('0');
        expect(costPerPiece('5', '0')).toBeNull();
        expect(costPerPiece('-5', '-1')).toBeNull();
        expect(costPerPiece('999999999999999', '0.000001')).toBe('999999999999999000000');
    });
});
