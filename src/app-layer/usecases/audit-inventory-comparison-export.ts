/**
 * A COUNT ON ANOTHER DAY AS A SPREADSHEET (Infleqt Audit 7e), for the audit file: which
 * count was brought to which list's day with which movements, with the fingerprints of
 * the files; every figure; every line with what it was counted at, the day it stands at,
 * what was taken off or added and what it comes to; every decision; every conclusion and
 * review. It can be made of a completed audit and of a run set aside too: it changes nothing.
 *
 * Read in parts, as an ageing's file is: a decision made meanwhile is left out, so every
 * sheet says the same. Nothing runs as a formula. Worded in the exporter's language.
 * Fieldwork. Audit edition only.
 */
import { NOT_IN_EDITION } from '@/lib/edition/edition';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { runInTenantContext } from '@/lib/db-context';
import { forbidden, notFound } from '@/lib/errors/types';
import { readPartyNames } from '@/lib/edition/party-names';
import { COMPARISON_OUTCOMES, type ComparisonOutcome } from '@/lib/audit-inventory/count-comparison';
import { workspaceTranslator, type WorkspaceTranslator } from '@/lib/i18n/workspace-text';
import type { Locale } from '@/lib/locale-constants';
import { writeXlsx, type XlsxCell, type XlsxSheet } from '@/lib/xlsx/write-xlsx';
import { assertCanRecordInventory } from '../policies/audit-inventory.policies';
import { AuditInventoryJudgementRepository } from '../repositories/AuditInventoryJudgementRepository';
import { AuditInventoryReadRepository } from '../repositories/AuditInventoryReadRepository';
import { AuditInventoryRunRepository } from '../repositories/AuditInventoryRunRepository';
import { logEvent } from '../events/audit';
import { toComparisonRows, toComparisonView, type ComparisonResultRow, type ComparisonRunView } from '../services/audit-inventory-comparison-runs';
import type { RequestContext } from '../types';
import { amountCell, atUtc, nameOf, reopenedRows, sheetOf, type Column } from './audit-inventory-count-export';

async function assertInEdition(ctx: RequestContext): Promise<void> {
    if ((await readTenantEdition({ tenantId: ctx.tenantId })) !== 'AUDIT') {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }
}

interface Words {
    t: WorkspaceTranslator;
    /** Of the pages of a comparison. */
    tRun: WorkspaceTranslator;
    /** Of the pages of an import. */
    tData: WorkspaceTranslator;
}
interface Workbook {
    client: string;
    firm: string | null;
    view: ComparisonRunView;
    files: Array<{ datasetId: string; name: string | null; sha256: string | null }>;
    rows: Record<ComparisonOutcome, ComparisonResultRow[]>;
    madeAt: Date;
}
type Row = [what: string, value: XlsxCell];

function recordSheet({ view, files, client, firm, madeAt }: Workbook, { t, tRun, tData }: Words): XlsxSheet {
    const r = (key: string, values?: Record<string, string | number>) => t(`record.${key}`, values);
    const { parameters, figures, list, sources, count, projection } = view;
    const fileOf = (datasetId: string) => files.find((one) => one.datasetId === datasetId);
    const rows: Row[] = [
        [r('client'), client],
        [r('firm'), firm ?? ''],
        [r('audit'), view.audit.title],
        [r('name'), tRun('name', { number: view.number })],
        [r('count'), tRun('countName', { number: count.number, label: count.label })],
        [r('countChanged'), view.madeBeforeLastChange ? t('yes') : t('no')],
        [r('list'), `${list.label}, ${list.day}`],
        [r('listOwn'), parameters.listIsCountsOwn ? t('yes') : t('no')],
        [r('listFile'), fileOf(list.datasetId)?.name ?? ''],
        [r('listHash'), fileOf(list.datasetId)?.sha256 ?? ''],
        ...sources.flatMap(({ datasetId, label, day }): Row[] => [
            [r('movements'), `${label}, ${day}`],
            [r('movementsFile'), fileOf(datasetId)?.name ?? ''],
            [r('movementsHash'), fileOf(datasetId)?.sha256 ?? ''],
        ]),
        [r('leftOut'), parameters.leftOut.length === 0 ? r('none') : parameters.leftOut.map((type) => type ?? tRun('form.noType')).join(', ')],
        ...view.warnings.map((warning): Row => [r('warning'), tRun(`warning.${warning}`)]),
        [r('days'), figures.days ? `${figures.days.from} – ${figures.days.to}` : r('noDays')],
        [r('lastDay'), figures.lastDay ?? ''],
        [r('lines'), figures.lines],
        ...COMPARISON_OUTCOMES.flatMap((outcome): Row[] => [
            [`${tRun(`outcome.${outcome}`)}: ${r('linesOf')}`, figures.outcomes[outcome].lines],
            ...(outcome === 'SHORTAGE' || outcome === 'SURPLUS' ? ([[`${tRun(`outcome.${outcome}`)}: ${r('value')}`, amountCell(figures.outcomes[outcome].value)]] as Row[]) : []),
        ]),
        ...figures.notCompared.map(({ why, lines }): Row => [`${tRun('outcome.NOT_COMPARED')}: ${tRun(`why.${why}`)}`, lines]),
        ...figures.comparedBy.map(({ by, lines }): Row => [`${r('comparedBy')}: ${tRun(`by.${by}`)}`, lines]),
        [r('usedLines'), figures.used.lines],
        [r('usedValue'), amountCell(figures.used.value)],
        [r('notTested'), r('notTestedSaid')],
        [r('leftOutLines'), figures.leftOut.lines],
        [r('leftOutQuantity'), amountCell(figures.leftOut.quantity)],
        [r('firstDayReceipts'), figures.firstDayReceipts],
        [r('projection'), projection === null ? r('projectionNone') : projection.why !== null ? tRun(`projection.why.${projection.why}`) : amountCell(projection.after!.total)],
        ...(projection?.after?.limit ? ([[r('limit'), amountCell(projection.after.limit.amount)]] as Row[]) : []),
        [r('madeBy'), `${nameOf(view.madeBy)}, ${atUtc(view.madeAt)}`],
        ...reopenedRows(view.requestsReopened, tData),
        ...(view.setAside ? ([[r('setAside'), `${nameOf(view.setAside.by)}, ${atUtc(view.setAside.at)}: ${tRun(`aside.code.${view.setAside.code}`)}${view.setAside.note ? `. ${view.setAside.note}` : ''}`]] as Row[]) : []),
        [r('exportedAt'), atUtc(madeAt.toISOString())],
    ];
    return { name: t('sheets.record'), columns: [{ header: t('columns.what'), width: 48, wrap: true }, { header: t('columns.value'), width: 70, wrap: true }], rows };
}

function outcomeSheet({ view, rows }: Workbook, { t, tRun }: Words, outcome: ComparisonOutcome): XlsxSheet {
    const last = (row: ComparisonResultRow) => row.decisions.at(-1);
    const decidable = outcome === 'SHORTAGE' || outcome === 'SURPLUS';
    const columns: Array<Column<ComparisonResultRow>> = [
        { key: 'rank', cell: (row) => row.rank },
        { key: 'code', width: 18, cell: (row) => row.code },
        { key: 'name', width: 36, wrap: true, cell: (row) => row.name },
        { key: 'place', width: 18, cell: (row) => row.place },
        { key: 'unit', cell: (row) => row.unit },
        { key: 'counted', cell: (row) => amountCell(row.counted) },
        { key: 'edgeOn', cell: (row) => row.edgeOn },
        { key: 'adjusted', cell: (row) => amountCell(row.adjusted) },
        { key: 'moved', cell: (row) => amountCell(row.moved) },
        { key: 'atListDay', cell: (row) => amountCell(row.atListDay) },
        { key: 'listQuantity', cell: (row) => amountCell(row.listQuantity) },
        { key: 'difference', cell: (row) => amountCell(row.difference) },
        { key: 'differenceValue', header: `${t('columns.differenceValue')}${view.list.currency ? `, ${view.list.currency}` : ''}`, cell: (row) => amountCell(row.differenceValue) },
        { key: 'comparedBy', width: 24, cell: (row) => (row.comparedBy ? tRun(`by.${row.comparedBy}`) : '') },
        ...(outcome === 'NOT_COMPARED' ? [{ key: 'whyNot', width: 40, wrap: true, cell: (row: ComparisonResultRow) => (row.whyNot ? tRun(`why.${row.whyNot}`) : '') }] : []),
        { key: 'signs', width: 30, wrap: true, cell: (row) => row.signs.map((sign) => tRun(`sign.${sign}`)).join('. ') },
        ...(decidable
            ? [
                  { key: 'decision', width: 32, wrap: true, cell: (row: ComparisonResultRow) => (last(row) ? tRun(`decision.${last(row)!.code}`) : '') },
                  { key: 'explained', cell: (row: ComparisonResultRow) => amountCell(last(row)?.explained ?? null) },
                  { key: 'left', cell: (row: ComparisonResultRow) => amountCell(row.left) },
                  { key: 'note', width: 50, wrap: true, cell: (row: ComparisonResultRow) => last(row)?.note ?? '' },
              ]
            : []),
    ];
    const sheet = sheetOf({ t }, 'lines', columns, rows[outcome]);
    return { ...sheet, name: tRun(`outcome.${outcome}`).slice(0, 31) };
}

function decisionsSheet({ rows }: Workbook, { t, tRun }: Words): XlsxSheet {
    const all = COMPARISON_OUTCOMES.flatMap((outcome) => rows[outcome].flatMap((row) => row.decisions.map((decision) => ({ row, decision }))));
    return sheetOf({ t }, 'decisions', [
        { key: 'outcome', width: 24, cell: ({ row }) => tRun(`outcome.${row.outcome}`) },
        { key: 'code', width: 18, cell: ({ row }) => row.code },
        { key: 'place', width: 18, cell: ({ row }) => row.place },
        { key: 'number', cell: ({ decision }) => decision.ordinal },
        { key: 'decision', width: 32, wrap: true, cell: ({ decision }) => tRun(`decision.${decision.code}`) },
        { key: 'about', cell: ({ decision }) => amountCell(decision.about) },
        { key: 'explained', cell: ({ decision }) => amountCell(decision.explained) },
        { key: 'note', width: 50, wrap: true, cell: ({ decision }) => decision.note },
        { key: 'by', width: 24, cell: ({ decision }) => nameOf(decision.by) },
        { key: 'at', width: 18, cell: ({ decision }) => atUtc(decision.at) },
    ], all);
}

function conclusionsSheet({ view }: Workbook, { t }: Words): XlsxSheet {
    return sheetOf({ t }, 'conclusions', [
        { key: 'number', cell: (one) => one.ordinal },
        { key: 'conclusion', width: 70, wrap: true, cell: (one) => one.text },
        { key: 'by', width: 24, cell: (one) => nameOf(one.by) },
        { key: 'at', width: 18, cell: (one) => atUtc(one.at) },
        { key: 'reviewedBy', width: 24, cell: (one) => (one.review ? nameOf(one.review.by) : '') },
        { key: 'reviewedAt', width: 18, cell: (one) => (one.review ? atUtc(one.review.at) : '') },
        { key: 'standing', width: 32, wrap: true, cell: (one) => t(`columns.${one !== view.conclusions[0] ? 'replaced' : view.conclusionOutOfDate ? 'lastOld' : 'last'}`) },
    ], [...view.conclusions].reverse());
}

const ROWS_AT_A_TIME = 1_000;

async function readWorkbook(ctx: RequestContext, runId: string): Promise<Omit<Workbook, 'client' | 'firm'> & { auditId: string }> {
    const { run, view, files, decidedUntil } = await runInTenantContext(ctx, async (db) => {
        const found = await AuditInventoryRunRepository.get(db, ctx, runId);
        if (!found || found.procedure !== 'COUNT_COMPARISON') throw notFound('Calculation not found');
        const its: Workbook['files'] = [];
        for (const datasetId of [found.stockDatasetId, ...found.sources.map((source) => source.datasetId)]) {
            const file = await AuditInventoryReadRepository.fileOf(db, ctx, datasetId);
            its.push({ datasetId, name: file?.sourceFileName ?? null, sha256: file?.sourceFileSha256 ?? null });
        }
        return { run: found, files: its, decidedUntil: await AuditInventoryJudgementRepository.lastDecidedAt(db, ctx, found.id), view: await toComparisonView(db, ctx, found) };
    });
    const madeAt = new Date();
    const rows = Object.fromEntries(COMPARISON_OUTCOMES.map((outcome) => [outcome, [] as ComparisonResultRow[]])) as Workbook['rows'];
    for (const outcome of COMPARISON_OUTCOMES) {
        for (let left = view.figures.outcomes[outcome].lines; left > 0; left -= ROWS_AT_A_TIME) {
            const after = rows[outcome].at(-1)?.rank ?? 0;
            rows[outcome].push(...(await runInTenantContext(ctx, async (db) => toComparisonRows(db, ctx, run, await AuditInventoryRunRepository.results(db, ctx, run.id, outcome, after, ROWS_AT_A_TIME), false, decidedUntil))));
        }
    }
    return { view, rows, files, madeAt, auditId: run.auditId };
}

/** The workbook of one count compared on another day. */
export async function exportComparisonRun(ctx: RequestContext, runId: string, locale: Locale): Promise<{ bytes: Uint8Array; fileName: string }> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    const { auditId, ...book } = await readWorkbook(ctx, runId);
    const [t, tRun, tData] = await Promise.all([workspaceTranslator(locale, 'workspaceText.reports.comparisonWorkbook'), workspaceTranslator(locale, 'auditInventoryComparison'), workspaceTranslator(locale, 'auditDatasets')]);
    const words: Words = { t, tRun, tData };
    const whole: Workbook = { ...book, ...(await readPartyNames(ctx.tenantId)) };
    const bytes = await writeXlsx([recordSheet(whole, words), ...COMPARISON_OUTCOMES.filter((outcome) => whole.rows[outcome].length > 0).map((outcome) => outcomeSheet(whole, words, outcome)), decisionsSheet(whole, words), conclusionsSheet(whole, words)]);
    const { id, number: of } = book.view;
    const lines = Object.values(book.rows).reduce((sum, its) => sum + its.length, 0);
    await runInTenantContext(ctx, (db) =>
        logEvent(db, ctx, { action: 'INVENTORY_EXPORTED', entityType: 'AuditInventoryRun', entityId: id, detailsJson: { category: 'custom', event: 'inventory_exported', auditId, what: 'COMPARISON_WORKBOOK', number: of, lines } }),
    );
    return { bytes, fileName: `count-comparison-${of}.xlsx` };
}
