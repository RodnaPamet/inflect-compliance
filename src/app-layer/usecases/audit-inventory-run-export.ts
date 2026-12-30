/**
 * A VALUATION AS A SPREADSHEET (Infleqt Audit 7c), for the audit file: what was compared
 * with what and how, with the fingerprints of the files; every figure; the listed items
 * of each outcome; every decision; the goods a test count found damaged; every conclusion
 * and review with what the calculation said then. It can be made of a completed audit
 * and of a run set aside too: it changes nothing.
 *
 *   - Of an outcome up to `RESULTS_LISTED_MAX` items are listed. When more were found,
 *     the summary and the sheet itself say how many of how many.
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
import { RESULTS_LISTED_MAX } from '@/lib/audit-inventory/runs';
import { VALUATION_FOUND, VALUATION_OUTCOMES, type ValuationOutcome } from '@/lib/audit-inventory/valuation';
import { workspaceTranslator, type WorkspaceTranslator } from '@/lib/i18n/workspace-text';
import type { Locale } from '@/lib/locale-constants';
import { writeXlsx, type XlsxCell, type XlsxSheet } from '@/lib/xlsx/write-xlsx';
import { assertCanRecordInventory } from '../policies/audit-inventory.policies';
import { AuditInventoryReadRepository } from '../repositories/AuditInventoryReadRepository';
import { AuditInventoryRunRepository } from '../repositories/AuditInventoryRunRepository';
import { logEvent } from '../events/audit';
import { foundOf, notTestedOf, toResultRows, toRunView, type DamagedAtCount, type ResultRow, type RunConclusionView, type RunDecisionView, type RunView } from '../services/audit-inventory-runs';
import type { RequestContext } from '../types';
import { amountCell, atUtc, nameOf, sheetOf, type Column } from './audit-inventory-count-export';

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
    number: (value: number) => string;
    /** An amount in a sentence. */
    cents: (amount: string) => string;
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

/** How many of an outcome were found, listed or not. */
const allOf = ({ figures }: RunView, outcome: ValuationOutcome): number => (outcome === 'NOT_TESTED' ? notTestedOf(figures) : foundOf(figures, outcome)).items;

// ─── Summary ───

function whatWasCompared({ view, files }: Workbook, { t, tRun }: Words): Row[] {
    const r = (key: string, values?: Record<string, string | number>) => t(`record.${key}`, values);
    const { parameters: { groups, selling, purchases, smallest }, list, sources } = view;
    const called = ({ label, deleted }: { label: string; deleted: boolean }) => (deleted ? r('deleted', { label }) : label);
    const fileRows = (of: string, { datasetId, contentHash }: { datasetId: string; contentHash: string }): Row[] => {
        const file = files.find((one) => one.datasetId === datasetId);
        return [[r('file', { of }), file?.name ?? null], [r('fileHash', { of }), file?.sha256 ?? null], [r('rowsHash', { of }), contentHash]];
    };
    const [sellingSource, purchaseSource] = [sources.find(({ role }) => role !== 'PURCHASES'), sources.find(({ role }) => role === 'PURCHASES')];
    return [
        [r('formula'), view.formulaVersion],
        [r('list'), called(list)],
        ...fileRows(r('list'), list),
        [r('listDay'), list.day],
        [r('currency'), list.currency],
        ...(groups === null ? [[r('groups'), r('allGroups')] as Row] : groups.map((group): Row => [r('groups'), group ?? r('noGroup')])),
        ...(selling === null || !sellingSource
            ? [[r('price'), r('notCompared')] as Row]
            : [
                  [r(selling.from === 'SALES' ? 'sales' : 'price'), called(sellingSource)] as Row,
                  ...fileRows(r(selling.from === 'SALES' ? 'sales' : 'price'), sellingSource),
                  ...((selling.from === 'SALES'
                      ? [[r('salesDays'), r('daysFromTo', { from: selling.firstDay, to: selling.lastDay })], [r('smallestShare'), amountCell(selling.smallestShare)]]
                      : [[r('discount'), amountCell(selling.discount)], [r('laterDays'), selling.later.days], [r('laterUsed'), t(selling.later.used ? 'yes' : 'no')]]) as Row[]),
                  [r('sellingVat'), selling.vatRate === null ? r('withoutVat') : amountCell(selling.vatRate)] as Row,
                  [r('sellingCost'), amountCell(selling.sellingCost)] as Row,
                  [r('completionCost'), amountCell(selling.completionCost)] as Row,
              ]),
        ...(purchases === null || !purchaseSource
            ? [[r('purchases'), r('notCompared')] as Row]
            : [[r('purchases'), called(purchaseSource)] as Row, ...fileRows(r('purchases'), purchaseSource), [r('purchaseVat'), purchases.vatRate === null ? r('withoutVat') : amountCell(purchases.vatRate)] as Row]),
        [r('smallestAmount'), amountCell(smallest.amount)],
        [r('smallestPercent'), amountCell(smallest.percent)],
        ...view.warnings.map((warning): Row => [r('warning'), tRun(`warning.${warning}`)]),
    ];
}

function whatItFound({ view }: Workbook, { t, tRun, number }: Words): Row[] {
    const r = (key: string, values?: Record<string, string | number>) => t(`record.${key}`, values);
    const { figures, decided, parameters } = view;
    const side = (of: string, one: NonNullable<typeof figures.selling | typeof figures.purchases>): Row[] => [
        [r('found', { of }), one.found],
        [r('tested', { of }), one.tested.items],
        [r('testedValue', { of }), amountCell(one.tested.value)],
        ...('soldValue' in one && one.soldValue !== null ? [[r('soldValue'), amountCell(one.soldValue)] as Row] : []),
        [r('above', { of }), one.above.items],
        [r('aboveAmount', { of }), amountCell(one.above.amount)],
        [r('small', { of }), one.small.items],
        [r('smallAmount', { of }), amountCell(one.small.amount)],
        ...one.notTested.flatMap(({ why, items, value }): Row[] => [[r('notTested', { of, why: tRun(`why.${why}`) }), items], [r('notTestedValue', { of, why: tRun(`why.${why}`) }), amountCell(value)]]),
        ...(one.unitNotNamed > 0 ? [[r('unitNotNamed', { of }), one.unitNotNamed] as Row] : []),
        ...Object.entries(one.signs).filter(([, items]) => items > 0).map(([sign, items]): Row => [r('sign', { of, sign: tRun(`sign.${sign}`) }), items]),
    ];
    return [
        [r('rule'), r('ruleApart')],
        [r('all'), figures.all.items],
        [r('allValue'), amountCell(figures.all.value)],
        [r('nothingInStock'), figures.nothingInStock],
        ...(figures.selling === null ? [] : side(r(parameters.selling?.from === 'SALES' ? 'sales' : 'price'), figures.selling)),
        ...(figures.purchases === null ? [] : side(r('purchases'), figures.purchases)),
        ...(figures.arithmetic === null
            ? []
            : ([
                  [r('multiplied'), figures.arithmetic.lines],
                  [r('tooHigh'), figures.arithmetic.tooHigh.items],
                  [r('tooHighAmount'), amountCell(figures.arithmetic.tooHigh.amount)],
                  [r('tooLow'), figures.arithmetic.tooLow.items],
                  [r('tooLowAmount'), amountCell(figures.arithmetic.tooLow.amount)],
                  [r('ownSmall'), figures.arithmetic.small.items],
                  [r('ownSmallAmount'), amountCell(figures.arithmetic.small.amount)],
              ] as Row[])),
        ...VALUATION_OUTCOMES.filter((outcome) => allOf(view, outcome) > 0).map((outcome): Row => {
            const [listed, all] = [figures.listed[outcome], allOf(view, outcome)];
            return [r('listed', { outcome: tRun(`outcome.${outcome}`) }), listed < all ? r('listedCut', { listed: number(listed), all: number(all) }) : listed];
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

/** The columns a sheet of one outcome has beside the item's own. */
function columnsOf(outcome: ValuationOutcome, { parameters: { selling, purchases } }: RunView): Array<Column<ResultRow>> {
    // What the file says stands before what was worked out of it, so that a line can be worked out again.
    const amount = (key: keyof ResultRow, width = 16): Column<ResultRow> => ({ key: key === 'priceInFile' && selling?.from === 'SALES' ? 'soldFor' : key, width, cell: (row) => amountCell(row[key] as string | null) });
    const day = (key: 'priceOn' | 'laterPriceOn' | 'purchaseOn'): Column<ResultRow> => ({ key, width: 12, cell: (row) => row[key] });
    if (outcome === 'DOES_NOT_MULTIPLY') return [amount('multiplied')];
    return [
        ...(selling === null
            ? []
            : [
                  amount('priceInFile'),
                  amount('netPrice'),
                  ...(selling.from === 'SALES' ? [amount('quantitySold'), amount('quantityReturned'), amount('priceLow'), amount('priceHigh')] : [day('priceOn'), amount('laterPriceInFile'), amount('laterPrice'), day('laterPriceOn')]),
                  amount('realisable'),
                  amount('realisableEach'),
                  amount('excess'),
              ]),
        ...(purchases === null ? [] : [amount('costInFile'), amount('costPieces'), amount('purchaseCost'), day('purchaseOn'), amount('purchaseExcess')]),
    ];
}

function sheetOfOutcome(book: Workbook, words: Words, outcome: ValuationOutcome): XlsxSheet {
    const { t, tRun, number } = words;
    const { view, rows } = book;
    const sheet = sheetOf<ResultRow>(words, outcome, [
        { key: 'rank', width: 8, cell: ({ rank }) => rank },
        { key: 'code', width: 18, cell: ({ code }) => code },
        { key: 'name', width: 34, cell: ({ name }) => name },
        { key: 'group', width: 18, cell: ({ group }) => group },
        { key: 'unit', cell: ({ unit }) => unit },
        { key: 'quantity', width: 14, cell: ({ quantity }) => amountCell(quantity) },
        { key: 'value', width: 16, cell: ({ value }) => amountCell(value) },
        { key: 'valueEach', width: 14, cell: ({ valueEach }) => amountCell(valueEach) },
        ...columnsOf(outcome, view),
        ...(view.parameters.selling === null || outcome === 'DOES_NOT_MULTIPLY' ? [] : [{ key: 'sellingWhyNot', width: 40, wrap: true, cell: ({ sellingWhyNot }: ResultRow) => sellingWhyNot && tRun(`why.${sellingWhyNot}`) }]),
        ...(view.parameters.purchases === null || outcome === 'DOES_NOT_MULTIPLY' ? [] : [{ key: 'purchaseWhyNot', width: 40, wrap: true, cell: ({ purchaseWhyNot }: ResultRow) => purchaseWhyNot && tRun(`why.${purchaseWhyNot}`) }]),
        { key: 'signs', width: 40, wrap: true, cell: ({ signs }) => signs.map((sign) => tRun(`sign.${sign}`)).join('. ') || null },
        ...(outcome === 'NOT_TESTED'
            ? []
            : [
                  { key: 'decision', width: 28, cell: ({ decisions }: ResultRow) => { const last = decisions.at(-1); return last ? tRun(`decision.${last.code}`) : null; } },
                  { key: 'left', width: 16, cell: ({ left }: ResultRow) => amountCell(left) },
              ]),
    ], rows[outcome]);
    const [listed, all] = [rows[outcome].length, allOf(view, outcome)];
    // Under the last item, where somebody who reads to the end finds it.
    return listed < all ? { ...sheet, rows: [...sheet.rows, [null, null, t('cut', { listed: number(listed), all: number(all) })]] } : sheet;
}

interface Decided {
    row: ResultRow;
    one: RunDecisionView;
}

function otherSheets({ view, rows }: Workbook, words: Words): XlsxSheet[] {
    const { t, tRun, number, cents } = words;
    const then = ({ figures }: RunConclusionView): string =>
        [
            ...VALUATION_FOUND.filter((outcome) => figures.found[outcome].items > 0).map((outcome) => {
                const { items, amount, decided } = figures.found[outcome];
                return t('columns.givenFound', { outcome: tRun(`outcome.${outcome}`), items: number(items), amount: cents(amount), decided: number(decided.items), explained: cents(decided.explained) });
            }),
            t('columns.givenNotTested', { items: number(figures.notTested.items), value: cents(figures.notTested.value) }),
            ...(figures.damaged > 0 ? [t('columns.givenDamaged', { items: number(figures.damaged) })] : []),
        ].join('\n');
    return [
        sheetOf<Decided>(words, 'decisions', [
            { key: 'outcome', width: 34, wrap: true, cell: ({ row }) => tRun(`outcome.${row.outcome}`) },
            { key: 'code', width: 18, cell: ({ row }) => row.code },
            { key: 'name', width: 34, cell: ({ row }) => row.name },
            { key: 'number', cell: ({ one }) => one.ordinal },
            { key: 'about', width: 14, cell: ({ one }) => amountCell(one.about) },
            { key: 'decision', width: 28, cell: ({ one }) => tRun(`decision.${one.code}`) },
            { key: 'explained', width: 14, cell: ({ one }) => amountCell(one.explained) },
            { key: 'note', width: 50, wrap: true, cell: ({ one }) => one.note },
            { key: 'stands', cell: ({ row, one }) => t(one === row.decisions.at(-1) ? 'yes' : 'no') },
            { key: 'by', width: 24, cell: ({ one }) => nameOf(one.by) },
            { key: 'at', width: 18, cell: ({ one }) => atUtc(one.at) },
        ], VALUATION_FOUND.flatMap((outcome) => rows[outcome].flatMap((row) => row.decisions.map((one) => ({ row, one }))))),
        sheetOf<DamagedAtCount>(words, 'damaged', [
            { key: 'code', width: 18, cell: ({ code }) => code },
            { key: 'name', width: 34, cell: ({ name }) => name },
            { key: 'group', width: 18, cell: ({ group }) => group },
            { key: 'unit', cell: ({ unit }) => unit },
            { key: 'damaged', width: 16, cell: ({ damaged }) => amountCell(damaged) },
            { key: 'counted', width: 16, cell: ({ counted }) => amountCell(counted) },
            { key: 'count', width: 34, cell: ({ count }) => `${count.number}. ${count.label}` },
            { key: 'countedOn', width: 12, cell: ({ count }) => count.countedOn },
        ], view.damaged),
        sheetOf<RunConclusionView>(words, 'conclusions', [
            { key: 'number', cell: ({ ordinal }) => ordinal },
            { key: 'conclusion', width: 70, wrap: true, cell: ({ text }) => text },
            { key: 'by', width: 24, cell: ({ by }) => nameOf(by) },
            { key: 'at', width: 18, cell: ({ at }) => atUtc(at) },
            { key: 'reviewedBy', width: 24, cell: ({ review }) => review && nameOf(review.by) },
            { key: 'reviewedAt', width: 18, cell: ({ review }) => review && atUtc(review.at) },
            { key: 'standing', width: 32, wrap: true, cell: (one) => t(`columns.${one !== view.conclusions[0] ? 'replaced' : view.conclusionOutOfDate ? 'lastOld' : 'last'}`) },
            { key: 'givenOn', width: 70, wrap: true, cell: then },
        ], [...view.conclusions].reverse()),
    ];
}

/** The workbook of one valuation. */
export async function exportInventoryRun(ctx: RequestContext, runId: string, locale: Locale): Promise<{ bytes: Uint8Array; fileName: string }> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    const book = await runInTenantContext(ctx, async (db): Promise<Omit<Workbook, 'client' | 'firm'>> => {
        const run = await AuditInventoryRunRepository.get(db, ctx, runId);
        if (!run) throw notFound('Calculation not found');
        const view = await toRunView(db, ctx, run);
        const rows = {} as Record<ValuationOutcome, ResultRow[]>;
        for (const outcome of VALUATION_OUTCOMES) rows[outcome] = await toResultRows(db, ctx, run, await AuditInventoryRunRepository.results(db, ctx, run.id, outcome, 0, RESULTS_LISTED_MAX), false);
        const files: FileOf[] = [];
        for (const datasetId of [run.stockDatasetId, ...run.sources.map((source) => source.datasetId)]) {
            const file = await AuditInventoryReadRepository.fileOf(db, ctx, datasetId);
            files.push({ datasetId, name: file?.sourceFileName ?? null, sha256: file?.sourceFileSha256 ?? null });
        }
        const lines = Object.values(rows).reduce((sum, its) => sum + its.length, 0);
        await logEvent(db, ctx, {
            action: 'INVENTORY_EXPORTED',
            entityType: 'AuditInventoryRun',
            entityId: run.id,
            detailsJson: { category: 'custom', event: 'inventory_exported', auditId: run.auditId, what: 'VALUATION_WORKBOOK', number: run.number, lines },
        });
        return { view, rows, files, madeAt: new Date() };
    });
    const [t, tRun] = await Promise.all([workspaceTranslator(locale, 'workspaceText.reports.valuationWorkbook'), workspaceTranslator(locale, 'auditInventoryValuation')]);
    const cents = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const { currency } = book.view.list;
    const words: Words = { t, tRun, number: (value) => new Intl.NumberFormat(locale).format(value), cents: (amount) => `${cents.format(amount as unknown as number)}${currency === null ? '' : ` ${currency}`}` };
    const whole: Workbook = { ...book, ...(await readPartyNames(ctx.tenantId)) };
    return {
        bytes: await writeXlsx([recordSheet(whole, words), ...VALUATION_OUTCOMES.filter((outcome) => whole.rows[outcome].length > 0).map((outcome) => sheetOfOutcome(whole, words, outcome)), ...otherSheets(whole, words)]),
        fileName: `valuation-${whole.view.number}.xlsx`,
    };
}
