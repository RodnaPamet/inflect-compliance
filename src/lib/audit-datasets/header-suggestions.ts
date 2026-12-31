/**
 * WHICH COLUMN IS PROBABLY WHICH FIELD (Infleqt Audit 6b), from the headers
 * alone, in Bulgarian and English. A proposal the auditor sees beside three
 * values of the column and confirms, so a word that could be two things
 * proposes nothing.
 *
 * The dictionary is per kind: `ед. цена` is what an item cost in a stock list
 * and what it was sold for in sales.
 *
 * Pure.
 */
import { currencyWritten } from './currencies';
import { canonicalText, type DatasetKind } from './kinds';
import { headerText, type DatasetMapping, type MappedField } from './reading';

type Words = Partial<Record<MappedField, readonly string[]>>;

const CODE_AND_NAME: Words = {
    itemCode: ['код', 'код на артикул', 'код на артикула', 'артикул №', 'номенклатурен номер', 'материал', 'sku', 'item code', 'item no', 'product code', 'material', 'part number'],
    itemName: ['наименование', 'име', 'артикул', 'стока', 'описание на артикула', 'item name', 'name', 'description', 'product'],
    productGroup: ['група', 'стокова група', 'категория', 'group', 'product group', 'category'],
    unit: ['мярка', 'м.ед.', 'мерна единица', 'unit', 'uom', 'unit of measure'],
    currency: ['валута', 'currency'],
};
const PLACE: Words = { warehouse: ['склад', 'обект', 'магазин', 'warehouse', 'location', 'store'] };
const DATED: Words = {
    onDate: ['дата', 'дата на документ', 'дата на документа', 'вальор', 'date', 'document date', 'posting date'],
    docNo: ['документ', 'документ №', 'фактура №', '№ на документ', '№ на документа', 'document', 'document no', 'invoice no', 'doc no'],
};
const QUANTITY: Words = { quantity: ['количество', 'к-во', 'кол.', 'наличност', 'салдо количество', 'quantity', 'qty', 'on hand', 'stock'] };
const AMOUNT = ['стойност', 'сума', 'стойност без ддс', 'салдо', 'amount', 'value', 'net amount', 'total'];
const COST_PRICE = ['себестойност ед.', 'доставна цена', 'отчетна цена', 'среднопретеглена цена', 'unit cost', 'average cost', 'purchase price'];
const PLAIN_PRICE = ['цена', 'ед. цена', 'единична цена', 'цена без ддс', 'price', 'unit price'];
/** Where the file is about what goods cost, a price is a cost. */
const AT_COST: Words = { unitCost: [...COST_PRICE, ...PLAIN_PRICE], amount: [...AMOUNT, 'отчетна стойност'] };

export const HEADER_DICTIONARY: Readonly<Record<DatasetKind, Words>> = {
    STOCK_LIST: {
        ...CODE_AND_NAME, ...PLACE, ...QUANTITY, ...AT_COST,
        lastMovementOn: ['последно движение', 'дата последно движение', 'дата на последно движение', 'last movement', 'last issue date'],
    },
    STOCK_MOVEMENTS: {
        ...CODE_AND_NAME, ...PLACE, ...DATED, ...QUANTITY, ...AT_COST,
        movementType: ['вид движение', 'вид на движението', 'тип операция', 'операция', 'movement type', 'transaction type'],
        quantityIn: ['приход', 'количество приход', 'in', 'received', 'quantity in'],
        quantityOut: ['разход', 'количество разход', 'out', 'issued', 'quantity out'],
    },
    SALES_LINES: {
        ...CODE_AND_NAME, ...DATED, ...QUANTITY,
        unitCost: COST_PRICE,
        unitPrice: ['продажна цена', ...PLAIN_PRICE, 'selling price'],
        amount: AMOUNT,
        costAmount: ['себестойност', 'отчетна стойност', 'cost of sales', 'cogs', 'cost'],
    },
    PURCHASE_COSTS: { ...CODE_AND_NAME, ...DATED, ...QUANTITY, ...AT_COST },
    PRICE_LIST: {
        ...CODE_AND_NAME,
        unitPrice: ['продажна цена', ...PLAIN_PRICE, 'selling price'],
        validFrom: ['валидна от', 'в сила от', 'дата', 'valid from', 'effective from', 'date'],
    },
};

/**
 * A header to compare: one case, no punctuation, `№`, `No` and `номер` as one
 * word, and without the unit or the currency at its end (`Стойност, лв.`,
 * `Price (EUR)`).
 */
export function normaliseHeader(header: string): string {
    const words = canonicalText(header)
        .toLowerCase()
        .replace(/[([][^()[\]]*[)\]]\s*$/, '')
        .replace(/№|n°/g, ' № ')
        .split(/[^\p{L}\p{N}№€$£-]+/u)
        .filter((word) => /[\p{L}\p{N}№€$£]/u.test(word))
        .map((word) => (['№', 'no', 'nr', 'номер', 'number', 'num'].includes(word) ? '№' : word));
    while (words.length > 1 && currencyWritten(words[words.length - 1]!) !== null) words.pop();
    return words.join(' ');
}

/** What two files with the same headers have in common: hashed, it finds how the last one was read. */
export function headerKeyText(headers: readonly string[]): string {
    return headers.map(normaliseHeader).join('\u001f');
}

/** One column for each field that exactly one header names. The whole header first, then one that begins with the words. */
export function suggestMapping(kind: DatasetKind, headers: readonly string[]): DatasetMapping {
    const words = (Object.entries(HEADER_DICTIONARY[kind]) as [MappedField, readonly string[]][]).flatMap(([field, list]) => list.map((word) => ({ field, word: normaliseHeader(word) })));
    const named = headers.map((header, i) => {
        const text = normaliseHeader(header);
        const whole = words.find(({ word }) => word === text);
        // The longest words it begins with: `количество приход общо` is what came in, not a quantity.
        const begins = words.filter(({ word }) => text.startsWith(`${word} `)).sort((a, b) => b.word.length - a.word.length)[0];
        return { column: i + 1, header: headerText(header), whole: whole?.field, begins: whole ? undefined : begins?.field };
    });
    const mapping: DatasetMapping = {};
    for (const field of Object.keys(HEADER_DICTIONARY[kind]) as MappedField[]) {
        const whole = named.filter((name) => name.whole === field);
        const candidates = whole.length > 0 ? whole : named.filter((name) => name.begins === field);
        if (candidates.length === 1) mapping[field] = { column: candidates[0]!.column, header: candidates[0]!.header };
    }
    return mapping;
}

/** An earlier mapping onto other headers: each field whose old header is here exactly once. */
export function carryOver(mapping: DatasetMapping, headers: readonly string[]): DatasetMapping {
    const here = headers.map(normaliseHeader);
    const carried: DatasetMapping = {};
    for (const [field, { header }] of Object.entries(mapping) as [MappedField, { header: string }][]) {
        const wanted = normaliseHeader(header);
        const at = here.indexOf(wanted);
        if (wanted !== '' && at !== -1 && here.lastIndexOf(wanted) === at) carried[field] = { column: at + 1, header: headerText(headers[at]!) };
    }
    return carried;
}

/** `first`, and what `then` has for the fields and the columns it leaves free. */
export function fillIn(first: DatasetMapping, then: DatasetMapping): DatasetMapping {
    const filled = { ...first };
    const taken = new Set(Object.values(first).map(({ column }) => column));
    for (const [field, column] of Object.entries(then) as [MappedField, { column: number; header: string }][]) {
        if (!filled[field] && !taken.has(column.column)) filled[field] = column;
    }
    return filled;
}

const MONEY_FIELDS: readonly MappedField[] = ['unitPrice', 'amount', 'unitCost', 'costAmount'];

/** What was sold is with or without VAT; what it cost is always without. */
const VAT_FIELDS: readonly MappedField[] = ['unitPrice', 'amount'];

type VatBasis = 'EXCLUDED' | 'INCLUDED';
/** `ALL` and `TRY` are currencies too, so a code in small letters counts only where it is no word. */
const currenciesIn = (header: string) =>
    header.split(/[^\p{L}€$£]+/u).flatMap((word) => (/^[a-z]{3}$/i.test(word) && word !== word.toUpperCase() && !/^(?:eur|bgn|usd|gbp|ron|chf)$/i.test(word) ? [] : (currencyWritten(word) ?? [])));
/** What a header says of VAT. */
export function vatIn(header: string): VatBasis | null {
    const words = ` ${header.toLowerCase().replace(/[^\p{L}]+/gu, ' ')} `;
    if (/ (?:без ддс|excl(?:uding)? vat|net|without vat|ex vat) /.test(words)) return 'EXCLUDED';
    return / (?:с ддс|вкл(?:ючен[оа]?)? ддс|incl(?:uding)? vat|gross|with vat) /.test(words) ? 'INCLUDED' : null;
}

/** The currency and the VAT basis the money headers name, where they all name one. */
export function moneyHints(mapping: DatasetMapping): { currency: string | null; vatBasis: VatBasis | null } {
    const headersOf = (fields: readonly MappedField[]) => fields.flatMap((field) => mapping[field]?.header ?? []);
    const only = <T>(found: T[]): T | null => (new Set(found).size === 1 ? found[0]! : null);
    return { currency: only(headersOf(MONEY_FIELDS).flatMap(currenciesIn)), vatBasis: only(headersOf(VAT_FIELDS).flatMap((header) => vatIn(header) ?? [])) };
}

/** The money fields whose own header names another currency than the one stated, or VAT the other way. */
export function headersAgainst(mapping: DatasetMapping, { currency, vatBasis }: { currency: string | null; vatBasis: VatBasis | null }): { currency: MappedField[]; vatBasis: MappedField[] } {
    const headerOf = (field: MappedField) => mapping[field]?.header ?? '';
    return {
        currency: currency === null ? [] : MONEY_FIELDS.filter((field) => currenciesIn(headerOf(field)).length > 0 && !currenciesIn(headerOf(field)).includes(currency)),
        vatBasis: vatBasis === null ? [] : VAT_FIELDS.filter((field) => (vatIn(headerOf(field)) ?? vatBasis) !== vatBasis),
    };
}
