/**
 * A MARGIN AS A SPREADSHEET (Infleqt Audit 8e), for the audit file: what it was worked out from
 * and how, with the fingerprints of the files; the whole, each period and each product group;
 * the listed products, once over the whole run and once period by period; the products of each
 * exception with what was last decided of each; every decision; every conclusion and review. It
 * can be made of a completed audit and of a margin set aside: it changes nothing.
 *
 * Read in parts, as an ageing's file is (`audit-inventory-ageing-export.ts`): a decision made
 * meanwhile is left out, so every sheet says the same. Nothing runs as a formula. Each figure is
 * the one the run page shows, and a margin rate is given only where the page gives one. Worded in
 * the exporter's language. Fieldwork. Audit edition only.
 */
import { NOT_IN_EDITION } from '@/lib/edition/edition';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { runInTenantContext } from '@/lib/db-context';
import { forbidden, notFound } from '@/lib/errors/types';
import { readPartyNames } from '@/lib/edition/party-names';
import { MARGIN_FOUND, MARGIN_OUTCOMES, marginPercent, type MarginFigure, type MarginFound, type MarginOutcome } from '@/lib/audit-inventory/margin';
import type { MarginCheckResult } from '@/lib/audit-inventory/margin-reconcile';
import { workspaceTranslator, type WorkspaceTranslator } from '@/lib/i18n/workspace-text';
import type { Locale } from '@/lib/locale-constants';
import { writeXlsx, type XlsxCell, type XlsxSheet } from '@/lib/xlsx/write-xlsx';
import { assertCanRecordInventory } from '../policies/audit-inventory.policies';
import { AuditInventoryJudgementRepository } from '../repositories/AuditInventoryJudgementRepository';
import { AuditInventoryReadRepository } from '../repositories/AuditInventoryReadRepository';
import { AuditInventoryRunRepository } from '../repositories/AuditInventoryRunRepository';
import { logEvent } from '../events/audit';
import { toMarginRows, toMarginView, type MarginResultRow, type MarginRunView } from '../services/audit-inventory-margin-runs';
import type { RequestContext } from '../types';
import { amountCell, atUtc, nameOf, sheetOf, type Column } from './audit-inventory-count-export';

async function assertInEdition(ctx: RequestContext): Promise<void> {
    if ((await readTenantEdition({ tenantId: ctx.tenantId })) !== 'AUDIT') {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }
}

/** What both the spreadsheet and the PDF are made from: one reading of the run. */
export interface MarginBook {
    client: string;
    firm: string | null;
    view: MarginRunView;
    files: Array<{ datasetId: string; name: string | null; sha256: string | null }>;
    rows: Record<MarginOutcome, MarginResultRow[]>;
    madeAt: Date;
    auditId: string;
}

const ROWS_AT_A_TIME = 1_000;

/**
 * Of the found outcomes, at most `most` products each (all of them when absent), and of the
 * listed products as many. As at the moment of the last decision read first.
 */
export async function readMarginBook(ctx: RequestContext, runId: string, most?: number): Promise<MarginBook> {
    assertCanRecordInventory(ctx);
    const { run, view, files, decidedUntil } = await runInTenantContext(ctx, async (db) => {
        const found = await AuditInventoryRunRepository.get(db, ctx, runId);
        if (!found || found.procedure !== 'MARGIN') throw notFound('Calculation not found');
        const its: MarginBook['files'] = [];
        for (const datasetId of [found.stockDatasetId, ...found.sources.map((source) => source.datasetId)]) {
            const file = await AuditInventoryReadRepository.fileOf(db, ctx, datasetId);
            its.push({ datasetId, name: file?.sourceFileName ?? null, sha256: file?.sourceFileSha256 ?? null });
        }
        return { run: found, files: its, decidedUntil: await AuditInventoryJudgementRepository.lastDecidedAt(db, ctx, found.id), view: await toMarginView(db, ctx, found) };
    });
    const madeAt = new Date();
    const rows = Object.fromEntries(MARGIN_OUTCOMES.map((outcome) => [outcome, [] as MarginResultRow[]])) as MarginBook['rows'];
    for (const outcome of MARGIN_OUTCOMES) {
        const stored = outcome === 'LISTED' ? view.figures.listed : (view.figures.found?.[outcome]?.kept ?? 0);
        const wanted = most === undefined ? stored : Math.min(stored, most);
        for (let left = wanted; left > 0; left -= ROWS_AT_A_TIME) {
            const after = rows[outcome].at(-1)?.rank ?? 0;
            const take = Math.min(left, ROWS_AT_A_TIME);
            rows[outcome].push(
                ...(await runInTenantContext(ctx, async (db) => toMarginRows(db, ctx, run, await AuditInventoryRunRepository.results(db, ctx, run.id, outcome, after, take), false, decidedUntil))),
            );
        }
    }
    const { client, firm } = await readPartyNames(ctx.tenantId);
    return { client, firm, view, rows, files, madeAt, auditId: run.auditId };
}

interface Words {
    /** Of this file. */
    t: WorkspaceTranslator;
    /** Of the pages of a margin. */
    tRun: WorkspaceTranslator;
}
type Row = [what: string, value: XlsxCell];

/** The rate as the page gives it, or why it gives none. */
export function rateCell(figure: MarginFigure, tRun: WorkspaceTranslator): XlsxCell {
    const { percent, why } = marginPercent(figure);
    return percent === null ? tRun(`run.marginNotGiven.${why ?? 'COST_INCOMPLETE'}`) : amountCell(percent);
}

/** The margin as the page gives it: none where the run stored none. */
const marginCell = (figure: MarginFigure): XlsxCell => amountCell(figure.margin);

function figureColumns<R>({ t }: Words, currency: string | null, of: (row: R) => MarginFigure, tRun: WorkspaceTranslator): Array<Column<R>> {
    const money = (key: string) => `${t(`columns.${key}`)}${currency ? `, ${currency}` : ''}`;
    return [
        { key: 'quantity', cell: (row) => amountCell(of(row).quantity) },
        { key: 'revenue', header: money('revenue'), cell: (row) => amountCell(of(row).revenue) },
        { key: 'cost', header: money('cost'), cell: (row) => amountCell(of(row).cost) },
        { key: 'margin', header: money('margin'), cell: (row) => marginCell(of(row)) },
        { key: 'marginPercent', width: 24, wrap: true, cell: (row) => rateCell(of(row), tRun) },
        { key: 'lines', cell: (row) => of(row).lines },
        { key: 'costedLines', cell: (row) => of(row).costedLines },
        { key: 'purchaseCostedLines', cell: (row) => of(row).purchaseCostedLines },
    ];
}

function recordSheet({ view, files, client, firm, madeAt }: MarginBook, { t, tRun }: Words): XlsxSheet {
    const r = (key: string, values?: Record<string, string | number>) => t(`record.${key}`, values);
    const { parameters, figures, list, sources } = view;
    const fileOf = (datasetId: string) => files.find((one) => one.datasetId === datasetId);
    const purchases = sources.find(({ datasetId }) => datasetId === parameters.purchases?.datasetId);
    const rows: Row[] = [
        [r('client'), client],
        [r('firm'), firm ?? ''],
        [r('audit'), view.audit.title],
        [r('name'), tRun('name', { number: view.number })],
        [r('sales'), `${list.label}, ${list.day}`],
        [r('salesFile'), fileOf(list.datasetId)?.name ?? ''],
        [r('salesHash'), fileOf(list.datasetId)?.sha256 ?? ''],
        [r('currency'), list.currency ?? ''],
        [r('vatRate'), parameters.vatRate === null ? r('vatNotIncluded') : amountCell(parameters.vatRate)],
        ...(purchases
            ? ([
                  [r('purchases'), purchases.label],
                  [r('purchasesFile'), fileOf(purchases.datasetId)?.name ?? ''],
                  [r('purchasesHash'), fileOf(purchases.datasetId)?.sha256 ?? ''],
                  [r('purchasesVatRate'), parameters.purchases === null || parameters.purchases.vatRate === null ? r('vatNotIncluded') : amountCell(parameters.purchases.vatRate)],
              ] as Row[])
            : ([[r('purchases'), r('noPurchases')]] as Row[])),
        [r('period'), tRun(`period.${parameters.period}`)],
        [r('groups'), parameters.groups === null ? r('allGroups') : parameters.groups.map((group) => group ?? tRun('noGroup')).join(', ')],
        ...(parameters.thresholds
            ? ([
                  [r('thinPercent'), amountCell(parameters.thresholds.thinPercent)],
                  [r('sharpPoints'), amountCell(parameters.thresholds.sharpPoints)],
              ] as Row[])
            : ([[r('thresholds'), tRun('found.notWorkedOut')]] as Row[])),
        [r('yours'), tRun('yours')],
        ...view.warnings.map((warning): Row => [r('warning'), tRun(`run.warning.${warning}`)]),
        [r('items'), figures.all.items],
        [r('groupsCount'), figures.all.groups],
        [r('revenue'), amountCell(figures.all.revenue)],
        [r('cost'), amountCell(figures.all.cost)],
        [r('margin'), marginCell(figures.all)],
        [r('marginPercent'), rateCell(figures.all, tRun)],
        [r('lines'), figures.all.lines],
        [r('costedLines'), figures.all.costedLines],
        [r('purchaseCostedLines'), figures.all.purchaseCostedLines],
        ...MARGIN_FOUND.flatMap((outcome): Row[] =>
            figures.found
                ? [
                      [`${tRun(`outcome.${outcome}`)}: ${r('found')}`, figures.found[outcome].items],
                      [`${tRun(`outcome.${outcome}`)}: ${r('shortfall')}`, amountCell(figures.found[outcome].shortfall)],
                      [`${tRun(`outcome.${outcome}`)}: ${r('kept')}`, figures.found[outcome].kept],
                  ]
                : [],
        ),
        [r('listed'), figures.listed],
        [r('reconciled'), tRun(`reconcile.state.${view.reconciled.state}`)],
        [r('madeBy'), `${nameOf(view.madeBy)}, ${atUtc(view.madeAt)}`],
        ...(view.setAside
            ? ([[r('setAside'), `${nameOf(view.setAside.by)}, ${atUtc(view.setAside.at)}: ${tRun(`aside.code.${view.setAside.code}`)}${view.setAside.note ? `. ${view.setAside.note}` : ''}`]] as Row[])
            : []),
        ...(view.formulasChanged ? ([[r('warning'), tRun('run.formulasChanged')]] as Row[]) : []),
        [r('exportedAt'), atUtc(madeAt.toISOString())],
    ];
    return {
        name: t('sheets.record'),
        columns: [
            { header: t('columns.what'), width: 48, wrap: true },
            { header: t('columns.value'), width: 70, wrap: true },
        ],
        rows,
    };
}

function periodsSheet({ view }: MarginBook, words: Words): XlsxSheet {
    const { t, tRun } = words;
    return sheetOf(
        { t },
        'periods',
        [
            { key: 'startOn', cell: (row) => row.startOn },
            { key: 'endOn', cell: (row) => row.endOn },
            { key: 'partial', cell: (row) => (row.partial ? t('yes') : '') },
            ...figureColumns<(typeof view.figures.periods)[number]>(words, view.list.currency, (row) => row, tRun),
        ],
        view.figures.periods,
    );
}

function groupsSheet({ view }: MarginBook, words: Words): XlsxSheet {
    const { t, tRun } = words;
    type GroupRow = { name: string; items: number | null; all: MarginFigure };
    const rows: GroupRow[] = [
        ...view.figures.groups.map((group): GroupRow => ({ name: group.group ?? tRun('noGroup'), items: group.items ?? null, all: group.all })),
        ...(view.figures.otherGroups ? [{ name: tRun('run.otherGroups', { count: view.figures.otherGroups.groups }), items: null, all: view.figures.otherGroups.all }] : []),
    ];
    return sheetOf(
        { t },
        'groups',
        [{ key: 'group', width: 28, wrap: true, cell: (row) => row.name }, { key: 'items', cell: (row) => row.items }, ...figureColumns<GroupRow>(words, view.list.currency, (row) => row.all, tRun)],
        rows,
    );
}

/** Of each group, each period: one row per cell, as the group's sheet on the page reads them. */
function groupPeriodsSheet({ view }: MarginBook, words: Words): XlsxSheet {
    const { t, tRun } = words;
    const rows = view.figures.groups.flatMap((group) => group.periods.map((cell) => ({ name: group.group ?? tRun('noGroup'), cell })));
    return sheetOf(
        { t },
        'groupPeriods',
        [
            { key: 'group', width: 28, wrap: true, cell: (row) => row.name },
            { key: 'startOn', cell: (row) => row.cell.startOn },
            ...figureColumns<(typeof rows)[number]>(words, view.list.currency, (row) => row.cell, tRun),
        ],
        rows,
    );
}

function productColumns(words: Words): Array<Column<MarginResultRow>> {
    return [
        { key: 'rank', cell: (row) => row.rank },
        { key: 'code', width: 18, cell: (row) => row.code },
        { key: 'name', width: 36, wrap: true, cell: (row) => row.name },
        { key: 'group', width: 18, cell: (row) => row.group ?? words.tRun('noGroup') },
        { key: 'unit', cell: (row) => row.unit },
    ];
}

function productsSheet({ view, rows }: MarginBook, words: Words): XlsxSheet {
    return sheetOf({ t: words.t }, 'products', [...productColumns(words), ...figureColumns<MarginResultRow>(words, view.list.currency, (row) => row, words.tRun)], rows.LISTED);
}

function productPeriodsSheet({ view, rows }: MarginBook, words: Words): XlsxSheet {
    const cells = rows.LISTED.flatMap((row) => row.periods.map((cell) => ({ row, cell })));
    return sheetOf(
        { t: words.t },
        'productPeriods',
        [
            { key: 'code', width: 18, cell: ({ row }) => row.code },
            { key: 'name', width: 36, wrap: true, cell: ({ row }) => row.name },
            { key: 'startOn', cell: ({ cell }) => cell.startOn },
            ...figureColumns<(typeof cells)[number]>(words, view.list.currency, ({ cell }) => cell, words.tRun),
        ],
        cells,
    );
}

function foundSheet({ view, rows }: MarginBook, words: Words, outcome: MarginFound): XlsxSheet {
    const { t, tRun } = words;
    const last = (row: MarginResultRow) => row.decisions.at(-1);
    const sheet = sheetOf(
        { t },
        'products',
        [
            ...productColumns(words),
            ...figureColumns<MarginResultRow>(words, view.list.currency, (row) => row, tRun),
            { key: 'shortfall', header: `${t('columns.shortfall')}${view.list.currency ? `, ${view.list.currency}` : ''}`, cell: (row) => amountCell(row.shortfall) },
            ...(outcome === 'BELOW_COST' ? [{ key: 'belowCostLines', cell: (row: MarginResultRow) => row.belowCostLines }] : []),
            ...(outcome === 'SHARP_MOVE'
                ? [
                      { key: 'movedFrom', cell: (row: MarginResultRow) => row.movedFromOn },
                      { key: 'movedTo', cell: (row: MarginResultRow) => row.movedToOn },
                  ]
                : []),
            { key: 'decision', width: 32, wrap: true, cell: (row) => (last(row) ? tRun(`decision.${last(row)!.code}`) : '') },
            { key: 'explained', cell: (row) => amountCell(last(row)?.explained ?? null) },
            { key: 'left', cell: (row) => amountCell(row.left) },
            { key: 'note', width: 50, wrap: true, cell: (row) => last(row)?.note ?? '' },
        ],
        rows[outcome],
    );
    return { ...sheet, name: tRun(`outcome.${outcome}`).slice(0, 31) };
}

function decisionsSheet({ rows }: MarginBook, { t, tRun }: Words): XlsxSheet {
    const all = MARGIN_FOUND.flatMap((outcome) => rows[outcome].flatMap((row) => row.decisions.map((decision) => ({ row, decision }))));
    return sheetOf(
        { t },
        'decisions',
        [
            { key: 'outcome', width: 24, cell: ({ row }) => tRun(`outcome.${row.outcome}`) },
            { key: 'code', width: 18, cell: ({ row }) => row.code },
            { key: 'name', width: 36, wrap: true, cell: ({ row }) => row.name },
            { key: 'number', cell: ({ decision }) => decision.ordinal },
            { key: 'decision', width: 32, wrap: true, cell: ({ decision }) => tRun(`decision.${decision.code}`) },
            { key: 'about', cell: ({ decision }) => amountCell(decision.about) },
            { key: 'explained', cell: ({ decision }) => amountCell(decision.explained) },
            { key: 'note', width: 50, wrap: true, cell: ({ decision }) => decision.note },
            { key: 'by', width: 24, cell: ({ decision }) => nameOf(decision.by) },
            { key: 'at', width: 18, cell: ({ decision }) => atUtc(decision.at) },
        ],
        all,
    );
}

function conclusionsSheet({ view }: MarginBook, { t }: Words): XlsxSheet {
    return sheetOf(
        { t },
        'conclusions',
        [
            { key: 'number', cell: (one) => one.ordinal },
            { key: 'conclusion', width: 70, wrap: true, cell: (one) => one.text },
            { key: 'by', width: 24, cell: (one) => nameOf(one.by) },
            { key: 'at', width: 18, cell: (one) => atUtc(one.at) },
            { key: 'reviewedBy', width: 24, cell: (one) => (one.review ? nameOf(one.review.by) : '') },
            { key: 'reviewedAt', width: 18, cell: (one) => (one.review ? atUtc(one.review.at) : '') },
            { key: 'standing', width: 32, wrap: true, cell: (one) => t(`columns.${one !== view.conclusions[0] ? 'replaced' : view.conclusionOutOfDate ? 'lastOld' : 'last'}`) },
        ],
        [...view.conclusions].reverse(),
    );
}

/** Whether it adds up, check by check, as the page says it (8H). */
function reconcileSheet({ view }: MarginBook, { t, tRun }: Words): XlsxSheet {
    const made = (one: MarginCheckResult) => (one.state === 'NOT_CHECKED' ? null : one);
    return sheetOf(
        { t },
        'reconcile',
        [
            { key: 'check', width: 56, wrap: true, cell: (one: MarginCheckResult) => tRun(`reconcile.check.${one.check}`) },
            { key: 'state', width: 16, cell: (one) => tRun(`reconcile.badge.${one.state}`) },
            { key: 'runLines', cell: (one) => made(one)?.run.lines ?? '' },
            { key: 'runAmount', width: 18, cell: (one) => amountCell(made(one)?.run.amount ?? null) },
            { key: 'againstLines', cell: (one) => made(one)?.against.lines ?? '' },
            { key: 'againstAmount', width: 18, cell: (one) => amountCell(made(one)?.against.amount ?? null) },
            { key: 'notChecked', width: 60, wrap: true, cell: (one) => (one.state === 'NOT_CHECKED' ? tRun(`reconcile.notChecked.${one.why}`) : '') },
        ],
        view.reconciled.checks,
    );
}

/** The sheets of one margin, in the order the file has them. Pure, so a test reads them without a file. */
export function marginSheets(book: MarginBook, words: Words): XlsxSheet[] {
    return [
        recordSheet(book, words),
        reconcileSheet(book, words),
        periodsSheet(book, words),
        groupsSheet(book, words),
        groupPeriodsSheet(book, words),
        productsSheet(book, words),
        productPeriodsSheet(book, words),
        ...MARGIN_FOUND.filter((outcome) => book.rows[outcome].length > 0).map((outcome) => foundSheet(book, words, outcome)),
        decisionsSheet(book, words),
        conclusionsSheet(book, words),
    ];
}

export async function marginWorkbookWords(locale: Locale): Promise<Words> {
    const [t, tRun] = await Promise.all([workspaceTranslator(locale, 'workspaceText.reports.marginWorkbook'), workspaceTranslator(locale, 'auditProfitability')]);
    return { t, tRun };
}

/** The workbook of one margin. */
export async function exportMarginRun(ctx: RequestContext, runId: string, locale: Locale): Promise<{ bytes: Uint8Array; fileName: string }> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    const book = await readMarginBook(ctx, runId);
    const bytes = await writeXlsx(marginSheets(book, await marginWorkbookWords(locale)));
    const { id, number: of } = book.view;
    const lines = Object.values(book.rows).reduce((sum, its) => sum + its.length, 0);
    await runInTenantContext(ctx, (db) =>
        logEvent(db, ctx, {
            action: 'INVENTORY_EXPORTED',
            entityType: 'AuditInventoryRun',
            entityId: id,
            detailsJson: { category: 'custom', event: 'inventory_exported', auditId: book.auditId, what: 'MARGIN_WORKBOOK', number: of, lines },
        }),
    );
    return { bytes, fileName: `margin-${of}.xlsx` };
}
