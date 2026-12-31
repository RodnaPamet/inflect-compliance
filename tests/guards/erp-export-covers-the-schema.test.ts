/**
 * ERP's owner export (#6956): every table and every column of ERP is either in the export or
 * named, with the reason, in `src/lib/erp/export/left-out.ts`; a record that a page of ERP
 * shows only with a restricted key is in a kind that asks for that key; and no cursor is too
 * long for the door that takes it. How the shapes are held against the schema is in
 * `tests/helpers/export-coverage.ts`.
 */
import * as fs from 'node:fs';

import { SORTS } from '@/app-layer/usecases/erp/owner-export';
import { COLUMNS_LEFT_OUT, COLUMNS_LEFT_OUT_EVERYWHERE, MODELS_LEFT_OUT } from '@/lib/erp/export/left-out';
import * as shapes from '@/lib/erp/export/shapes';
import { ERP_EXPORT_KINDS, ERP_EXPORT_NEEDS } from '@/lib/modules/erp/exports';
import { ENCRYPTED_FIELDS } from '@/lib/security/encrypted-fields';

import { exportCoverage } from '../helpers/export-coverage';

const READER = 'src/app-layer/usecases/erp/owner-export.ts';

const coverage = exportCoverage({
    shapesFile: 'src/lib/erp/export/shapes.ts',
    shapes,
    own: (model) => model.name.startsWith('Erp'),
    leftOut: { models: MODELS_LEFT_OUT, columnsEverywhere: COLUMNS_LEFT_OUT_EVERYWHERE, columns: COLUMNS_LEFT_OUT },
});

/** Encrypted columns whose pages in ERP ask only for keys that an Owner's role carries. A new one is added once its page has been read. */
const SEALED_AND_OPEN: readonly string[] = [
    'sales: ErpSalesOrder.orderClosingNote',
    'purchasing: ErpBillOrderStatement.orderStatementNote',
    'tax: ErpTaxFilerProfile.taxFilerJson',
    'tax: ErpTaxPackageFile.taxFileBase64',
    'filings: ErpFilingPacketPart.filingPartBase64',
    'filings: ErpCitEntry.citExplanation',
    'filings: ErpSaftProfile.saftProfileJson',
    'filings: ErpSaftParty.saftPartyJson',
];

describe('ERP’s owner export against the schema', () => {
    it('finds the schema, the shapes and what they read', () => {
        expect(coverage.models.length).toBeGreaterThan(140);
        expect(coverage.roots.length).toBeGreaterThan(70);
        expect(coverage.exported.get('ErpJournalLine')!.size).toBeGreaterThan(5);
    });

    it('has every model of ERP in the export or left out with a reason, never both', () => {
        expect(coverage.modelFaults()).toEqual({ undecided: [], both: [], gone: [] });
        for (const reason of Object.values(MODELS_LEFT_OUT)) expect(reason.length).toBeGreaterThan(15);
    });

    it('has every column of an exported model in the export or left out with a reason, never both', () => {
        expect(coverage.columnFaults()).toEqual({ undecided: [], both: [], gone: [] });
    });

    it('exports no column that holds a secret, a token or a key of the store', () => {
        expect(coverage.columnsLike(/token|secret|credential|storageKey|pathKey|activationCode|seal$/i)).toEqual([]);
    });

    it('writes a date without a time as a date, and the two instants of that name as instants', () => {
        expect(coverage.dateFaults(shapes.DATE_ONLY, shapes.INSTANTS)).toEqual([]);
    });

    it('reads every shape, each sort of record once in its kind, with a cursor that fits', () => {
        const reader = fs.readFileSync(READER, 'utf8');
        expect(coverage.roots.map((r) => r.shape).filter((shape) => !reader.includes(`shapes.${shape}`))).toEqual([]);
        for (const kind of ERP_EXPORT_KINDS) {
            const records = SORTS[kind].map((s) => s.record);
            expect(records.length).toBeGreaterThan(0);
            expect(new Set(records).size).toBe(records.length);
            // `<record>:<id>`, a uuid at most, in the 64 characters the Platform admits.
            for (const record of records) expect(`${record}:${'x'.repeat(36)}`.length).toBeLessThanOrEqual(64);
        }
    });

    it('hands out no encrypted column of pay, health or a bank outside a kind that asks for its key', () => {
        // Which kinds read a model by one of its shapes, by the text of the reader.
        const reader = fs.readFileSync(READER, 'utf8').split('\n');
        const kindsOf = new Map<string, Set<string>>();
        let kind = '';
        for (const line of reader) {
            const opens = /^ {4}'?([a-z-]+)'?: \[/.exec(line);
            if (opens) kind = opens[1]!;
            if (kind === '') continue;
            for (const { shape, model } of coverage.roots) if (new RegExp(`shapes\\.${shape}\\b`).test(line)) kindsOf.set(model, (kindsOf.get(model) ?? new Set()).add(kind));
        }
        const open = [...kindsOf].flatMap(([model, kinds]) => {
            const sealed = (ENCRYPTED_FIELDS as Readonly<Record<string, readonly string[]>>)[model] ?? [];
            const read = sealed.filter((column) => coverage.exported.get(model)!.has(column));
            return read.length === 0 ? [] : [...kinds].filter((k) => !(k in ERP_EXPORT_NEEDS)).map((k) => `${k}: ${model}.${read.join(', ')}`);
        });
        expect(open).toEqual(SEALED_AND_OPEN);
    });
});
