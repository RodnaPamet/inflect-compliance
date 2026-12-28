/** The inventory register's pure rules (Infleqt Audit 7a). */
import { costPerPiece, groupChoice, likeText, readGroupChoice, readSearch, toRegisterItem, type StoredItem } from '@/lib/audit-inventory/register';
import { InventoryItemsQuerySchema } from '@/app-layer/schemas/audit-inventory.schemas';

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
    it('rounds that cost half away from zero, and says none for nothing or less', () => {
        expect(costPerPiece('0.000001', '2')).toBe('0.000001');
        expect(costPerPiece('-0.000001', '2')).toBe('-0.000001');
        expect(costPerPiece('0', '5')).toBe('0');
        expect(costPerPiece('5', '0')).toBeNull();
        expect(costPerPiece('-5', '-1')).toBeNull();
        expect(costPerPiece('999999999999999', '0.000001')).toBe('999999999999999000000');
    });
});
