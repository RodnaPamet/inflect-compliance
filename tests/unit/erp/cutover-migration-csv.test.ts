/** P27.1: a former system's records as a CSV file, read in the browser before anything is sent. */
import { MIGRATION_KINDS, readMigrationContent, type MigrationKind } from '@/lib/erp/cutover/migration';
import {
    MIGRATION_CSV_COLUMNS, MIGRATION_CSV_MAX_BYTES, asksDecimalSign, decimalText, migrationChunks, migrationTemplateCsv, readMigrationCsv, type MigrationCsvColumn, type MigrationCsvResult,
} from '@/lib/erp/cutover/migration-csv';

const bytes = (text: string) => new TextEncoder().encode(text);
const read = (kind: MigrationKind, text: string, decimalSign: ',' | '.' = '.') => readMigrationCsv(kind, bytes(text), { decimalSign });
const rowsOf = (r: MigrationCsvResult) => {
    if (!r.ok) throw new Error(JSON.stringify(r));
    return r.rows;
};
const problemsOf = (r: MigrationCsvResult) => (!r.ok && r.reason === 'LINES' ? r.problems.map((p) => `${p.line} ${p.column} ${p.problem}`) : [`not lines: ${JSON.stringify(r)}`]);

/** A value each column takes, written the way a file has it. */
const SAMPLE: Record<string, string> = {
    'CUSTOMERS.countryCode': 'BG', currency: 'EUR', accountCode: '411', paymentTermsDays: '30', quantityDecimals: '2', openingDays: '12', periodCode: '2025-11',
    sku: 'BOLT-1', 'components.lifeMonths': '60',
};
function sample(c: MigrationCsvColumn): string {
    if (c.key.endsWith('countryCode')) return 'BG';
    if (SAMPLE[c.key]) return SAMPLE[c.key];
    switch (c.read) {
        case 'amount': return '10.50';
        case 'quantity': return '3';
        case 'percent': return '20';
        case 'int': return '1';
        case 'day': return '2025-12-31';
        case 'month': return '2025-12';
        case 'flag': return 'yes';
        case 'choice': return Object.keys(c.choices ?? {})[0];
        default: return 'X1';
    }
}
const fileOf = (kind: MigrationKind, leave?: MigrationCsvColumn, language: 'en' | 'bg' = 'en'): string => {
    const columns = MIGRATION_CSV_COLUMNS[kind];
    const quoted = (t: string) => (/[",;]/.test(t) ? `"${t}"` : t);
    return `${columns.map((c) => quoted(c[language])).join(',')}\n${columns.map((c) => (c === leave ? '' : sample(c))).join(',')}\n`;
};

describe('the columns of each kind are the contract\'s', () => {
    it.each(MIGRATION_KINDS)('%s: a full line is a row the server takes', (kind) => {
        for (const language of ['en', 'bg'] as const) {
            const [row] = rowsOf(read(kind, fileOf(kind, undefined, language)));
            expect(readMigrationContent(kind, row.content)).toHaveProperty('content');
        }
    });

    it.each(MIGRATION_KINDS)('%s: a column is needed exactly when a line without it is wrong', (kind) => {
        for (const c of MIGRATION_CSV_COLUMNS[kind]) {
            // Half of a registration is not one: a number needs its day, and a day its number.
            if (/^(VAT|COMPANY)\.(registrationNumber|validFrom)$/.test(c.key)) continue;
            const r = read(kind, fileOf(kind, c));
            expect([c.key, r.ok]).toEqual([c.key, !c.needed]);
            if (!r.ok) expect(problemsOf(r)).toEqual([`2 ${c.key} MISSING`]);
        }
    });

    it('has headings that tell its columns apart in both languages, and no separator in the cells of a template', () => {
        for (const kind of MIGRATION_KINDS) {
            for (const language of ['en', 'bg'] as const) {
                const heads = MIGRATION_CSV_COLUMNS[kind].map((c) => c[language].toLowerCase());
                expect(new Set(heads).size).toBe(heads.length);
                const template = migrationTemplateCsv(kind, language);
                expect(template.charCodeAt(0)).toBe(0xfeff);
                // The template itself is read, and says only that it holds no records.
                expect(read(kind, template)).toEqual({ ok: false, reason: 'EMPTY' });
            }
            // Both languages may be told apart by one reader.
            const words = new Map<string, string>();
            for (const c of MIGRATION_CSV_COLUMNS[kind]) for (const w of new Set([c.en.toLowerCase(), c.bg.toLowerCase()])) {
                expect(words.has(w)).toBe(false);
                words.set(w, c.key);
            }
        }
        expect(asksDecimalSign('CUSTOMERS')).toBe(false);
        expect(asksDecimalSign('ITEMS')).toBe(true);
    });
});

describe('a file as spreadsheets write it', () => {
    const BALANCES = 'Record number;Account;Side;Amount\n';

    it('reads a semicolon file with a comma for the cents, a byte order mark and Windows line ends', () => {
        const rows = rowsOf(read('OPENING_BALANCES', `\uFEFFНомер на записа;Сметка;Страна;Сума\r\nB1;411;Дебит;1 234,50\r\nB2;"101";кредит;1.234,5\r\n\r\n`, ','));
        expect(rows).toEqual([
            { sourceId: 'B1', content: { accountCode: '411', side: 'DEBIT', amount: '1234.50' } },
            { sourceId: 'B2', content: { accountCode: '101', side: 'CREDIT', amount: '1234.5' } },
        ]);
    });

    it('keeps separators, quotes and line breaks inside quotes, and counts the lines they take', () => {
        const file = 'Record number,Name,Country\nK1,"Smith, ""Sons"" & Co",BG\nK2,"Two\nlines",BG\nK3,Third,Bulgaria\n';
        expect(problemsOf(read('CUSTOMERS', file))).toEqual(['5 countryCode TOO_LONG']);
        expect(rowsOf(read('CUSTOMERS', file.replace('Bulgaria', 'BG')))[0].content.legalName).toBe('Smith, "Sons" & Co');
    });

    it('takes a day both ways, and no day the calendar has not', () => {
        const file = (day: string) => `Record number,Employment number,Days of leave left,As of\nL1,7,12,${day}\n`;
        expect(rowsOf(read('LEAVE_BALANCES', file('31.12.2025')))[0].content.asOf).toBe('2025-12-31');
        expect(rowsOf(read('LEAVE_BALANCES', file('2025-12-31')))[0].content.asOf).toBe('2025-12-31');
        for (const bad of ['31.02.2025', '12/31/2025', '1.1.2025', '2025-13-01']) expect(problemsOf(read('LEAVE_BALANCES', file(bad)))).toEqual(['2 asOf UNREADABLE']);
    });

    it('never reads a figure under another sign than the person stated', () => {
        expect(problemsOf(read('OPENING_BALANCES', `${BALANCES}B1;411;Debit;1234,50\n`, '.'))).toEqual(['2 amount UNREADABLE']);
        expect(problemsOf(read('OPENING_BALANCES', `${BALANCES}B1;411;Debit;1234.50\n`, ','))).toEqual(['2 amount UNREADABLE']);
        expect(decimalText('12,50', ',')).toBe('12.50');
        expect(decimalText('1,234,567.89', '.')).toBe('1234567.89');
        expect(decimalText("1'234.00", '.')).toBe('1234.00');
        expect(decimalText('1.234', ',')).toBe('1234');
        expect(decimalText('-0,00', ',')).toBe('0.00');
        expect(decimalText('007.10', '.')).toBe('7.10');
        for (const bad of ['12.34.56', '1.23,4', '1,2.3', 'EUR 5', '1e3', '', '5-', '1,234.5,0']) expect([bad, decimalText(bad, ',')]).toEqual([bad, null]);
    });

    it('takes no more places than a cent, and drops only zeros', () => {
        expect(rowsOf(read('OPENING_BALANCES', `${BALANCES}B1;411;Debit;10.5000\n`))[0].content.amount).toBe('10.50');
        expect(problemsOf(read('OPENING_BALANCES', `${BALANCES}B1;411;Debit;10.505\n`))).toEqual(['2 amount UNREADABLE']);
    });

    it('reads a rate as people write it', () => {
        const file = (rate: string) => `Record number;Item code;Item name;Unit code;Unit name;Decimal places;Price;VAT rate, %\nI1;A;Bolt;PCS;Piece;0;2.00;${rate}\n`;
        expect(rowsOf(read('ITEMS', file('20')))[0].content.vatRateBp).toBe(2_000);
        expect(rowsOf(read('ITEMS', file('9.5%')))[0].content.vatRateBp).toBe(950);
        expect(problemsOf(read('ITEMS', file('-9')))).toEqual(['2 vatRateBp UNREADABLE']);
        expect(problemsOf(read('ITEMS', file('120')))).toEqual(['2 vatRateBp UNREADABLE']);
    });
});

describe('records of more than one cell group', () => {
    it('gives a firm its numbers, of its own country unless the file says another', () => {
        const file = 'Record number,Name,Country,VAT number,VAT number since,Company number,Company number country,Company number since\n'
            + 'K1,One,BG,BG123456789,2020-01-01,123456789,,2019-05-01\nK2,Two,DE,,,HRB 5,AT,2019-05-01\nK3,Three,BG,BG1,,,,\n';
        const r = read('CUSTOMERS', file);
        expect(problemsOf(r)).toEqual(['4 VAT.validFrom MISSING']);
        const rows = rowsOf(read('CUSTOMERS', file.replace('BG1,,,,', ',,,,')));
        expect(rows[0].content.registrations).toEqual([
            { registrationKind: 'VAT', countryCode: 'BG', registrationNumber: 'BG123456789', validFrom: '2020-01-01' },
            { registrationKind: 'COMPANY', countryCode: 'BG', registrationNumber: '123456789', validFrom: '2019-05-01' },
        ]);
        expect(rows[1].content.registrations).toEqual([{ registrationKind: 'COMPANY', countryCode: 'AT', registrationNumber: 'HRB 5', validFrom: '2019-05-01' }]);
        expect(rows[2].content).not.toHaveProperty('registrations');
    });

    it('makes one asset of the lines that name it, and points at the line of the wrong part', () => {
        const head = 'Record number,Asset name,Asset class,Purchase document,Bought on,In use since,Part,Cost,Life in months\n';
        const a = 'A1,Van,VEHICLE,F-1,2020-01-01,2020-02-01';
        const rows = rowsOf(read('ASSETS', `${head}${a},Body,100.00,60\n${a},Engine,50.00,36\nA2,Desk,FURN,F-2,2021-01-01,2021-01-01,Desk,10.00,24\n`));
        expect(rows).toHaveLength(2);
        expect(rows[0].content).toMatchObject({ label: 'Van', components: [{ label: 'Body', cost: '100.00', lifeMonths: 60 }, { label: 'Engine', cost: '50.00', lifeMonths: 36 }] });
        // Repeating the asset's own cells is not asked for, but they may not differ.
        expect(rowsOf(read('ASSETS', `${head}${a},Body,100.00,60\nA1,,,,,,Engine,50.00,36\n`))[0].content.components).toHaveLength(2);
        expect(problemsOf(read('ASSETS', `${head}${a},Body,100.00,60\nA1,Truck,,,,,Engine,0,36\n`))).toEqual(['3 label DIFFERS', '3 components.cost UNREADABLE']);
        expect(problemsOf(read('ASSETS', `${head}${a},Body,100.00,60\nA2,Desk,FURN,F-2,2021-01-01,2021-01-01,Desk,10.00,24\n${a},Engine,50.00,36\n`))).toEqual(['4 sourceId TWICE']);
    });
});

describe('a wrong file', () => {
    it('is refused whole, with the line and the column of every wrong cell', () => {
        const r = read('OPENING_BALANCES', 'Record number,Account,Side,Amount\nB1,411,Debit,10\n,101,Left,x\nB1,abc,Credit,0\nB3,101,Credit,5,extra\n');
        expect(problemsOf(r)).toEqual([
            '3 side UNREADABLE', '3 amount UNREADABLE', '3 sourceId MISSING', '4 sourceId TWICE', '4 accountCode UNREADABLE', '4 amount UNREADABLE', '5 null EXTRA_CELLS',
        ]);
        expect(r).toMatchObject({ ok: false, reason: 'LINES', count: 7 });
    });

    it('says what is wrong with its headings', () => {
        expect(read('OPENING_BALANCES', 'Record number,Account,Side,Amount,Colour\nB1,411,Debit,1,red\n')).toEqual({ ok: false, reason: 'HEADINGS_UNKNOWN', headings: ['Colour'] });
        expect(read('OPENING_BALANCES', 'Record number,Account,Side\nB1,411,Debit\n')).toEqual({ ok: false, reason: 'HEADINGS_MISSING', columns: ['amount'] });
        expect(read('OPENING_BALANCES', 'Record number,Account,Side,Amount,Сума\nB1,411,Debit,1,1\n')).toEqual({ ok: false, reason: 'HEADINGS_TWICE', headings: ['Сума'] });
    });

    it('is not read when it is not text we know, is empty, too large or never closes a quote', () => {
        expect(readMigrationCsv('CUSTOMERS', new Uint8Array([0xc8, 0xec, 0xe5]), { decimalSign: '.' })).toEqual({ ok: false, reason: 'NOT_UTF8' });
        expect(readMigrationCsv('CUSTOMERS', new Uint8Array([0x41, 0, 0x42, 0]), { decimalSign: '.' })).toEqual({ ok: false, reason: 'NOT_UTF8' });
        expect(read('CUSTOMERS', ' \n')).toEqual({ ok: false, reason: 'EMPTY' });
        expect(read('CUSTOMERS', 'Record number,Name,Country\n"K1,One,BG\n')).toEqual({ ok: false, reason: 'QUOTE_OPEN' });
        expect(readMigrationCsv('CUSTOMERS', new Uint8Array(MIGRATION_CSV_MAX_BYTES + 1), { decimalSign: '.' })).toEqual({ ok: false, reason: 'TOO_LARGE' });
        const many = `Record number,Name,Country\n${Array.from({ length: 20_001 }, (_, i) => `K${i},N,BG`).join('\n')}`;
        expect(read('CUSTOMERS', many)).toEqual({ ok: false, reason: 'TOO_MANY' });
    });

    it('counts every wrong cell and keeps the first two hundred', () => {
        const r = read('CUSTOMERS', `Record number,Name,Country\n${Array.from({ length: 300 }, (_, i) => `K${i},N,`).join('\n')}`);
        expect(r).toMatchObject({ reason: 'LINES', count: 300 });
        expect(problemsOf(r)).toHaveLength(200);
    });
});

describe('sending', () => {
    const rows = Array.from({ length: 1_200 }, (_, i) => ({ sourceId: `K${i + 1}`, content: {} }));
    const shape = (from: { firstLine: number; there: number }) => migrationChunks(rows, from).map((c) => `${c.fromLine}+${c.rows.length}`);

    it('goes 500 rows at a time, and a repeat cuts the file where the rows already there end', () => {
        expect(shape({ firstLine: 1, there: 0 })).toEqual(['1+500', '501+500', '1001+200']);
        expect(shape({ firstLine: 1, there: 1_000 })).toEqual(['1+500', '501+500', '1001+200']);
        expect(shape({ firstLine: 1, there: 300 })).toEqual(['1+300', '301+500', '801+400']);
        expect(shape({ firstLine: 301, there: 300 })).toEqual(['301+500', '801+500', '1301+200']);
        expect(migrationChunks([], { firstLine: 1, there: 0 })).toEqual([]);
    });
});
