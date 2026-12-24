/**
 * The lines of the annual financial statements under the National Accounting
 * Standards (НСС), as Inflect lays them out (Inflect Business P18.3).
 *
 * An account names its line in `ErpAccount.statementLine`. Only a LEAF takes
 * an account; a TOTAL is always added up. `BS.A` and `BS.B` are the non-current
 * and current assets, `BS.C` equity, `BS.D` provisions, `BS.E` liabilities,
 * `PL` the income statement and `CF` the cash flow. `OB` codes are off the
 * balance sheet and appear in no statement.
 *
 * STATUS: NOT_REVIEWED. The grouping follows the statement forms of the НСС,
 * but no accountant has checked the lines, their wording or their order, nor
 * the split of liabilities by maturity, which is not made here. A set records
 * the version it was laid out by, so a corrected catalogue is a new version
 * and never moves an earlier set.
 */
export const STATEMENT_CATALOGUE_VERSION = 'inflect-nas-statements/1';
export const STATEMENT_CATALOGUE_STATUS = 'NOT_REVIEWED';
/** Statements are presented in thousands of the year's currency. */
export const STATEMENT_UNIT_MINOR = 100000;

export type StatementKind = 'BALANCE_SHEET' | 'INCOME_STATEMENT' | 'CASH_FLOW';

export interface StatementLabel { readonly bg: string; readonly en: string }

export interface CatalogueLine {
    readonly code: string;
    readonly statement: StatementKind;
    /** The total it adds up to; null at the top. */
    readonly parent: string | null;
    readonly kind: 'LEAF' | 'TOTAL';
    /** The side of the ledger that increases a leaf. */
    readonly side: 'DEBIT' | 'CREDIT';
    /** Whether it adds to its parent or is taken from it. */
    readonly weight: 1 | -1;
    readonly label: StatementLabel;
}

type Row = readonly [code: string, parent: string | null, kind: 'LEAF' | 'TOTAL', side: 'DEBIT' | 'CREDIT', bg: string, en: string, weight?: -1];

const BALANCE: readonly Row[] = [
    ['BS.S', 'BS.ASSETS', 'LEAF', 'DEBIT', 'Записан, но невнесен капитал', 'Subscribed capital not paid in'],
    ['BS.A', 'BS.ASSETS', 'TOTAL', 'DEBIT', 'Нетекущи (дълготрайни) активи', 'Non-current assets'],
    ['BS.A.I', 'BS.A', 'TOTAL', 'DEBIT', 'Нематериални активи', 'Intangible assets'],
    ['BS.A.I.1', 'BS.A.I', 'LEAF', 'DEBIT', 'Продукти от развойна дейност', 'Development products'],
    ['BS.A.I.2', 'BS.A.I', 'LEAF', 'DEBIT', 'Концесии, патенти, лицензии, програмни продукти и други права', 'Concessions, patents, licences, software and similar rights'],
    ['BS.A.I.3', 'BS.A.I', 'LEAF', 'DEBIT', 'Търговска репутация', 'Goodwill'],
    ['BS.A.I.4', 'BS.A.I', 'LEAF', 'DEBIT', 'Аванси и нематериални активи в процес на изграждане', 'Advances and intangible assets in progress'],
    ['BS.A.II', 'BS.A', 'TOTAL', 'DEBIT', 'Дълготрайни материални активи', 'Tangible fixed assets'],
    ['BS.A.II.1', 'BS.A.II', 'LEAF', 'DEBIT', 'Земи и сгради', 'Land and buildings'],
    ['BS.A.II.2', 'BS.A.II', 'LEAF', 'DEBIT', 'Машини, производствено оборудване и апаратура', 'Plant, machinery and equipment'],
    ['BS.A.II.3', 'BS.A.II', 'LEAF', 'DEBIT', 'Съоръжения и други', 'Fixtures and other tangible assets'],
    ['BS.A.II.4', 'BS.A.II', 'LEAF', 'DEBIT', 'Аванси и дълготрайни материални активи в процес на изграждане', 'Advances and tangible assets under construction'],
    ['BS.A.III', 'BS.A', 'LEAF', 'DEBIT', 'Дългосрочни финансови активи', 'Long-term financial assets'],
    ['BS.A.IV', 'BS.A', 'LEAF', 'DEBIT', 'Отсрочени данъци', 'Deferred tax assets'],
    ['BS.B', 'BS.ASSETS', 'TOTAL', 'DEBIT', 'Текущи (краткотрайни) активи', 'Current assets'],
    ['BS.B.I', 'BS.B', 'TOTAL', 'DEBIT', 'Материални запаси', 'Inventories'],
    ['BS.B.I.1', 'BS.B.I', 'LEAF', 'DEBIT', 'Суровини и материали', 'Raw materials and consumables'],
    ['BS.B.I.2', 'BS.B.I', 'LEAF', 'DEBIT', 'Незавършено производство', 'Work in progress'],
    ['BS.B.I.3', 'BS.B.I', 'LEAF', 'DEBIT', 'Продукция и стоки', 'Finished products and goods for resale'],
    ['BS.B.I.4', 'BS.B.I', 'LEAF', 'DEBIT', 'Предоставени аванси', 'Advances paid'],
    ['BS.B.II', 'BS.B', 'TOTAL', 'DEBIT', 'Вземания', 'Receivables'],
    ['BS.B.II.1', 'BS.B.II', 'LEAF', 'DEBIT', 'Вземания от клиенти и доставчици', 'Trade receivables'],
    ['BS.B.II.2', 'BS.B.II', 'LEAF', 'DEBIT', 'Вземания от предприятия от група', 'Receivables from group companies'],
    ['BS.B.II.3', 'BS.B.II', 'LEAF', 'DEBIT', 'Вземания от асоциирани и смесени предприятия', 'Receivables from associates and joint ventures'],
    ['BS.B.II.4', 'BS.B.II', 'LEAF', 'DEBIT', 'Други вземания', 'Other receivables'],
    ['BS.B.III', 'BS.B', 'LEAF', 'DEBIT', 'Инвестиции', 'Current investments'],
    ['BS.B.IV', 'BS.B', 'TOTAL', 'DEBIT', 'Парични средства', 'Cash'],
    ['BS.B.IV.1', 'BS.B.IV', 'LEAF', 'DEBIT', 'Парични средства в брой', 'Cash in hand'],
    ['BS.B.IV.2', 'BS.B.IV', 'LEAF', 'DEBIT', 'Парични средства в безсрочни сметки (депозити)', 'Cash at bank'],
    ['BS.X', 'BS.ASSETS', 'LEAF', 'DEBIT', 'Разходи за бъдещи периоди', 'Prepaid expenses'],
    ['BS.ASSETS', null, 'TOTAL', 'DEBIT', 'Сума на актива', 'Total assets'],
    ['BS.C', 'BS.FUNDING', 'TOTAL', 'CREDIT', 'Собствен капитал', 'Equity'],
    ['BS.C.I', 'BS.C', 'LEAF', 'CREDIT', 'Записан капитал', 'Subscribed capital'],
    ['BS.C.II', 'BS.C', 'LEAF', 'CREDIT', 'Премии от емисии', 'Share premium'],
    ['BS.C.III', 'BS.C', 'LEAF', 'CREDIT', 'Резерв от последващи оценки', 'Revaluation reserve'],
    ['BS.C.IV', 'BS.C', 'LEAF', 'CREDIT', 'Резерви', 'Reserves'],
    ['BS.C.V', 'BS.C', 'LEAF', 'CREDIT', 'Натрупана печалба (загуба) от минали години', 'Profit or loss brought forward'],
    ['BS.C.VI', 'BS.C', 'LEAF', 'CREDIT', 'Текуща печалба (загуба)', 'Profit or loss for the year'],
    ['BS.D', 'BS.FUNDING', 'TOTAL', 'CREDIT', 'Провизии и сходни задължения', 'Provisions'],
    ['BS.D.1', 'BS.D', 'LEAF', 'CREDIT', 'Провизии за пенсии и други подобни задължения', 'Provisions for pensions and similar obligations'],
    ['BS.D.2', 'BS.D', 'LEAF', 'CREDIT', 'Провизии за данъци', 'Provisions for taxes'],
    ['BS.D.3', 'BS.D', 'LEAF', 'CREDIT', 'Други провизии и сходни задължения', 'Other provisions'],
    ['BS.E', 'BS.FUNDING', 'TOTAL', 'CREDIT', 'Задължения', 'Liabilities'],
    ['BS.E.1', 'BS.E', 'LEAF', 'CREDIT', 'Облигационни заеми', 'Bonds'],
    ['BS.E.2', 'BS.E', 'LEAF', 'CREDIT', 'Задължения към финансови предприятия', 'Liabilities to financial institutions'],
    ['BS.E.3', 'BS.E', 'LEAF', 'CREDIT', 'Получени аванси', 'Advances received'],
    ['BS.E.4', 'BS.E', 'LEAF', 'CREDIT', 'Задължения към доставчици', 'Trade payables'],
    ['BS.E.5', 'BS.E', 'LEAF', 'CREDIT', 'Задължения по полици', 'Bills of exchange payable'],
    ['BS.E.6', 'BS.E', 'LEAF', 'CREDIT', 'Задължения към предприятия от група', 'Liabilities to group companies'],
    ['BS.E.7', 'BS.E', 'LEAF', 'CREDIT', 'Задължения към асоциирани и смесени предприятия', 'Liabilities to associates and joint ventures'],
    ['BS.E.8', 'BS.E', 'TOTAL', 'CREDIT', 'Други задължения', 'Other liabilities'],
    ['BS.E.8.1', 'BS.E.8', 'LEAF', 'CREDIT', 'Към персонала', 'To personnel'],
    ['BS.E.8.2', 'BS.E.8', 'LEAF', 'CREDIT', 'Осигурителни задължения', 'Social security'],
    ['BS.E.8.3', 'BS.E.8', 'LEAF', 'CREDIT', 'Данъчни задължения', 'Taxes'],
    ['BS.E.8.4', 'BS.E.8', 'LEAF', 'CREDIT', 'Други', 'Other'],
    ['BS.F', 'BS.FUNDING', 'LEAF', 'CREDIT', 'Финансирания и приходи за бъдещи периоди', 'Grants and deferred income'],
    ['BS.FUNDING', null, 'TOTAL', 'CREDIT', 'Сума на пасива', 'Total equity and liabilities'],
];

const INCOME: readonly Row[] = [
    ['PL.1', 'PL.INCOME', 'LEAF', 'CREDIT', 'Нетни приходи от продажби', 'Net sales revenue'],
    ['PL.2', 'PL.INCOME', 'LEAF', 'CREDIT', 'Увеличение (намаление) на запасите от продукция и незавършено производство', 'Change in finished products and work in progress'],
    ['PL.3', 'PL.INCOME', 'LEAF', 'CREDIT', 'Разходи за придобиване на активи по стопански начин', 'Own work capitalised'],
    ['PL.4', 'PL.INCOME', 'LEAF', 'CREDIT', 'Други приходи', 'Other operating income'],
    ['PL.5', 'PL.INCOME', 'LEAF', 'CREDIT', 'Финансови приходи', 'Financial income'],
    ['PL.INCOME', 'PL.PRETAX', 'TOTAL', 'CREDIT', 'Общо приходи', 'Total income'],
    ['PL.10', 'PL.EXPENSE', 'LEAF', 'DEBIT', 'Разходи за суровини и материали', 'Raw materials and consumables used'],
    ['PL.11', 'PL.EXPENSE', 'LEAF', 'DEBIT', 'Разходи за външни услуги', 'External services'],
    ['PL.12', 'PL.EXPENSE', 'LEAF', 'DEBIT', 'Разходи за възнаграждения', 'Wages and salaries'],
    ['PL.13', 'PL.EXPENSE', 'LEAF', 'DEBIT', 'Разходи за осигуровки', 'Social security costs'],
    ['PL.14', 'PL.EXPENSE', 'LEAF', 'DEBIT', 'Разходи за амортизация и обезценка', 'Depreciation and impairment'],
    ['PL.15', 'PL.EXPENSE', 'LEAF', 'DEBIT', 'Други разходи, включително балансова стойност на продадени активи', 'Other expenses, carrying amount of assets sold included'],
    ['PL.16', 'PL.EXPENSE', 'LEAF', 'DEBIT', 'Финансови разходи', 'Financial expenses'],
    ['PL.EXPENSE', 'PL.PRETAX', 'TOTAL', 'DEBIT', 'Общо разходи', 'Total expenses', -1],
    ['PL.PRETAX', 'PL.RESULT', 'TOTAL', 'CREDIT', 'Печалба (загуба) преди данъци', 'Profit or loss before tax'],
    ['PL.17', 'PL.RESULT', 'LEAF', 'DEBIT', 'Разходи за данъци от печалбата', 'Income tax expense', -1],
    ['PL.18', 'PL.RESULT', 'LEAF', 'DEBIT', 'Други данъци, алтернативни на корпоративния данък', 'Other taxes in place of corporate income tax', -1],
    ['PL.RESULT', null, 'TOTAL', 'CREDIT', 'Печалба (загуба) за годината', 'Profit or loss for the year'],
];

const CASH: readonly Row[] = [
    ['CF.A', 'CF.NET', 'TOTAL', 'DEBIT', 'Парични потоци от основна дейност', 'Cash flows from operating activities'],
    ['CF.A.1', 'CF.A', 'LEAF', 'DEBIT', 'Свързани с търговски контрагенти', 'Trade counterparties'],
    ['CF.A.2', 'CF.A', 'LEAF', 'DEBIT', 'Свързани с краткосрочни финансови активи', 'Short-term financial assets'],
    ['CF.A.3', 'CF.A', 'LEAF', 'DEBIT', 'Свързани с трудови възнаграждения', 'Employee remuneration'],
    ['CF.A.4', 'CF.A', 'LEAF', 'DEBIT', 'Свързани с лихви, комисиони, дивиденти и други подобни', 'Interest, commissions, dividends and similar'],
    ['CF.A.5', 'CF.A', 'LEAF', 'DEBIT', 'Положителни и отрицателни валутни курсови разлики', 'Exchange differences'],
    ['CF.A.6', 'CF.A', 'LEAF', 'DEBIT', 'Платени и възстановени данъци върху печалбата', 'Income taxes paid and refunded'],
    ['CF.A.7', 'CF.A', 'LEAF', 'DEBIT', 'Плащания при разпределения на печалби', 'Profit distributions'],
    ['CF.A.8', 'CF.A', 'LEAF', 'DEBIT', 'Други парични потоци от основна дейност', 'Other operating cash flows'],
    ['CF.B', 'CF.NET', 'TOTAL', 'DEBIT', 'Парични потоци от инвестиционна дейност', 'Cash flows from investing activities'],
    ['CF.B.1', 'CF.B', 'LEAF', 'DEBIT', 'Свързани с дълготрайни активи', 'Fixed assets'],
    ['CF.B.2', 'CF.B', 'LEAF', 'DEBIT', 'Свързани с финансови активи', 'Financial assets'],
    ['CF.B.3', 'CF.B', 'LEAF', 'DEBIT', 'Други парични потоци от инвестиционна дейност', 'Other investing cash flows'],
    ['CF.C', 'CF.NET', 'TOTAL', 'DEBIT', 'Парични потоци от финансова дейност', 'Cash flows from financing activities'],
    ['CF.C.1', 'CF.C', 'LEAF', 'DEBIT', 'Свързани с емитиране и обратно придобиване на ценни книжа', 'Securities issued and bought back'],
    ['CF.C.2', 'CF.C', 'LEAF', 'DEBIT', 'Свързани с допълнителни вноски и връщането им на собствениците', "Owners' contributions and their return"],
    ['CF.C.3', 'CF.C', 'LEAF', 'DEBIT', 'Свързани с получени или предоставени заеми', 'Loans received and granted'],
    ['CF.C.4', 'CF.C', 'LEAF', 'DEBIT', 'Плащания на задължения по лизингови договори', 'Lease payments'],
    ['CF.C.5', 'CF.C', 'LEAF', 'DEBIT', 'Други парични потоци от финансова дейност', 'Other financing cash flows'],
    ['CF.NET', 'CF.CLOSING', 'TOTAL', 'DEBIT', 'Изменение на паричните средства през периода', 'Net change in cash'],
    ['CF.OPENING', 'CF.CLOSING', 'LEAF', 'DEBIT', 'Парични средства в началото на периода', 'Cash at the start of the period'],
    ['CF.CLOSING', null, 'TOTAL', 'DEBIT', 'Парични средства в края на периода', 'Cash at the end of the period'],
];

function lines(statement: StatementKind, rows: readonly Row[]): CatalogueLine[] {
    return rows.map(([code, parent, kind, side, bg, en, weight]) => ({ code, statement, parent, kind, side, weight: weight ?? 1, label: { bg, en } }));
}

/** Every line, statement by statement, in the order it is presented. */
export const STATEMENT_LINES: readonly CatalogueLine[] = [
    ...lines('BALANCE_SHEET', BALANCE), ...lines('INCOME_STATEMENT', INCOME), ...lines('CASH_FLOW', CASH),
];

const BY_CODE = new Map(STATEMENT_LINES.map((l) => [l.code, l]));

export function statementLineOf(code: string): CatalogueLine | null {
    return BY_CODE.get(code) ?? null;
}

export function linesOfStatement(statement: StatementKind): readonly CatalogueLine[] {
    return STATEMENT_LINES.filter((l) => l.statement === statement);
}

export const EQUITY_COLUMNS = ['BS.C.I', 'BS.C.II', 'BS.C.III', 'BS.C.IV', 'BS.C.V', 'BS.C.VI'] as const;
export type EquityColumn = (typeof EQUITY_COLUMNS)[number];
export const CASH_FLOW_LINES: readonly string[] = CASH.filter((r) => r[2] === 'LEAF' && r[0] !== 'CF.OPENING').map((r) => r[0]);

/** The rows of the statement of changes in equity. */
export const EQUITY_ROWS = [
    { code: 'OPENING', label: { bg: 'Салдо в началото на отчетния период', en: 'Balance at the start of the period' } },
    { code: 'RESULT', label: { bg: 'Финансов резултат за текущия период', en: 'Profit or loss for the period' } },
    { code: 'INCREASES', label: { bg: 'Други увеличения', en: 'Other increases' } },
    { code: 'DECREASES', label: { bg: 'Други намаления', en: 'Other decreases' } },
    { code: 'CLOSING', label: { bg: 'Салдо в края на отчетния период', en: 'Balance at the end of the period' } },
] as const;
export type EquityRowCode = (typeof EQUITY_ROWS)[number]['code'];

/** What the notes must cover. Inflect lists them; a person writes them. */
export const STATEMENT_NOTES: readonly { readonly code: string; readonly label: StatementLabel }[] = [
    { code: 'NOTE.1', label: { bg: 'Счетоводна база и счетоводна политика', en: 'Basis of preparation and accounting policies' } },
    { code: 'NOTE.2', label: { bg: 'Дълготрайни активи и амортизации', en: 'Fixed assets and depreciation' } },
    { code: 'NOTE.3', label: { bg: 'Вземания и задължения по срочност', en: 'Receivables and liabilities by maturity' } },
    { code: 'NOTE.4', label: { bg: 'Собствен капитал и разпределение на печалбата', en: 'Equity and distribution of profit' } },
    { code: 'NOTE.5', label: { bg: 'Приходи и разходи с необичаен размер', en: 'Income and expenses of exceptional size' } },
    { code: 'NOTE.6', label: { bg: 'Персонал', en: 'Personnel' } },
    { code: 'NOTE.7', label: { bg: 'Условни задължения и свързани лица', en: 'Contingent liabilities and related parties' } },
    { code: 'NOTE.8', label: { bg: 'Събития след края на отчетния период', en: 'Events after the reporting period' } },
    { code: 'NOTE.9', label: { bg: 'Преизчисляване на сравнителната информация в евро', en: 'Conversion of comparative figures into euro' } },
];

/** Longest prefix first: where an account's cash movements go by default. */
const CASH_FLOW_DEFAULTS: readonly (readonly [prefix: string, line: string])[] = [
    ['BS.A.III', 'CF.B.2'], ['BS.A.IV', 'CF.A.8'], ['BS.A', 'CF.B.1'],
    ['BS.B.II.2', 'CF.C.3'], ['BS.B.II.3', 'CF.C.3'], ['BS.B.II.4', 'CF.A.8'], ['BS.B.III', 'CF.A.2'], ['BS.B', 'CF.A.1'],
    ['BS.S', 'CF.C.2'], ['BS.C.V', 'CF.A.7'], ['BS.C.VI', 'CF.A.7'], ['BS.C', 'CF.C.2'],
    ['BS.E.1', 'CF.C.1'], ['BS.E.2', 'CF.C.3'], ['BS.E.6', 'CF.C.3'], ['BS.E.7', 'CF.C.3'],
    ['BS.E.8.1', 'CF.A.3'], ['BS.E.8.2', 'CF.A.3'], ['BS.E.8', 'CF.A.8'], ['BS.E', 'CF.A.1'],
    ['PL.12', 'CF.A.3'], ['PL.13', 'CF.A.3'], ['PL.5', 'CF.A.4'], ['PL.16', 'CF.A.4'], ['PL.17', 'CF.A.6'], ['PL.18', 'CF.A.8'], ['PL.4', 'CF.A.8'],
    ['PL.15', 'CF.A.8'], ['PL', 'CF.A.1'],
];

/** The cash-flow line an account's statement line leads to, unless a mapping says otherwise. */
export function defaultCashFlowLine(statementLine: string | null): string {
    if (statementLine === null) return 'CF.A.8';
    const hit = CASH_FLOW_DEFAULTS.find(([prefix]) => statementLine === prefix || statementLine.startsWith(`${prefix}.`));
    return hit ? hit[1] : 'CF.A.8';
}

export function isCashLine(statementLine: string | null): boolean {
    return statementLine !== null && statementLine.startsWith('BS.B.IV.');
}

export type AccountPlacement =
    | { readonly at: 'LINE'; readonly line: CatalogueLine }
    | { readonly at: 'OFF_BALANCE' }
    | { readonly at: 'UNMAPPED'; readonly why: 'NO_LINE' | 'UNKNOWN_LINE' | 'LINE_IS_A_TOTAL' };

/** Where the catalogue puts an account, or why it cannot. */
export function placementOf(statementLine: string | null): AccountPlacement {
    if (statementLine === null || statementLine === '') return { at: 'UNMAPPED', why: 'NO_LINE' };
    if (statementLine.startsWith('OB.')) return { at: 'OFF_BALANCE' };
    const line = BY_CODE.get(statementLine);
    // Cash-flow lines come from movements: no account's balance sits on one.
    if (!line || line.statement === 'CASH_FLOW') return { at: 'UNMAPPED', why: 'UNKNOWN_LINE' };
    if (line.kind === 'TOTAL') return { at: 'UNMAPPED', why: 'LINE_IS_A_TOTAL' };
    return { at: 'LINE', line };
}
