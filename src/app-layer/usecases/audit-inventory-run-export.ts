/**
 * A VALUATION AS A SPREADSHEET (Infleqt Audit 7c), for the audit file: what was compared
 * with what and how, with the fingerprints of the files; every figure; the listed items
 * of each outcome; every decision; the goods a test count found damaged; every conclusion
 * and review with what the calculation said then. It can be made of a completed audit
 * and of a run set aside too: it changes nothing.
 *
 *   - Of an outcome up to `RESULTS_LISTED_MAX` items are listed. When more were found,
 *     the summary and the sheet itself say how many of how many.
 *   - It is read in parts, each in a short transaction of its own, because 60,000 items
 *     with their notes take longer than one may. The run and its rows never change; a
 *     decision made meanwhile is left out, so every sheet says the same.
 *   - Numbers and texts are written as the test count's file writes them
 *     (`usecases/audit-inventory-count-export.ts`): nothing runs as a formula.
 *
 * Worded in the exporter's language. Fieldwork. Audit edition only.
 */
import { runInTenantContext } from '@/lib/db-context';
import { forbidden, notFound } from '@/lib/errors/types';
import { NOT_IN_EDITION } from '@/lib/edition/edition';
import { readPartyNames } from '@/lib/edition/party-names';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { VALUATION_FOUND, VALUATION_OUTCOMES, howManyOf, testedOf, type FoundOutcome, type NotTested, type ValuationOutcome } from '@/lib/audit-inventory/valuation';
import { carriedSaid, foundSaid, roundingSaid, salesDaysSaid, valuationSaid, type ValuationTexts } from '@/lib/audit-inventory/valuation-words';
import { fieldWordOf, warningSaid } from '@/lib/audit-datasets/warning-words';
import { workspaceTranslator, type WorkspaceTranslator } from '@/lib/i18n/workspace-text';
import type { Locale } from '@/lib/locale-constants';
import { writeXlsx, type XlsxCell, type XlsxSheet } from '@/lib/xlsx/write-xlsx';
import { assertCanRecordInventory } from '../policies/audit-inventory.policies';
import { AuditInventoryJudgementRepository } from '../repositories/AuditInventoryJudgementRepository';
import { AuditInventoryReadRepository } from '../repositories/AuditInventoryReadRepository';
import { AuditInventoryRunRepository } from '../repositories/AuditInventoryRunRepository';
import { logEvent } from '../events/audit';
import { toResultRows, toRunView, type DamagedAtCount, type FileOfRun, type ResultRow, type RunConclusionView, type RunDecisionView, type RunView } from '../services/audit-inventory-runs';
import type { RequestContext } from '../types';
import { amountCell, atUtc, nameOf, reopenedRows, sheetOf, type Column } from './audit-inventory-count-export';

async function assertInEdition(ctx: RequestContext): Promise<void> {
    if ((await readTenantEdition({ tenantId: ctx.tenantId })) !== 'AUDIT') {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }
}

interface Words {
    /** Of this file. */
    t: WorkspaceTranslator;
    /** Of the pages of a valuation. */
    tRun: WorkspaceTranslator;
    /** Of the pages of an import. */
    tData: WorkspaceTranslator;
    number: (value: number) => string;
    /** What the sentences about a valuation are worded with, the same ones as on the page. */
    said: ValuationTexts;
}
interface FileOf {
    datasetId: string;
    name: string | null;
    sha256: string | null;
}
interface Workbook {
    client: string;
    firm: string | null;
    view: RunView;
    files: FileOf[];
    rows: Record<ValuationOutcome, ResultRow[]>;
    madeAt: Date;
}
type Row = [what: string, value: XlsxCell];
/** What a row of the summary is about, so that each label says it whole. */
type Beside = 'PRICE' | 'SALES' | 'PURCHASES';

const canBeDecided = (outcome: ValuationOutcome) => VALUATION_FOUND.some((one) => one === outcome);
const sellingIn = ({ parameters }: RunView): Beside => (parameters.selling?.from === 'SALES' ? 'SALES' : 'PRICE');

// ─── Summary ───

function whatWasCompared({ view, files }: Workbook, { t, tRun, tData, said }: Words): Row[] {
    const r = (key: string, values?: Record<string, string | number>) => t(`record.${key}`, values);
    const { parameters: { groups, selling, purchases, smallest }, list, sources, figures } = view;
    const warnings = ({ label, kind, warnings: its }: FileOfRun): Row[] => its.map((warning) => [r('fileNote', { label }), warningSaid(warning, { t: tData, field: (field) => tData(`field.${fieldWordOf(field, kind)}`) })]);
    const file = (of: 'LIST' | Beside, one: FileOfRun): Row[] => {
        const its = files.find(({ datasetId }) => datasetId === one.datasetId);
        return [
            [r(`data.${of}`), one.deleted ? r('deleted', { label: one.label }) : one.label],
            [r(`currency.${of}`), one.currency],
            [r(`day.${of}`), one.day],
            [r(`file.${of}`), its?.name ?? null],
            [r(`fileHash.${of}`), its?.sha256 ?? null],
            [r(`rowsHash.${of}`), one.contentHash],
            ...warnings(one),
        ];
    };
    const vat = (rate: string | null): XlsxCell => (rate === null ? r('withoutVat') : amountCell(rate));
    const [sellingSource, purchaseSource] = [sources.find(({ role }) => role !== 'PURCHASES'), sources.find(({ role }) => role === 'PURCHASES')];
    const days = salesDaysSaid(selling, list.day);
    return [
        [r('materials'), tRun('materials')],
        [r('formula'), view.formulaVersion],
        ...file('LIST', list),
        ...(groups === null ? [[r('groups'), r('allGroups')] as Row] : groups.map((group): Row => [r('groups'), group ?? r('noGroup')])),
        ...(selling === null || !sellingSource
            ? [[r('data.PRICE'), r('notCompared')] as Row]
            : [
                  ...file(sellingIn(view), sellingSource),
                  ...((selling.from === 'SALES'
                      ? [
                            [r('salesDays'), r('daysFromTo', { from: selling.firstDay, to: selling.lastDay })],
                            ...(days === null || days === 'AFTER' ? [] : [[r('salesDaysNote'), tRun(days === 'BEFORE' ? 'form.daysBefore' : 'form.daysSomeBefore')]]),
                            [r('smallestShare'), amountCell(selling.smallestShare)],
                        ]
                      : [[r('discount'), amountCell(selling.discount)], [r('laterDays'), selling.later.days], [r('laterUsed'), t(selling.later.used ? 'yes' : 'no')]]) as Row[]),
                  [r('sellingVat'), vat(selling.vatRate)] as Row,
                  [r('sellingCost'), amountCell(selling.sellingCost)] as Row,
                  [r('completionCost'), amountCell(selling.completionCost)] as Row,
              ]),
        ...(purchases === null || !purchaseSource ? [[r('data.PURCHASES'), r('notCompared')] as Row] : [...file('PURCHASES', purchaseSource), [r('purchaseVat'), vat(purchases.vatRate)] as Row]),
        [r('smallestAmount'), amountCell(smallest.amount)],
        [r('smallestPercent'), amountCell(smallest.percent)],
        ...(selling === null ? [] : [[r('how.selling'), r(selling.from === 'SALES' ? 'howText.SALES' : 'howText.PRICE')] as Row]),
        ...(purchases === null ? [] : [[r('how.purchase'), r('howText.PURCHASES')] as Row]),
        ...(figures.arithmetic === null ? [] : [[r('how.own'), r('howText.own')] as Row]),
        [r('how.rounded'), r('howText.rounded')],
        ...roundingSaid(figures, said).map((one): Row => [r('rounding'), one]),
        ...view.warnings.map((warning): Row => [r('warning'), tRun(`warning.${warning}`)]),
    ];
}

function whatItFound({ view }: Workbook, { t, tRun, number, said }: Words): Row[] {
    const r = (key: string, values?: Record<string, string | number>) => t(`record.${key}`, values);
    const { figures, decided } = view;
    const { all, aboveZero, belowZero, unknown, nothingInStock, selling, purchases, arithmetic } = figures;
    const tested = testedOf(figures);
    const carried = (one: Pick<NotTested<string>, 'value' | 'unknown'>): XlsxCell => (one.unknown === 0 ? amountCell(one.value) : carriedSaid(one, said));
    const side = (which: 'selling' | 'purchase', of: Beside, outcome: FoundOutcome, one: NonNullable<typeof selling | typeof purchases>): Row[] => [
        [r(`found.${of}`), one.found],
        [r(`tested.${which}`), one.tested.items],
        [r(`testedValue.${which}`), amountCell(one.tested.aboveZero)],
        ...('soldValue' in one && one.soldValue !== null ? [[r(salesDaysSaid(view.parameters.selling, view.list.day) === 'BEFORE' ? 'soldValueBefore' : 'soldValue'), amountCell(one.soldValue)] as Row] : []),
        [r(`above.${which}`), one.above.items > 0 ? one.above.items : foundSaid(outcome, tested, one.above, said)],
        ...(one.above.items > 0 ? [[r(`aboveAmount.${which}`), amountCell(one.above.amount)] as Row] : []),
        [r(`small.${which}`), one.small.items],
        [r(`smallAmount.${which}`), amountCell(one.small.amount)],
        ...one.notTested.flatMap(({ why, items, ...at }): Row[] => [[r(`notTested.${which}`, { why: tRun(`why.${why}`) }), items], [r(`notTestedValue.${which}`, { why: tRun(`why.${why}`) }), carried(at)]]),
        ...Object.entries(one.signs).filter(([, items]) => items > 0).map(([sign, items]): Row => [r(`sign.${which}`, { sign: tRun(`sign.${sign}`) }), items]),
    ];
    return [
        [r('rule'), r('ruleApart')],
        [r('all'), all.items],
        [r('allValue'), amountCell(all.value)],
        [r('aboveZero'), amountCell(aboveZero.value)],
        [r('belowZero'), belowZero.items],
        [r('belowZeroValue'), amountCell(belowZero.value)],
        [r('unknown'), unknown],
        [r('nothingInStock'), nothingInStock],
        ...(selling === null ? [] : side('selling', sellingIn(view), 'ABOVE_SELLING_PRICE', selling)),
        ...(purchases === null ? [] : [...side('purchase', 'PURCHASES', 'ABOVE_LAST_PURCHASE', purchases), [r('costOften'), tRun('result.costOften')] as Row]),
        ...(arithmetic === null
            ? []
            : ([
                  [r('multiplied'), arithmetic.lines],
                  [r('tooHigh'), arithmetic.tooHigh.items],
                  [r('tooHighAmount'), amountCell(arithmetic.tooHigh.amount)],
                  [r('tooLow'), arithmetic.tooLow.items],
                  [r('tooLowAmount'), amountCell(arithmetic.tooLow.amount)],
                  [r('ownSmall'), arithmetic.small.items],
                  [r('ownSmallAmount'), amountCell(arithmetic.small.amount)],
                  [r('evenOut'), arithmetic.evenOut.items],
                  [r('evenOutAmount'), amountCell(arithmetic.evenOut.amount)],
              ] as Row[])),
        ...VALUATION_OUTCOMES.filter((outcome) => howManyOf(figures, outcome) > 0).map((outcome): Row => {
            const [listed, found] = [figures.listed[outcome], howManyOf(figures, outcome)];
            return [r('listed', { outcome: tRun(`outcome.${outcome}`) }), listed < found ? r('listedCut', { listed: number(listed), all: number(found) }) : listed];
        }),
        ...VALUATION_FOUND.filter((outcome) => decided[outcome].items > 0).flatMap((outcome): Row[] => {
            const of = { outcome: tRun(`outcome.${outcome}`) };
            return [[r('decided', of), decided[outcome].items], [r('decidedAmount', of), amountCell(decided[outcome].amount)], [r('explained', of), amountCell(decided[outcome].explained)]];
        }),
        [r('damaged'), new Set(view.damaged.map(({ code }) => code)).size],
    ];
}

function recordSheet(book: Workbook, words: Words): XlsxSheet {
    const { t, tRun } = words;
    const { view } = book;
    const r = (key: string, values?: Record<string, string | number>) => t(`record.${key}`, values);
    const byAt = ({ by, at }: { by: RunView['madeBy']; at: string }) => r('byAt', { name: nameOf(by), at: `${atUtc(at)} UTC` });
    const [last] = view.conclusions;
    const rows: Row[] = [
        [r('client'), book.client],
        [r('firm'), book.firm],
        [r('audit'), view.audit.title],
        [r('run'), tRun('name', { number: view.number })],
        [r('state'), r(view.setAside ? 'setAside' : 'inUse')],
        ...(view.setAside ? ([[r('setAsideBy'), byAt(view.setAside)], [r('setAsideWhy'), [tRun(`aside.code.${view.setAside.code}`), view.setAside.note].filter(Boolean).join('. ')]] as Row[]) : []),
        [r('madeBy'), byAt({ by: view.madeBy, at: view.madeAt })],
        ...reopenedRows(view.requestsReopened, words.tData),
        ...whatWasCompared(book, words),
        ...whatItFound(book, words),
        ...(last
            ? ([[r('conclusion'), last.text], [r('conclusionBy'), byAt(last)], [r('outOfDate'), t(view.conclusionOutOfDate ? 'yes' : 'no')], [r('reviewed'), last.review ? byAt(last.review) : r('notReviewed')]] as Row[])
            : [[r('conclusion'), r('noConclusion')] as Row]),
        ...(view.conclusions.length > 1 ? [[r('conclusionsApart'), view.conclusions.length] as Row] : []),
        [r('made'), `${atUtc(book.madeAt.toISOString())} UTC`],
    ];
    return { name: t('sheets.record'), columns: [{ header: r('what'), width: 60, wrap: true }, { header: r('value'), width: 80, wrap: true }], rows };
}

// ─── The rest ───

/** An amount for each row, its currency in the header: what a file says and what was worked out of it can be in different ones. */
const amountIn = ({ t }: Words, key: keyof ResultRow, currency: string | null, named: string = key): Column<ResultRow> => ({
    key: named,
    header: currency === null ? t(`columns.${named}`) : t('columns.inCurrency', { column: t(`columns.${named}`), currency }),
    width: 18,
    cell: (row) => amountCell(row[key] as string | null),
});

/** The columns a sheet of one outcome has beside the item's own. */
function columnsOf(outcome: ValuationOutcome, { parameters: { selling, purchases }, sources, list, figures }: RunView, words: Words): Array<Column<ResultRow>> {
    const currencyOf = (cost: boolean) => sources.find(({ role }) => (role === 'PURCHASES') === cost)?.currency ?? null;
    // What the file says stands before what was worked out of it, so that a line can be worked out again.
    const amount = (key: keyof ResultRow, currency: string | null, named?: string) => amountIn(words, key, currency, named);
    const pieces = (key: keyof ResultRow) => amount(key, null);
    const day = (key: 'priceOn' | 'laterPriceOn' | 'purchaseOn'): Column<ResultRow> => ({ key, width: 12, cell: (row) => row[key] });
    const own: Array<Column<ResultRow>> = [
        { key: 'rowsCompared', width: 12, cell: ({ rowsCompared }) => rowsCompared },
        pieces('rowsQuantity'),
        amount('rowsUnitCost', list.currency),
        amount('rowsMultiplied', list.currency),
        amount('rowsAmount', list.currency),
        amount('multiplied', list.currency),
        amount('rowsApart', list.currency),
    ];
    if (outcome === 'DOES_NOT_MULTIPLY') return own;
    const file = currencyOf(false);
    return [
        ...(selling === null
            ? []
            : [
                  ...(selling.from === 'SALES'
                      ? [amount('priceInFile', file, 'soldFor'), pieces('quantitySold'), pieces('quantityReturned'), pieces('quantityCancelled'), amount('priceCorrections', file), amount('priceLow', file), amount('priceHigh', file), amount('netPrice', list.currency, 'soldNet')]
                      : [amount('priceInFile', file), day('priceOn'), amount('netPrice', list.currency), amount('laterPriceInFile', file), day('laterPriceOn'), amount('laterPrice', list.currency)]),
                  amount('realisable', list.currency),
                  amount('realisableEach', list.currency),
                  amount('excess', list.currency),
              ]),
        ...(purchases === null ? [] : [amount('costInFile', currencyOf(true)), pieces('costPieces'), day('purchaseOn'), amount('purchaseCost', list.currency), amount('purchaseExcess', list.currency)]),
        ...(outcome === 'MARKED' && figures.arithmetic !== null && figures.arithmetic.evenOut.items > 0 ? own : []),
    ];
}

function sheetOfOutcome(book: Workbook, words: Words, outcome: ValuationOutcome): XlsxSheet {
    const { t, tRun, number } = words;
    const { view, rows } = book;
    const { selling, purchases } = view.parameters;
    const ofFiles = outcome !== 'DOES_NOT_MULTIPLY';
    const sheet = sheetOf<ResultRow>(words, outcome, [
        { key: 'rank', width: 8, cell: ({ rank }) => rank },
        { key: 'code', width: 18, cell: ({ code }) => code },
        { key: 'name', width: 34, cell: ({ name }) => name },
        { key: 'group', width: 18, cell: ({ group }) => group },
        { key: 'unit', cell: ({ unit }) => unit },
        { key: 'quantity', width: 14, cell: ({ quantity }) => amountCell(quantity) },
        amountIn(words, 'value', view.list.currency),
        amountIn(words, 'valueEach', view.list.currency),
        ...columnsOf(outcome, view, words),
        ...(selling !== null && ofFiles ? [{ key: 'sellingWhyNot', width: 40, wrap: true, cell: ({ sellingWhyNot }: ResultRow) => sellingWhyNot && tRun(`why.${sellingWhyNot}`) }] : []),
        ...(purchases !== null && ofFiles ? [{ key: 'purchaseWhyNot', width: 40, wrap: true, cell: ({ purchaseWhyNot }: ResultRow) => purchaseWhyNot && tRun(`why.${purchaseWhyNot}`) }] : []),
        { key: 'signs', width: 40, wrap: true, cell: ({ signs }) => signs.map((sign) => tRun(`sign.${sign}`)).join('. ') || null },
        ...(canBeDecided(outcome)
            ? [
                  { key: 'decision', width: 28, cell: ({ decisions }: ResultRow) => { const last = decisions.at(-1); return last ? tRun(`decision.${last.code}`) : null; } },
                  amountIn(words, 'left', view.list.currency),
              ]
            : []),
    ], rows[outcome]);
    const [listed, all] = [rows[outcome].length, howManyOf(view.figures, outcome)];
    // Under the last item, where somebody who reads to the end finds it.
    return listed < all ? { ...sheet, rows: [...sheet.rows, [null, null, t('cut', { listed: number(listed), all: number(all) })]] } : sheet;
}

interface Decided {
    row: ResultRow;
    one: RunDecisionView;
}

/** A sheet with nothing on it says so. */
const orNone = (sheet: XlsxSheet, none: string): XlsxSheet => (sheet.rows.length > 0 ? sheet : { ...sheet, rows: [[none]] });

function otherSheets({ view, rows }: Workbook, words: Words): XlsxSheet[] {
    const { t, tRun, number, said } = words;
    const then = ({ figures: { tested, found, notTested, damaged } }: RunConclusionView): string => {
        const its = new Set(damaged.map(([code]) => code)).size;
        return [
            ...valuationSaid(tested, found, notTested, said),
            ...VALUATION_FOUND.filter((outcome) => found[outcome].decided.items > 0).map((outcome) => `${tRun(`outcome.${outcome}`)}. ${tRun('conclusion.then.decided', { decided: number(found[outcome].decided.items), explained: said.cents(found[outcome].decided.explained) })}`),
            ...(its > 0 ? [tRun('conclusion.then.damaged', { items: tRun('items', { count: its, items: number(its) }) })] : []),
        ].join('\n');
    };
    return [
        orNone(sheetOf<Decided>(words, 'decisions', [
            { key: 'outcome', width: 34, wrap: true, cell: ({ row }) => tRun(`outcome.${row.outcome}`) },
            { key: 'code', width: 18, cell: ({ row }) => row.code },
            { key: 'name', width: 34, cell: ({ row }) => row.name },
            { key: 'number', cell: ({ one }) => one.ordinal },
            { key: 'about', width: 14, cell: ({ one }) => amountCell(one.about) },
            { key: 'decided', width: 28, cell: ({ one }) => tRun(`decision.${one.code}`) },
            { key: 'explained', width: 14, cell: ({ one }) => amountCell(one.explained) },
            { key: 'note', width: 50, wrap: true, cell: ({ one }) => one.note },
            { key: 'stands', cell: ({ row, one }) => t(one === row.decisions.at(-1) ? 'yes' : 'no') },
            { key: 'by', width: 24, cell: ({ one }) => nameOf(one.by) },
            { key: 'at', width: 18, cell: ({ one }) => atUtc(one.at) },
        ], VALUATION_FOUND.flatMap((outcome) => rows[outcome].flatMap((row) => row.decisions.map((one) => ({ row, one }))))), t('none.decisions')),
        orNone(sheetOf<DamagedAtCount>(words, 'damaged', [
            { key: 'code', width: 18, cell: ({ code }) => code },
            { key: 'name', width: 34, cell: ({ name }) => name },
            { key: 'group', width: 18, cell: ({ group }) => group },
            { key: 'unit', cell: ({ unit }) => unit },
            { key: 'damaged', width: 16, cell: ({ damaged }) => amountCell(damaged) },
            { key: 'counted', width: 16, cell: ({ counted }) => amountCell(counted) },
            { key: 'count', width: 34, cell: ({ count }) => `${count.number}. ${count.label}` },
            { key: 'countedOn', width: 12, cell: ({ count }) => count.countedOn },
        ], view.damaged), t('none.damaged')),
        orNone(sheetOf<RunConclusionView>(words, 'conclusions', [
            { key: 'number', cell: ({ ordinal }) => ordinal },
            { key: 'conclusion', width: 70, wrap: true, cell: ({ text }) => text },
            { key: 'by', width: 24, cell: ({ by }) => nameOf(by) },
            { key: 'at', width: 18, cell: ({ at }) => atUtc(at) },
            { key: 'reviewedBy', width: 24, cell: ({ review }) => review && nameOf(review.by) },
            { key: 'reviewedAt', width: 18, cell: ({ review }) => review && atUtc(review.at) },
            { key: 'standing', width: 32, wrap: true, cell: (one) => t(`columns.${one !== view.conclusions[0] ? 'replaced' : view.conclusionOutOfDate ? 'lastOld' : 'last'}`) },
            { key: 'givenOn', width: 70, wrap: true, cell: then },
        ], [...view.conclusions].reverse()), t('none.conclusions')),
    ];
}

/** As many as are read in one transaction. */
const ROWS_AT_A_TIME = 1_000;

/** The run as it is now, and then its rows a part at a time. */
async function readWorkbook(ctx: RequestContext, runId: string): Promise<Omit<Workbook, 'client' | 'firm'> & { auditId: string }> {
    const { run, view, files, decidedUntil } = await runInTenantContext(ctx, async (db) => {
        const found = await AuditInventoryRunRepository.get(db, ctx, runId);
        if (!found || found.procedure !== 'VALUATION') throw notFound('Calculation not found');
        const its: FileOf[] = [];
        for (const datasetId of [found.stockDatasetId, ...found.sources.map((source) => source.datasetId)]) {
            const file = await AuditInventoryReadRepository.fileOf(db, ctx, datasetId);
            its.push({ datasetId, name: file?.sourceFileName ?? null, sha256: file?.sourceFileSha256 ?? null });
        }
        return { run: found, files: its, decidedUntil: await AuditInventoryJudgementRepository.lastDecidedAt(db, ctx, found.id), view: await toRunView(db, ctx, found) };
    });
    const madeAt = new Date();
    const rows = Object.fromEntries(VALUATION_OUTCOMES.map((outcome) => [outcome, [] as ResultRow[]])) as Workbook['rows'];
    for (const outcome of VALUATION_OUTCOMES) {
        for (let left = view.figures.listed[outcome]; left > 0; left -= ROWS_AT_A_TIME) {
            const after = rows[outcome].at(-1)?.rank ?? 0;
            rows[outcome].push(...(await runInTenantContext(ctx, async (db) => toResultRows(db, ctx, run, await AuditInventoryRunRepository.results(db, ctx, run.id, outcome, after, ROWS_AT_A_TIME), false, { damaged: view.damaged, decidedUntil }))));
        }
    }
    return { view, rows, files, madeAt, auditId: run.auditId };
}

/** The workbook of one valuation. */
export async function exportInventoryRun(ctx: RequestContext, runId: string, locale: Locale): Promise<{ bytes: Uint8Array; fileName: string }> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    const { auditId, ...book } = await readWorkbook(ctx, runId);
    const [t, tRun, tData] = await Promise.all([workspaceTranslator(locale, 'workspaceText.reports.valuationWorkbook'), workspaceTranslator(locale, 'auditInventoryValuation'), workspaceTranslator(locale, 'auditDatasets')]);
    const [cents, plain, exact] = [{ minimumFractionDigits: 2, maximumFractionDigits: 2 }, {}, { maximumFractionDigits: 6 }].map((options) => new Intl.NumberFormat(locale, options)) as [Intl.NumberFormat, Intl.NumberFormat, Intl.NumberFormat];
    const { currency } = book.view.list;
    const number = (value: number) => plain.format(value);
    const said: ValuationTexts = { t: tRun, number, decimal: (value) => exact.format(value as unknown as number), cents: (amount) => `${cents.format(amount as unknown as number)}${currency === null ? '' : ` ${currency}`}` };
    const words: Words = { t, tRun, tData, number, said };
    const whole: Workbook = { ...book, ...(await readPartyNames(ctx.tenantId)) };
    const bytes = await writeXlsx([recordSheet(whole, words), ...VALUATION_OUTCOMES.filter((outcome) => whole.rows[outcome].length > 0).map((outcome) => sheetOfOutcome(whole, words, outcome)), ...otherSheets(whole, words)]);
    const { id, number: of } = book.view;
    const lines = Object.values(book.rows).reduce((sum, its) => sum + its.length, 0);
    await runInTenantContext(ctx, (db) =>
        logEvent(db, ctx, { action: 'INVENTORY_EXPORTED', entityType: 'AuditInventoryRun', entityId: id, detailsJson: { category: 'custom', event: 'inventory_exported', auditId, what: 'VALUATION_WORKBOOK', number: of, lines } }),
    );
    return { bytes, fileName: `valuation-${of}.xlsx` };
}
