/**
 * The rows of the national statistics' activity report for 2026 that come out
 * of a year's accounts: the balance sheet and the income statement of form
 * 2026-НФ2, by the survey's own codes (Inflect Business P35.1).
 *
 * The codes and how they nest are the form's. The words are Inflect's own and
 * shorter than the form's, because a person types the figures into the
 * agency's system by code. STATUS: NOT_REVIEWED, no accountant has checked
 * which statement line each code takes.
 *
 * Rows only an entity under IFRS fills are left out: Inflect prepares
 * statements under the national standards alone.
 */
export const ACTIVITY_FORM_STATUS = 'NOT_REVIEWED';

export type ActivitySection = 'ASSETS' | 'FUNDING' | 'EXPENSES' | 'INCOME';

/** How a row is filled. */
export type ActivityRule =
    /** The year's statements, one or more lines added together. */
    | { readonly by: 'LINES'; readonly lines: readonly string[] }
    /** Other rows added together. */
    | { readonly by: 'SUM'; readonly of: readonly string[] }
    /** A share of `splits` a person states. Every share of one row adds up to it. */
    | { readonly by: 'SHARE'; readonly splits: string }
    /** An "of which" under `within` a person states. */
    | { readonly by: 'WITHIN'; readonly within: string }
    /** What is due within a year: `total` less the row due later. */
    | { readonly by: 'REST'; readonly total: string; readonly less: string }
    /** Read from the statements by a rule of its own (`worksheet.ts`). */
    | { readonly by: 'RESULT'; readonly figure: ActivityResultFigure };

export type ActivityResultFigure =
    | 'STOCK_DECREASE' | 'STOCK_INCREASE' | 'PROFIT_BEFORE_TAX' | 'LOSS_BEFORE_TAX' | 'NET_PROFIT' | 'NET_LOSS' | 'YEAR_RESULT' | 'INTERIM_DISTRIBUTED';

export interface ActivityRow {
    readonly code: string;
    readonly section: ActivitySection;
    readonly parent: string | null;
    readonly label: { readonly bg: string; readonly en: string };
    readonly rule: ActivityRule;
    /** A figure that may be below zero, such as a loss brought forward. */
    readonly signed: boolean;
}

type Row = readonly [code: string, parent: string | null, bg: string, en: string, rule: ActivityRule, signed?: true];

const lines = (...of: string[]): ActivityRule => ({ by: 'LINES', lines: of });
const sum = (...of: string[]): ActivityRule => ({ by: 'SUM', of });
const share = (splits: string): ActivityRule => ({ by: 'SHARE', splits });
const within = (code: string): ActivityRule => ({ by: 'WITHIN', within: code });
const result = (figure: ActivityResultFigure): ActivityRule => ({ by: 'RESULT', figure });

const LATER_BG = 'над 1 година';
const LATER_EN = 'due after one year';
const receivable = (code: string, line: string, bg: string, en: string): Row[] => [
    [code, '03200', bg, en, lines(line)], [`${code.slice(0, 4)}1`, code, `в т.ч. ${LATER_BG}`, `of which ${LATER_EN}`, within(code)],
];
/** A liability with its two maturities: `…1` within a year, `…2` later. */
const liability = (code: string, parent: string, line: string, bg: string, en: string): Row[] => {
    const soon = `${code.slice(0, 4)}1`;
    const later = `${code.slice(0, 4)}2`;
    return [
        [code, parent, bg, en, lines(line)],
        [soon, code, 'до 1 година', 'due within one year', { by: 'REST', total: code, less: later }],
        [later, code, LATER_BG, LATER_EN, within(code)],
    ];
};

const ASSETS: readonly Row[] = [
    ['01000', null, 'Записан, но невнесен капитал', 'Subscribed capital not paid in', lines('BS.S')],
    ['02000', null, 'Нетекущи активи', 'Non-current assets', sum('02100', '02200', '02300', '02400')],
    ['02100', '02000', 'Нематериални активи', 'Intangible assets', sum('02110', '02120', '02130', '02140')],
    ['02110', '02100', 'Продукти от развойна дейност', 'Development products', lines('BS.A.I.1')],
    ['02120', '02100', 'Концесии, патенти, лицензии, софтуер', 'Concessions, patents, licences, software', lines('BS.A.I.2')],
    ['02130', '02100', 'Търговска репутация', 'Goodwill', lines('BS.A.I.3')],
    ['02140', '02100', 'Аванси и активи в процес на изграждане', 'Advances and assets in progress', lines('BS.A.I.4')],
    ['02141', '02140', 'в т.ч. предоставени аванси', 'of which advances paid', within('02140')],
    ['02200', '02000', 'Дълготрайни материални активи', 'Tangible fixed assets', sum('02210', '02220', '02230', '02240')],
    ['02210', '02200', 'Земи и сгради', 'Land and buildings', lines('BS.A.II.1')],
    ['02211', '02210', 'Земи', 'Land', share('02210')],
    ['02212', '02210', 'Сгради', 'Buildings', share('02210')],
    ['02220', '02200', 'Машини, оборудване и апаратура', 'Machinery and equipment', lines('BS.A.II.2')],
    ['02230', '02200', 'Съоръжения и други', 'Fixtures and other', lines('BS.A.II.3')],
    ['02240', '02200', 'Аванси и активи в процес на изграждане', 'Advances and assets under construction', lines('BS.A.II.4')],
    ['02241', '02240', 'в т.ч. предоставени аванси', 'of which advances paid', within('02240')],
    ['02300', '02000', 'Дългосрочни финансови активи', 'Long-term financial assets', lines('BS.A.III')],
    ['02310', '02300', 'Дялове в предприятия от група', 'Shares in group companies', share('02300')],
    ['02311', '02310', 'в т.ч. в нефинансови предприятия', 'of which in non-financial companies', within('02310')],
    ['02320', '02300', 'Заеми на предприятия от група', 'Loans to group companies', share('02300')],
    ['02330', '02300', 'Дялове в асоциирани и смесени предприятия', 'Shares in associates and joint ventures', share('02300')],
    ['02331', '02330', 'в т.ч. в нефинансови предприятия', 'of which in non-financial companies', within('02330')],
    ['02340', '02300', 'Заеми на асоциирани и смесени предприятия', 'Loans to associates and joint ventures', share('02300')],
    ['02350', '02300', 'Дългосрочни инвестиции', 'Long-term investments', share('02300')],
    ['02351', '02350', 'в т.ч. дългови ценни книжа', 'of which debt securities', within('02350')],
    ['02352', '02350', 'в т.ч. капиталови ценни книжа', 'of which equity securities', within('02350')],
    ['02353', '02350', 'в т.ч. инвестиционни имоти', 'of which investment property', within('02350')],
    ['02360', '02300', 'Други заеми', 'Other loans', share('02300')],
    ['02370', '02300', 'Изкупени собствени акции', 'Own shares bought back', share('02300')],
    ['02400', '02000', 'Отсрочени данъци', 'Deferred tax', lines('BS.A.IV')],
    ['03000', null, 'Текущи активи', 'Current assets', sum('03100', '03200', '03300', '03400')],
    ['03100', '03000', 'Материални запаси', 'Inventories', sum('03110', '03120', '03130', '03140')],
    ['03110', '03100', 'Суровини и материали', 'Raw materials and consumables', lines('BS.B.I.1')],
    ['03120', '03100', 'Незавършено производство', 'Work in progress', lines('BS.B.I.2')],
    ['03121', '03120', 'в т.ч. млади животни и животни за угояване', 'of which young and fattening livestock', within('03120')],
    ['03130', '03100', 'Продукция и стоки', 'Finished products and goods', lines('BS.B.I.3')],
    ['03131', '03130', 'Продукция', 'Finished products', share('03130')],
    ['03132', '03130', 'Стоки', 'Goods for resale', share('03130')],
    ['03140', '03100', 'Предоставени аванси', 'Advances paid', lines('BS.B.I.4')],
    ['03200', '03000', 'Вземания', 'Receivables', sum('03210', '03220', '03230', '03240')],
    ...receivable('03210', 'BS.B.II.1', 'От клиенти и доставчици', 'Trade receivables'),
    ...receivable('03220', 'BS.B.II.2', 'От предприятия от група', 'From group companies'),
    ...receivable('03230', 'BS.B.II.3', 'От асоциирани и смесени предприятия', 'From associates and joint ventures'),
    ...receivable('03240', 'BS.B.II.4', 'Други вземания', 'Other receivables'),
    ['03300', '03000', 'Инвестиции', 'Current investments', lines('BS.B.III')],
    ['03310', '03300', 'Дялове в предприятия от група', 'Shares in group companies', share('03300')],
    ['03320', '03300', 'Изкупени собствени акции', 'Own shares bought back', share('03300')],
    ['03330', '03300', 'Други инвестиции', 'Other investments', share('03300')],
    ['03331', '03330', 'в т.ч. дългови ценни книжа', 'of which debt securities', within('03330')],
    ['03332', '03330', 'в т.ч. капиталови ценни книжа', 'of which equity securities', within('03330')],
    ['03400', '03000', 'Парични средства', 'Cash', lines('BS.B.IV.1', 'BS.B.IV.2')],
    ['03410', '03400', 'В страната', 'In Bulgaria', sum('03411', '03412', '03413', '03414', '03415')],
    ['03411', '03410', 'В брой в евро', 'Cash in euro', share('03400')],
    ['03412', '03410', 'В брой във валута', 'Cash in another currency', share('03400')],
    ['03413', '03410', 'Разплащателни сметки', 'Current accounts', share('03400')],
    ['03414', '03410', 'Блокирани', 'Blocked', share('03400')],
    ['03415', '03410', 'Парични еквиваленти', 'Cash equivalents', share('03400')],
    ['03420', '03400', 'В чужбина', 'Abroad', sum('03421', '03422', '03423', '03424')],
    ['03421', '03420', 'В брой в евро', 'Cash in euro', share('03400')],
    ['03422', '03420', 'В брой във валута', 'Cash in another currency', share('03400')],
    ['03423', '03420', 'Разплащателни сметки', 'Current accounts', share('03400')],
    ['03424', '03420', 'Блокирани', 'Blocked', share('03400')],
    ['04000', null, 'Разходи за бъдещи периоди', 'Prepaid expenses', lines('BS.X')],
    ['04500', null, 'Сума на актива', 'Total assets', sum('01000', '02000', '03000', '04000')],
];

const FUNDING: readonly Row[] = [
    ['05000', null, 'Собствен капитал', 'Equity', sum('05100', '05200', '05300', '05400', '05500', '05700'), true],
    ['05100', '05000', 'Записан капитал', 'Subscribed capital', lines('BS.C.I')],
    ['05110', '05100', 'Акционерен капитал', 'Share capital of a joint-stock company', sum('05111', '05112')],
    ['05111', '05110', 'Котирани акции', 'Listed shares', share('05100')],
    ['05112', '05110', 'Некотирани акции', 'Unlisted shares', share('05100')],
    ['05120', '05100', 'Друг записан капитал (дялове)', 'Other registered capital (shares of a limited company)', share('05100')],
    ['05121', '05120', 'в т.ч. допълнителен капитал', 'of which additional capital', within('05120')],
    ['05200', '05000', 'Премии от емисии', 'Share premium', lines('BS.C.II')],
    ['05300', '05000', 'Резерв от последващи оценки', 'Revaluation reserve', lines('BS.C.III'), true],
    ['05310', '05300', 'в т.ч. от финансови инструменти', 'of which from financial instruments', within('05300'), true],
    ['05400', '05000', 'Резерви', 'Reserves', lines('BS.C.IV')],
    ['05410', '05400', 'Законови резерви', 'Statutory reserves', share('05400')],
    ['05420', '05400', 'Резерв за изкупени собствени акции', 'Reserve for own shares', share('05400')],
    ['05430', '05400', 'Резерв по учредителен акт', 'Reserve under the articles', share('05400')],
    ['05440', '05400', 'Други резерви', 'Other reserves', share('05400')],
    ['05441', '05440', 'в т.ч. допълнителни резерви', 'of which additional reserves', within('05440')],
    ['05500', '05000', 'Натрупана печалба (загуба) от минали години', 'Result brought forward', lines('BS.C.V'), true],
    ['05510', '05500', 'Неразпределена печалба', 'Retained profit', share('05500')],
    ['05520', '05500', 'Непокрита загуба (със знак минус)', 'Uncovered loss (below zero)', share('05500'), true],
    ['05700', '05000', 'Текуща печалба (загуба), общо', 'Result of the year, total', sum('05600', '05601'), true],
    ['05600', '05700', 'Текуща печалба (загуба)', 'Result of the year', result('YEAR_RESULT'), true],
    ['05601', '05700', 'Авансово разпределена печалба', 'Profit distributed in advance', result('INTERIM_DISTRIBUTED'), true],
    ['06000', null, 'Провизии и сходни задължения', 'Provisions', sum('06100', '06200', '06300')],
    ['06100', '06000', 'За пенсии и подобни', 'For pensions and similar', lines('BS.D.1')],
    ['06200', '06000', 'За данъци', 'For taxes', lines('BS.D.2')],
    ['06210', '06200', 'в т.ч. отсрочени данъци', 'of which deferred tax', within('06200')],
    ['06300', '06000', 'Други провизии', 'Other provisions', lines('BS.D.3')],
    ['07000', null, 'Задължения', 'Liabilities', sum('07100', '07200', '07300', '07400', '07500', '07600', '07700', '07800')],
    ['07001', '07000', 'до 1 година', 'due within one year', sum('07101', '07201', '07301', '07401', '07501', '07601', '07701', '07801')],
    ['07002', '07000', LATER_BG, LATER_EN, sum('07102', '07202', '07302', '07402', '07502', '07602', '07702', '07802')],
    ...liability('07100', '07000', 'BS.E.1', 'Облигационни заеми', 'Bonds'),
    ['07110', '07100', 'в т.ч. конвертируеми', 'of which convertible', within('07100')],
    ...liability('07200', '07000', 'BS.E.2', 'Към финансови предприятия', 'To financial institutions'),
    ...liability('07300', '07000', 'BS.E.3', 'Получени аванси', 'Advances received'),
    ...liability('07400', '07000', 'BS.E.4', 'Към доставчици', 'To suppliers'),
    ...liability('07500', '07000', 'BS.E.5', 'По полици', 'Bills of exchange'),
    ...liability('07600', '07000', 'BS.E.6', 'Към предприятия от група', 'To group companies'),
    ...liability('07700', '07000', 'BS.E.7', 'Към асоциирани и смесени предприятия', 'To associates and joint ventures'),
    ...liability('07800', '07000', 'BS.E.8', 'Други задължения', 'Other liabilities'),
    ...liability('07810', '07800', 'BS.E.8.1', 'в т.ч. към персонала', 'of which to personnel'),
    ...liability('07820', '07800', 'BS.E.8.2', 'в т.ч. осигурителни', 'of which social security'),
    ...liability('07830', '07800', 'BS.E.8.3', 'в т.ч. данъчни', 'of which taxes'),
    ['08000', null, 'Финансирания и приходи за бъдещи периоди', 'Grants and deferred income', lines('BS.F')],
    ['08001', '08000', 'Финансирания', 'Grants', share('08000')],
    ['08002', '08000', 'Приходи за бъдещи периоди', 'Deferred income', share('08000')],
    ['08500', null, 'Сума на пасива', 'Total equity and liabilities', sum('05000', '06000', '07000', '08000')],
];

const EXPENSES: readonly Row[] = [
    ['10000', null, 'Разходи за оперативна дейност', 'Operating expenses', sum('10100', '10200', '10300', '10400', '10500')],
    ['10100', '10000', 'Намаление на запасите от продукция и незавършено производство', 'Decrease in finished products and work in progress', result('STOCK_DECREASE')],
    ['10200', '10000', 'Суровини, материали и външни услуги', 'Materials and external services', sum('10210', '10220')],
    ['10210', '10200', 'Суровини и материали', 'Raw materials and consumables', lines('PL.10')],
    ['10220', '10200', 'Външни услуги', 'External services', lines('PL.11')],
    ['10300', '10000', 'Разходи за персонала', 'Personnel', sum('10310', '10320')],
    ['10310', '10300', 'Възнаграждения', 'Wages and salaries', lines('PL.12')],
    ['10311', '10310', 'в т.ч. компенсируеми отпуски', 'of which compensated leave', within('10310')],
    ['10320', '10300', 'Осигуровки', 'Social security', lines('PL.13')],
    ['10321', '10320', 'в т.ч. свързани с пенсии', 'of which for pensions', within('10320')],
    ['10400', '10000', 'Амортизация и обезценка', 'Depreciation and impairment', lines('PL.14')],
    ['10410', '10400', 'На дълготрайни активи', 'Of fixed assets', sum('10411', '10412')],
    ['10411', '10410', 'Амортизация', 'Depreciation', share('10400')],
    ['10412', '10410', 'Обезценка', 'Impairment', share('10400')],
    ['10420', '10400', 'Обезценка на текущи активи', 'Impairment of current assets', share('10400')],
    ['10500', '10000', 'Други разходи', 'Other expenses', lines('PL.15')],
    ['10510', '10500', 'в т.ч. балансова стойност на продадени активи', 'of which carrying amount of assets sold', within('10500')],
    ['10520', '10500', 'в т.ч. провизии', 'of which provisions', within('10500')],
    ['11000', null, 'Финансови разходи', 'Financial expenses', lines('PL.16')],
    ['11100', '11000', 'Обезценка на финансови активи', 'Impairment of financial assets', share('11000')],
    ['11110', '11100', 'в т.ч. отрицателни курсови разлики', 'of which exchange losses', within('11100')],
    ['11200', '11000', 'Лихви и други финансови разходи', 'Interest and other financial expenses', share('11000')],
    ['11210', '11200', 'в т.ч. към предприятия от група', 'of which to group companies', within('11200')],
    ['11220', '11200', 'в т.ч. от операции с финансови активи', 'of which losses on financial assets', within('11200')],
    ['13000', null, 'Общо разходи', 'Total expenses', sum('10000', '11000')],
    ['14000', null, 'Печалба от обичайна дейност', 'Profit from ordinary activity', result('PROFIT_BEFORE_TAX')],
    ['14100', null, 'Счетоводна печалба', 'Accounting profit', result('PROFIT_BEFORE_TAX')],
    ['14200', null, 'Данъци от печалбата', 'Income tax', lines('PL.17'), true],
    ['14300', null, 'Други данъци вместо корпоративния', 'Other taxes in place of corporate tax', lines('PL.18')],
    ['14400', null, 'Печалба', 'Net profit', result('NET_PROFIT')],
    ['14500', null, 'Всичко (разходи, данъци и печалба)', 'Total of expenses, taxes and profit', sum('13000', '14200', '14300', '14400')],
];

const INCOME: readonly Row[] = [
    ['15000', null, 'Приходи от оперативна дейност', 'Operating income', sum('15100', '15200', '15300', '15400')],
    ['15100', '15000', 'Нетни приходи от продажби', 'Net sales', lines('PL.1')],
    ['15110', '15100', 'Продукция', 'Products', share('15100')],
    ['15120', '15100', 'Стоки', 'Goods', share('15100')],
    ['15130', '15100', 'Услуги', 'Services', share('15100')],
    ['15131', '15130', 'в т.ч. от посредничество', 'of which trade commission', within('15130')],
    ['15132', '15130', 'в т.ч. от наеми', 'of which rent', within('15130')],
    ['15133', '15130', 'в т.ч. промишлени услуги', 'of which industrial services', within('15130')],
    ['15200', '15000', 'Увеличение на запасите от продукция и незавършено производство', 'Increase in finished products and work in progress', result('STOCK_INCREASE')],
    ['15300', '15000', 'Активи, придобити по стопански начин', 'Own work capitalised', lines('PL.3')],
    ['15310', '15300', 'в т.ч. със строителен характер', 'of which construction', within('15300')],
    ['15400', '15000', 'Други приходи', 'Other income', lines('PL.4')],
    ['15410', '15400', 'в т.ч. от финансирания', 'of which from grants', within('15400')],
    ['15411', '15410', 'в т.ч. от правителството', 'of which from government', within('15410')],
    ['15420', '15400', 'в т.ч. от продажба на материали', 'of which sale of materials', within('15400')],
    ['15430', '15400', 'в т.ч. от продажба на дълготрайни активи', 'of which sale of fixed assets', within('15400')],
    ['16000', null, 'Финансови приходи', 'Financial income', lines('PL.5')],
    ['16100', '16000', 'От участия в дъщерни, асоциирани и смесени предприятия', 'From subsidiaries, associates and joint ventures', share('16000')],
    ['16110', '16100', 'в т.ч. от предприятия от група', 'of which from group companies', within('16100')],
    ['16200', '16000', 'От други дългосрочни инвестиции и заеми', 'From other long-term investments and loans', share('16000')],
    ['16210', '16200', 'в т.ч. от предприятия от група', 'of which from group companies', within('16200')],
    ['16300', '16000', 'Други лихви и финансови приходи', 'Other interest and financial income', share('16000')],
    ['16310', '16300', 'в т.ч. от предприятия от група', 'of which from group companies', within('16300')],
    ['16320', '16300', 'в т.ч. от операции с финансови активи', 'of which gains on financial assets', within('16300')],
    ['16330', '16300', 'в т.ч. положителни курсови разлики', 'of which exchange gains', within('16300')],
    ['18000', null, 'Общо приходи', 'Total income', sum('15000', '16000')],
    ['19000', null, 'Загуба от обичайна дейност', 'Loss from ordinary activity', result('LOSS_BEFORE_TAX')],
    ['19100', null, 'Счетоводна загуба', 'Accounting loss', result('LOSS_BEFORE_TAX')],
    ['19200', null, 'Загуба', 'Net loss', result('NET_LOSS')],
    ['19500', null, 'Всичко (приходи и загуба)', 'Total of income and loss', sum('18000', '19200')],
];

const rowsOf = (section: ActivitySection, rows: readonly Row[]): ActivityRow[] =>
    rows.map(([code, parent, bg, en, rule, signed]) => ({ code, section, parent, label: { bg, en }, rule, signed: signed ?? false }));

export const ACTIVITY_ROWS_2026: readonly ActivityRow[] = [
    ...rowsOf('ASSETS', ASSETS), ...rowsOf('FUNDING', FUNDING), ...rowsOf('EXPENSES', EXPENSES), ...rowsOf('INCOME', INCOME),
];

export interface ActivityForm {
    /** Inflect's own name for this reading of the form. A corrected reading is a new version. */
    readonly version: string;
    readonly status: typeof ACTIVITY_FORM_STATUS;
    readonly year: number;
    /** The survey's own form code. */
    readonly formCode: string;
    /** The last day for the report, and the last day it may be corrected once. */
    readonly dueOn: string;
    readonly correctableUntil: string;
    readonly basis: string;
    readonly rows: readonly ActivityRow[];
    /** Parts of the report no account answers. A person fills them in the agency's system. */
    readonly notIncluded: readonly { readonly bg: string; readonly en: string }[];
}

/**
 * The years whose form was published and read. 2027 is not among them: its
 * form comes out at the end of that year, and no worksheet is made by guess.
 */
export const ACTIVITY_FORMS: readonly ActivityForm[] = [{
    version: 'NSI-2026-NF2/1', status: ACTIVITY_FORM_STATUS, year: 2026, formCode: '2026-НФ2', dueOn: '2027-06-30', correctableUntil: '2027-09-30',
    basis: 'Образец 2026-НФ2, справки № 4 и № 5; ПМС № 355 от 2026 г. за реда за представяне и коригиране',
    rows: ACTIVITY_ROWS_2026,
    notIncluded: [
        { bg: 'Данни за предприятието, собствеността и дейностите', en: 'The company, its ownership and its activities' },
        { bg: 'Заети лица, отработено време и средства за труд', en: 'People employed, hours worked and labour cost' },
        { bg: 'Движение на дълготрайните активи и инвестиции', en: 'Movement of fixed assets and investment' },
        { bg: 'Приходи по дейности и по държави', en: 'Income by activity and by country' },
        { bg: 'Парични потоци и собствен капитал, когато формулярът ги иска', en: 'Cash flow and changes in equity, where the form asks for them' },
    ],
}];

export function activityFormFor(year: number): ActivityForm | null {
    return ACTIVITY_FORMS.find((f) => f.year === year) ?? null;
}
