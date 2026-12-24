/**
 * The closed lists and words of the fixed-asset screens (Inflect Business
 * P18). The browser keeps its own copy of the server's lists, so each is held
 * equal to the server's here, and every value and every key the screens ask
 * for has a sentence in English and in Bulgarian.
 */
import * as fs from 'fs';
import * as path from 'path';
import { codeOf, declarationOf } from '../helpers/source-blocks';
import { repoRelativeFiles } from '../helpers/repo-files';
import {
    ASSET_CHANGE_KINDS,
    ASSET_CHANGE_NEEDS,
    ASSET_CLASS_NEEDS,
    ASSET_FORM_NEEDS,
    assetClassChangeBody,
    assetDraftBody,
    blankComponent,
    CLASS_ACCOUNT_FIELDS,
    percentOf,
    sharesBody,
    type AssetForm,
} from '@/lib/erp/assets/forms-ui';
import {
    ASSET_CHANGE_STATUSES,
    ASSET_CLOSE_REASONS,
    ASSET_REFUSALS,
    ASSET_SOURCES,
    ASSET_STATUSES,
    ASSET_VIEWS,
    assetRefusalKey,
    closedReasonKey,
    DEPRECIATION_STATUSES,
    movementLines,
    postedMonths,
    type AssetChargeRow,
    type RollForwardLine,
} from '@/lib/erp/assets/register-ui';
import { FIXED_ASSET_EVENT_KINDS } from '@/lib/erp/assets/events';
import { ASSET_ACCOUNT_FIELDS } from '@/lib/erp/assets/register';
import { TAX_ASSET_CATEGORIES } from '@/lib/erp/assets/tax-ruleset';
import en from '../../messages/en.json';
import bg from '../../messages/bg.json';

const ROOT = path.resolve(__dirname, '../..');
const read = (rel: string) => codeOf(fs.readFileSync(path.join(ROOT, rel), 'utf-8'));
const USECASES = 'src/app-layer/usecases/erp/assets';
const strings = (text: string) => [...text.matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]);
const serverList = (file: string, name: string) => strings(declarationOf(read(`${USECASES}/${file}`), name));

type Tree = { [key: string]: string | Tree };
const words = { en: en.modules.erp.assetRegister as Tree, bg: bg.modules.erp.assetRegister as Tree };
function flat(tree: Tree, at = ''): Map<string, string> {
    return new Map(Object.entries(tree).flatMap(([k, v]) => (typeof v === 'string' ? [[at + k, v] as const] : [...flat(v, `${at}${k}.`)])));
}
const [EN, BG] = [flat(words.en), flat(words.bg)];

describe('the lists the browser keeps', () => {
    it("are the server's", () => {
        const pairs: Array<[readonly string[], readonly string[]]> = [
            [ASSET_STATUSES, serverList('reads.ts', 'ASSET_STATUSES')],
            [ASSET_SOURCES, serverList('sources.ts', 'ASSET_SOURCE_KINDS')],
            [DEPRECIATION_STATUSES, serverList('depreciation.ts', 'DEPRECIATION_RUN_STATUSES')],
            [ASSET_CLOSE_REASONS, serverList('support.ts', 'ASSET_CLOSED_CODES')],
            [ASSET_CHANGE_KINDS, FIXED_ASSET_EVENT_KINDS],
            [CLASS_ACCOUNT_FIELDS, ASSET_ACCOUNT_FIELDS],
        ];
        for (const [mine, server] of pairs) {
            expect(server.length).toBeGreaterThan(0);
            expect([...mine].sort()).toEqual([...server].sort());
        }
    });

    it('name every refusal the usecases can give', () => {
        const files = repoRelativeFiles().filter((f) => f.startsWith(`${USECASES}/`) && f.endsWith('.ts'));
        expect(files.length).toBeGreaterThan(5);
        const given = new Set(files.flatMap((f) => [...read(f).matchAll(/reason: '(ERP_[A-Z_]+)'/g)].map((m) => m[1])));
        const planned = strings(/export type EventRefusal =([^;]*);/.exec(read('src/lib/erp/assets/events.ts'))?.[1] ?? '');
        expect(planned.length).toBeGreaterThan(0);
        for (const code of planned) given.add(`ERP_ASSET_${code}`);
        expect(given.size).toBeGreaterThan(40);
        expect([...given].filter((code) => assetRefusalKey(code) === 'generic')).toEqual([]);
    });

    it('fall back to a general sentence for a value of a later build', () => {
        expect(assetRefusalKey('ERP_ASSET_FROM_THE_FUTURE')).toBe('generic');
        expect(assetRefusalKey(null)).toBe('generic');
        expect(closedReasonKey('FROM_THE_FUTURE')).toBe('generic');
    });
});

describe('the words', () => {
    it('are the same keys, with the same figures in them, in both languages', () => {
        const figures = (text: string) => [...new Set([...text.matchAll(/\{(\w+)[,}]/g)].map((m) => m[1]))].sort();
        expect([...BG.keys()].sort()).toEqual([...EN.keys()].sort());
        for (const [key, text] of EN) {
            expect({ key, figures: figures(BG.get(key) ?? '') }).toEqual({ key, figures: figures(text) });
            expect(text + (BG.get(key) ?? '')).not.toMatch(/\u2014/);
        }
    });

    it('cover every value of every list', () => {
        const lists: Array<[string, readonly string[]]> = [
            ['status', ASSET_STATUSES], ['statusHint', ASSET_STATUSES.filter((s) => s !== 'ACTIVE')], ['runStatus', DEPRECIATION_STATUSES], ['changeStatus', ASSET_CHANGE_STATUSES],
            ['changeKind', ASSET_CHANGE_KINDS], ['changeHint', ASSET_CHANGE_KINDS], ['source.kind', ASSET_SOURCES], ['source.hint', ASSET_SOURCES],
            ['reason', [...ASSET_CLOSE_REASONS, 'SOURCE_CHANGED', 'generic']], ['refusal', [...ASSET_REFUSALS, 'generic']], ['taxCategory', TAX_ASSET_CATEGORIES],
            ['account', CLASS_ACCOUNT_FIELDS], ['view', ASSET_VIEWS], ['purpose', ['BOOK', 'TAX']], ['need', ASSET_FORM_NEEDS], ['changes.need', ASSET_CHANGE_NEEDS],
            ['classes.need', ASSET_CLASS_NEEDS],
        ];
        const missing = lists.flatMap(([at, values]) => values.map((v) => `${at}.${v}`)).filter((key) => !EN.get(key) || !BG.get(key));
        expect(missing).toEqual([]);
    });

    it('cover every key the screens spell out', () => {
        const files = repoRelativeFiles().filter((f) => f.includes('/(app)/erp/assets/') && /\.tsx?$/.test(f));
        const keys = new Set(files.flatMap((f) => [...read(f).matchAll(/erp\.assetRegister\.([\w.]*\w)(?=['`])/g)].map((m) => m[1])));
        expect(keys.size).toBeGreaterThan(100);
        expect([...keys].filter((key) => !EN.has(key) && ![...EN.keys()].some((k) => k.startsWith(`${key}.`)))).toEqual([]);
    });
});

const FORM: AssetForm = {
    label: 'Press', classId: 'c1', sourceKind: 'SUPPLIER_BILL', billId: 'b', journalId: '', accountCode: '', openingPeriod: '', reference: 'INV-1', acquiredOn: '2026-01-10',
    inServiceOn: '2026-01-12', components: [{ ...blankComponent(), cost: '1 200,50' }], shares: [],
};

describe('what the forms send', () => {
    it('reads a comma and spaces, and leaves out what the class decides', () => {
        expect(assetDraftBody(FORM, 'II', 'cmd')).toMatchObject({ ok: true, body: { commandId: 'cmd', components: [{ label: 'Press', cost: '1200.50' }] } });
    });

    it('names the first thing missing, and the line it is on', () => {
        const broken = (patch: Partial<AssetForm>, category: 'II' | 'VI' = 'II') => assetDraftBody({ ...FORM, ...patch }, category, 'cmd');
        expect(broken({ billId: '' })).toEqual({ ok: false, missing: 'billId' });
        expect(broken({ inServiceOn: '2026-01-09' })).toEqual({ ok: false, missing: 'datesOrder' });
        expect(broken({ sourceKind: 'OPENING', openingPeriod: '2026-01' })).toEqual({ ok: false, missing: 'openingOrder' });
        expect(broken({ components: [{ ...blankComponent(), cost: '10', residual: '11' }] })).toEqual({ ok: false, missing: 'aboveCost', line: 1 });
        expect(broken({ components: [{ ...blankComponent(), cost: '10', taxRate: '31' }] })).toEqual({ ok: false, missing: 'taxRateCap', line: 1 });
        expect(broken({}, 'VI')).toEqual({ ok: false, missing: 'taxRateRequired', line: 1 });
    });

    it('takes no rows of shares as nobody in particular, and any rows only when they make 100%', () => {
        expect(sharesBody([])).toEqual({ ok: true, body: [] });
        const rows = (...percents: string[]) => percents.map((percent) => ({ costCenter: 'CC1', department: '', percent }));
        expect(sharesBody(rows('33.33', '66.67'))).toMatchObject({ ok: true, body: [{ shareBp: 3333 }, { shareBp: 6667 }] });
        expect(sharesBody(rows('50', '49.99'))).toEqual({ ok: false, missing: 'sharesTotal' });
        expect(percentOf('33.333')).toBeNull();
    });

    it('changes a class only where it differs', () => {
        const accounts = { costAccount: '204', accumulatedAccount: '2414', expenseAccount: '603', impairmentAccount: '608', gainAccount: '709', lossAccount: '609' };
        const current = { code: 'M', label: 'Machines', usefulLifeMonths: 60, taxCategory: 'II', version: 3, ...accounts };
        const form = { ...current, usefulLifeMonths: '60' };
        expect(assetClassChangeBody(form, current)).toEqual({ ok: false, missing: 'nothing' });
        expect(assetClassChangeBody({ ...form, label: 'Mills' }, current)).toEqual({ ok: true, body: { expectedVersion: 3, label: 'Mills' } });
        expect(assetClassChangeBody({ ...form, accumulatedAccount: '204' }, current)).toEqual({ ok: false, missing: 'sameAccount' });
    });
});

describe('the figures the pages add up', () => {
    it('make every line of the movements close', () => {
        const row = (over: Record<string, string>) =>
            ({
                costAccount: '204', accumulatedAccount: '2414', openingCostMinor: '1000', additionsMinor: '500', disposalsMinor: '300', closingCostMinor: '1200', openingAccumulatedMinor: '400',
                broughtInMinor: '50', chargedMinor: '100', impairedMinor: '20', releasedMinor: '200', closingAccumulatedMinor: '370', ...over,
            }) as unknown as RollForwardLine;
        const lines = movementLines([row({}), row({ costAccount: '206', accumulatedAccount: '2416' })]);
        expect(lines).toHaveLength(7);
        for (const l of lines) {
            const moved = [l.openingMinor, l.addedMinor, l.chargedMinor, l.impairedMinor, l.disposedMinor].reduce((n, v) => n + Number(v ?? 0), 0);
            expect({ id: l.id, closing: moved }).toEqual({ id: l.id, closing: Number(l.closingMinor) });
        }
        expect(lines[0].chargedMinor).toBeNull();
        expect(movementLines([])).toEqual([]);
    });

    it('hold back a month the page may have cut in half', () => {
        const charge = (periodCode: string, purpose: string, componentNo = 1) =>
            ({ id: `${periodCode}${purpose}${componentNo}`, periodCode, purpose, componentNo, amountMinor: '10', cumulativeMinor: '10', journalId: null }) as unknown as AssetChargeRow;
        const charges = [charge('2026-03', 'BOOK'), charge('2026-03', 'TAX'), charge('2026-03', 'BOOK', 2), charge('2026-02', 'TAX')];
        expect(postedMonths(charges, 1, true).map((m) => m.periodCode)).toEqual(['2026-03']);
        const all = postedMonths(charges, 1, false);
        expect(all.map((m) => [m.periodCode, m.bookMinor, m.taxMinor])).toEqual([['2026-03', '10', '10'], ['2026-02', null, '10']]);
    });
});
