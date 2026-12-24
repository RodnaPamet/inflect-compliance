/**
 * The pure half of the screens that bring records over (Inflect Business
 * P27.1): every closed code has a sentence in both languages, the lists the
 * browser holds are the server's, and what a set waits for next is read from
 * its parts and never guessed.
 */
import { readFileSync } from 'node:fs';
import { ErpMigrationRowListQuery } from '@/app-layer/schemas/erp/migration.schemas';
import { MIGRATION_CURRENCIES, MIGRATION_KINDS, MIGRATION_WITHDRAW_CODES, SET_ASIDE_CODES, type MigrationManifest } from '@/lib/erp/cutover/migration';
import { MIGRATION_CSV_COLUMNS } from '@/lib/erp/cutover/migration-csv';
import {
    MIGRATION_CELL_PROBLEMS,
    MIGRATION_CSV_REASONS,
    MIGRATION_DIFFERENCES,
    MIGRATION_FINDING_AMOUNTS,
    MIGRATION_FINDINGS,
    MIGRATION_NEXT,
    MIGRATION_OUTCOMES,
    MIGRATION_PACK_STATUSES,
    MIGRATION_PLACES,
    MIGRATION_REFUSALS,
    MIGRATION_ROW_STATUSES,
    MIGRATION_STANDING_VARIANT,
    MIGRATION_TOTALS,
    migrationFindingAmounts,
    migrationMoney,
    migrationNext,
    migrationOutcomeKey,
    migrationPlace,
    migrationRowSummary,
    migrationRowsPath,
    migrationStamp,
    migrationStanding,
    migrationTotals,
    type MigrationPackWire,
    type MigrationPartWire,
} from '@/lib/erp/cutover/migration-ui';
import en from '../../../messages/en.json';
import bg from '../../../messages/bg.json';
import { repoRelativeFiles } from '../../helpers/repo-files';

type Tree = { [key: string]: string | Tree };
const EN = en.modules.erp.migration as unknown as Tree;
const BG = bg.modules.erp.migration as unknown as Tree;
const group = (tree: Tree, path: string): Tree => path.split('.').reduce<Tree>((o, k) => o[k] as Tree, tree);
const leaves = (tree: Tree, at = ''): Array<[string, string]> => Object.entries(tree).flatMap(([k, v]) => (typeof v === 'string' ? [[`${at}${k}`, v] as [string, string]] : leaves(v, `${at}${k}.`)));

const part = (over: Partial<MigrationPartWire> = {}): MigrationPartWire => ({
    id: 'p1', rowKind: 'CUSTOMERS', partStatus: 'STAGED', rowCount: 3, loadedThrough: 0, targetId: null, version: 1, waiting: 3, loaded: 0, held: 0, setAside: 0, ...over,
}) as MigrationPartWire;
const pack = (packStatus: MigrationPackWire['packStatus'], parts: MigrationPartWire[], can: Partial<MigrationPackWire['can']> = {}, acceptNeedsAnother = false) =>
    ({ packStatus, parts, version: 4, acceptNeedsAnother, can: { sign: false, accept: false, loadKinds: [], ...can } }) as unknown as MigrationPackWire;

describe('every code is a sentence in both languages', () => {
    it.each<[string, readonly string[]]>([
        ['kind', MIGRATION_KINDS],
        ['packStatus', MIGRATION_PACK_STATUSES],
        ['rowStatus', MIGRATION_ROW_STATUSES],
        ['standing', Object.keys(MIGRATION_STANDING_VARIANT)],
        ['next', MIGRATION_NEXT],
        ['total', MIGRATION_TOTALS],
        ['finding', [...Object.keys(MIGRATION_FINDINGS), 'generic']],
        ['figure', [...MIGRATION_FINDING_AMOUNTS, 'account']],
        ['outcome', [...MIGRATION_OUTCOMES, 'generic']],
        ['setAsideCode', SET_ASIDE_CODES],
        ['withdrawCode', MIGRATION_WITHDRAW_CODES],
        ['difference', [...Object.keys(MIGRATION_DIFFERENCES), 'generic']],
        ['place', MIGRATION_PLACES],
        ['refusal', [...MIGRATION_REFUSALS, 'generic']],
        ['csv', [...MIGRATION_CSV_REASONS, 'shownOf']],
        ['cell', [...MIGRATION_CELL_PROBLEMS, 'at', 'atLine']],
        ['create.currencyName', MIGRATION_CURRENCIES],
        ['reading.state', ['NONE', 'MATCHES', 'DIFFERS', 'ALL_SET_ASIDE']],
    ])('%s', (path, codes) => {
        expect(Object.keys(group(EN, path)).sort()).toEqual([...codes].sort());
        expect(Object.keys(group(BG, path)).sort()).toEqual([...codes].sort());
    });

    it('takes the same values in both, and says none of them as a code', () => {
        const names = (text: string) => [...new Set(text.match(/\{\w+/g) ?? [])].sort();
        const english = new Map(leaves(EN));
        const bulgarian = new Map(leaves(BG));
        expect([...bulgarian.keys()].sort()).toEqual([...english.keys()].sort());
        for (const [key, text] of english) {
            expect([key, names(bulgarian.get(key) ?? '')]).toEqual([key, names(text)]);
            for (const said of [text, bulgarian.get(key) ?? '']) {
                expect([key, said]).not.toEqual([key, expect.stringMatching(/ERP_|[A-Z]{3,}_|—|–/)]);
            }
        }
    });

    it('has a sentence for every refusal and every reason a record is held for that the server can give', () => {
        const known = new Set<string>([...MIGRATION_REFUSALS, ...MIGRATION_OUTCOMES, ...Object.keys(MIGRATION_FINDINGS)]);
        const files = repoRelativeFiles().filter((f) => f.startsWith('src/app-layer/usecases/erp/cutover/migration-'));
        expect(files.length).toBeGreaterThan(8);
        const given = files.flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/(?:reason: |heldFor\(row, |code: )'(ERP_[A-Z_]+)'/g)].map((m) => m[1]));
        expect(given.length).toBeGreaterThan(20);
        expect([...new Set(given)].filter((code) => !known.has(code))).toEqual([]);
    });
});

it('holds the server list of row states', () => {
    expect(ErpMigrationRowListQuery.shape.rowStatus.unwrap().options).toEqual([...MIGRATION_ROW_STATUSES]);
});

describe('where a kind stands', () => {
    it.each<[string, Partial<MigrationPartWire> | null, MigrationPackWire['packStatus'], string]>([
        ['nothing uploaded', null, 'STAGING', 'NONE'],
        ['an emptied part', { rowCount: 0 }, 'STAGING', 'NONE'],
        ['uploaded, not signed', {}, 'STAGING', 'UPLOADED'],
        ['signed', {}, 'SIGNED', 'TO_BRING'],
        ['part of the way', { partStatus: 'LOADING', waiting: 1, held: 1, loaded: 1 }, 'SIGNED', 'TO_BRING'],
        ['only held records left', { partStatus: 'LOADING', waiting: 0, held: 1, loaded: 2 }, 'SIGNED', 'HELD'],
        ['customers over', { partStatus: 'LOADED', waiting: 0, loaded: 3 }, 'SIGNED', 'IN_ERP'],
        ['assets wait for approval', { rowKind: 'ASSETS', partStatus: 'LOADED', waiting: 0, loaded: 3 }, 'SIGNED', 'APPROVAL'],
        ['assets approved', { rowKind: 'ASSETS', partStatus: 'APPROVED', waiting: 0, loaded: 3 }, 'SIGNED', 'IN_ERP'],
        ['the opening entry waits', { rowKind: 'OPENING_BALANCES', targetId: 'j1' }, 'SIGNED', 'APPROVAL'],
        ['withdrawn', { partStatus: 'WITHDRAWN' }, 'WITHDRAWN', 'WITHDRAWN'],
    ])('%s', (_what, over, status, want) => {
        expect(migrationStanding(over ? part(over) : undefined, status)).toBe(want);
    });
});

describe('what a set waits for next', () => {
    const over = part({ partStatus: 'LOADED', waiting: 0, loaded: 3 });
    it.each<[MigrationPackWire, string]>([
        [pack('STAGING', []), 'UPLOAD'],
        [pack('STAGING', [part()], { sign: true }), 'SIGN'],
        [pack('STAGING', [part()]), 'SIGNER'],
        [pack('SIGNED', [part()], { loadKinds: ['CUSTOMERS'] }), 'LOAD'],
        [pack('SIGNED', [part()]), 'LOADER'],
        [pack('SIGNED', [part({ partStatus: 'LOADING', waiting: 0, held: 1 }), over]), 'HELD'],
        [pack('SIGNED', [over, part({ rowKind: 'ASSETS', partStatus: 'LOADED' })]), 'APPROVAL'],
        [pack('SIGNED', [over], {}, true), 'ANOTHER'],
        [pack('SIGNED', [over], { accept: true }), 'ACCEPT'],
        [pack('SIGNED', [over]), 'ACCEPTER'],
        [pack('ACCEPTED', [over]), 'ACCEPTED'],
        [pack('WITHDRAWN', [over]), 'WITHDRAWN'],
    ])('case %#', (set, want) => {
        expect(migrationNext(set)).toBe(want);
    });
});

describe('figures', () => {
    it('gives each total the currency it is in, and payroll none', () => {
        const of = (controls: MigrationManifest['parts'][number]['controls']) => migrationTotals({ rowKind: 'BANK_CUTOFFS', rowCount: 1, controls } as unknown as MigrationManifest['parts'][number], 'BGN');
        expect(of({ byCurrency: { EUR: '10.00', USD: '5.00' }, entryCount: 2 } as never)).toEqual([
            { label: 'bank', name: 'EUR', value: '10.00', currency: 'EUR' },
            { label: 'bank', name: 'USD', value: '5.00', currency: 'USD' },
            { label: 'entryCount', name: null, value: '2', currency: null },
        ]);
        expect(of({ debit: '1.00', balances: { '411': '1.00' }, unheardOf: '9' } as never)).toEqual([
            { label: 'debit', name: null, value: '1.00', currency: 'BGN' },
            { label: 'account', name: '411', value: '1.00', currency: 'BGN' },
        ]);
    });

    it('says zero, and a figure of a finding in its own currency', () => {
        expect(migrationMoney('0.00', 'EUR', 'en')).toBe('€0.00');
        expect(migrationFindingAmounts({ code: 'X', amounts: { debit: '1.00', euroOpening: '0.51', '411-1': '3.00' } }, 'BGN')).toEqual([
            { label: 'debit', account: null, value: '1.00', currency: 'BGN' },
            { label: 'euroOpening', account: null, value: '0.51', currency: 'EUR' },
            { label: null, account: '411-1', value: '3.00', currency: 'BGN' },
        ]);
    });

    it('names a record by what a person knows it by, and nothing when it is withheld', () => {
        expect(migrationRowSummary('CUSTOMERS', { legalName: 'Alfa' }, 'BGN')).toEqual({ name: 'Alfa', amount: null, currency: 'BGN', side: null });
        expect(migrationRowSummary('OPENING_BALANCES', { accountCode: '411', side: 'DEBIT', amount: '5.00' }, 'BGN')).toEqual({ name: '411', amount: '5.00', currency: 'BGN', side: 'DEBIT' });
        expect(migrationRowSummary('BANK_CUTOFFS', { identifier: 'X', currency: 'USD', statementBalance: '7.00' }, 'BGN')).toMatchObject({ amount: '7.00', currency: 'USD' });
        expect(migrationRowSummary('PAYROLL_YTD', null, 'BGN')).toBeNull();
    });

    it('names only fields the file itself has', () => {
        // A heading renamed in the contract would leave a record nameless on screen.
        for (const kind of MIGRATION_KINDS) {
            const content = Object.fromEntries(MIGRATION_CSV_COLUMNS[kind].map((c) => [c.key, 'x']));
            expect([kind, migrationRowSummary(kind, content, 'BGN')?.name]).not.toEqual([kind, '']);
        }
    });
});

it('words what a difference is about, never an id', () => {
    expect(migrationPlace('line 12')).toEqual({ place: 'line', name: '12' });
    expect(migrationPlace('411')).toEqual({ place: 'account', name: '411' });
    expect(migrationPlace('w1|i1|')).toEqual({ place: 'stock', name: '' });
    expect(migrationPlace('ErpJournal')).toEqual({ place: 'opening', name: '' });
    expect(migrationPlace(undefined)).toBeNull();
    expect(migrationOutcomeKey('ERP_SOMETHING_ELSE')).toBe('generic');
});

it('reads the lists again when any part moved, though the set itself did not', () => {
    const before = migrationStamp(pack('SIGNED', [part()]));
    expect(migrationStamp(pack('SIGNED', [part({ waiting: 2, loaded: 1 })]))).not.toBe(before);
    expect(migrationStamp(pack('SIGNED', [part()]))).toBe(before);
});

it('leaves a filter that is not set out of the address', () => {
    expect(migrationRowsPath('p 1', { rowKind: 'ITEMS' })).not.toContain('rowStatus');
    expect(migrationRowsPath('p 1', { rowKind: 'ITEMS', rowStatus: 'HELD', afterLine: 50 })).toContain('rowStatus=HELD');
});
