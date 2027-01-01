/**
 * AN AGEING AS A SPREADSHEET (Infleqt Audit 7d), for the audit file: what was aged from
 * what and how, with the fingerprints of the files; every figure; the listed items of each
 * outcome with both of their dates; every decision; every conclusion and review. It can be
 * made of a completed audit and of a run set aside too: it changes nothing.
 *
 * Read in parts, as a valuation's file is (`audit-inventory-run-export.ts`): a decision
 * made meanwhile is left out, so every sheet says the same. Nothing runs as a formula.
 * Worded in the exporter's language. Fieldwork. Audit edition only.
 */
import { NOT_IN_EDITION } from '@/lib/edition/edition';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { runInTenantContext } from '@/lib/db-context';
import { forbidden, notFound } from '@/lib/errors/types';
import { readPartyNames } from '@/lib/edition/party-names';
import { AGEING_OUTCOMES, type AgeingOutcome } from '@/lib/audit-inventory/ageing';
import { workspaceTranslator, type WorkspaceTranslator } from '@/lib/i18n/workspace-text';
import type { Locale } from '@/lib/locale-constants';
import { writeXlsx, type XlsxCell, type XlsxSheet } from '@/lib/xlsx/write-xlsx';
import { assertCanRecordInventory } from '../policies/audit-inventory.policies';
import { AuditInventoryJudgementRepository } from '../repositories/AuditInventoryJudgementRepository';
import { AuditInventoryReadRepository } from '../repositories/AuditInventoryReadRepository';
import { AuditInventoryRunRepository } from '../repositories/AuditInventoryRunRepository';
import { logEvent } from '../events/audit';
import { toAgeingRows, toAgeingView, type AgeingResultRow, type AgeingRunView } from '../services/audit-inventory-ageing-runs';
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
    /** Of the pages of an ageing. */
    tRun: WorkspaceTranslator;
    /** Of the pages of an import. */
    tData: WorkspaceTranslator;
    number: (value: number) => string;
}
interface Workbook {
    client: string;
    firm: string | null;
    view: AgeingRunView;
    files: Array<{ datasetId: string; name: string | null; sha256: string | null }>;
    rows: Record<AgeingOutcome, AgeingResultRow[]>;
    madeAt: Date;
}
type Row = [what: string, value: XlsxCell];

function recordSheet({ view, files, client, firm, madeAt }: Workbook, { t, tRun, tData, number }: Words): XlsxSheet {
    const r = (key: string, values?: Record<string, string | number>) => t(`record.${key}`, values);
    const { parameters, figures, list, sources } = view;
    const fileOf = (datasetId: string) => files.find((one) => one.datasetId === datasetId);
    const rows: Row[] = [
        [r('client'), client],
        [r('firm'), firm ?? ''],
        [r('audit'), view.audit.title],
        [r('name'), tRun('name', { number: view.number })],
        [r('list'), `${list.label}, ${list.day}`],
        [r('listFile'), fileOf(list.datasetId)?.name ?? ''],
        [r('listHash'), fileOf(list.datasetId)?.sha256 ?? ''],
        [r('groups'), parameters.groups === null ? tRun('form.allGroups') : parameters.groups.map((group) => group ?? tRun('noGroup')).join(', ')],
        [r('source'), tRun(`form.source.${parameters.source.from}`)],
        ...sources.flatMap(({ datasetId, label, day }): Row[] => [
            [r('movements'), `${label}, ${day}`],
            [r('movementsFile'), fileOf(datasetId)?.name ?? ''],
            [r('movementsHash'), fileOf(datasetId)?.sha256 ?? ''],
        ]),
        ...(parameters.source.from === 'MOVEMENTS'
            ? ([
                  [r('basis'), tRun(`form.basisOf.${parameters.source.basis}`)],
                  [r('leftOut'), parameters.source.leftOut.length === 0 ? r('none') : parameters.source.leftOut.map((type) => type ?? tRun('form.noType')).join(', ')],
              ] as Row[])
            : []),
        [r('slowDays'), parameters.slowDays],
        [r('obsoleteDays'), parameters.obsoleteDays],
        [r('yearsLimit'), amountCell(parameters.yearsLimit)],
        [r('thresholdsYours'), tRun('yours')],
        ...view.warnings.map((warning): Row => [r('warning'), tRun(`warning.${warning}`)]),
        [r('all'), figures.all.items],
        [r('allValue'), amountCell(figures.all.value)],
        [r('moving'), figures.moving.items],
        ...(['OBSOLETE', 'SLOW', 'MANY_YEARS_OF_STOCK'] as const).flatMap((outcome): Row[] => [
            [`${tRun(`outcome.${outcome}`)}: ${r('items')}`, figures.found[outcome].items],
            [`${tRun(`outcome.${outcome}`)}: ${r('value')}`, amountCell(figures.found[outcome].value)],
        ]),
        [r('obsoleteUnknown'), figures.obsoleteUnknown.items],
        [r('atLeast'), figures.atLeast],
        ...figures.notTested.map(({ why, items }): Row => [`${tRun('outcome.NOT_TESTED')}: ${tRun(`why.${why}`)}`, items]),
        [r('unknown'), figures.unknown],
        [r('nothingInStock'), figures.nothingInStock],
        ...(figures.leftOut ? ([[r('leftOutLines'), figures.leftOut.lines], [r('leftOutQuantity'), amountCell(figures.leftOut.quantity)]] as Row[]) : []),
        [r('movedAfter'), figures.movedAfter],
        [r('firstDay'), figures.firstDay ?? ''],
        [r('lastDay'), figures.lastDay ?? ''],
        [r('yearDays'), figures.yearDays ?? r('yearsNotWorkedOut')],
        [r('madeBy'), `${nameOf(view.madeBy)}, ${atUtc(view.madeAt)}`],
        ...reopenedRows(view.requestsReopened, tData),
        ...(view.setAside ? ([[r('setAside'), `${nameOf(view.setAside.by)}, ${atUtc(view.setAside.at)}: ${tRun(`aside.code.${view.setAside.code}`)}${view.setAside.note ? `. ${view.setAside.note}` : ''}`]] as Row[]) : []),
        [r('exportedAt'), atUtc(madeAt.toISOString())],
        [r('listed'), AGEING_OUTCOMES.map((outcome) => `${tRun(`outcome.${outcome}`)}: ${number(figures.listed[outcome])}`).join('; ')],
    ];
    return { name: t('sheets.record'), columns: [{ header: t('columns.what'), width: 48, wrap: true }, { header: t('columns.value'), width: 70, wrap: true }], rows };
}

function outcomeSheet({ view, rows }: Workbook, { t, tRun }: Words, outcome: AgeingOutcome): XlsxSheet {
    const last = (row: AgeingResultRow) => row.decisions.at(-1);
    const columns: Array<Column<AgeingResultRow>> = [
        { key: 'rank', cell: (row) => row.rank },
        { key: 'code', width: 18, cell: (row) => row.code },
        { key: 'name', width: 36, wrap: true, cell: (row) => row.name },
        { key: 'group', width: 18, cell: (row) => row.group },
        { key: 'unit', cell: (row) => row.unit },
        { key: 'quantity', cell: (row) => amountCell(row.quantity) },
        { key: 'value', header: `${t('columns.value')}${view.list.currency ? `, ${view.list.currency}` : ''}`, cell: (row) => amountCell(row.value) },
        { key: 'lastOut', cell: (row) => row.lastOutOn },
        { key: 'lastMovement', cell: (row) => row.lastMovementOn },
        { key: 'agedFrom', cell: (row) => row.agedFromOn },
        { key: 'age', cell: (row) => row.ageDays },
        { key: 'atLeast', cell: (row) => (row.ageAtLeast ? t('yes') : '') },
        { key: 'receivedSince', cell: (row) => amountCell(row.receivedSince) },
        { key: 'issuedInYear', cell: (row) => amountCell(row.issuedInYear) },
        { key: 'years', cell: (row) => amountCell(row.yearsOfStock) },
        ...(outcome === 'NOT_TESTED' ? [{ key: 'whyNot', width: 40, wrap: true, cell: (row: AgeingResultRow) => (row.whyNot ? tRun(`why.${row.whyNot}`) : '') }] : []),
        { key: 'signs', width: 30, wrap: true, cell: (row) => row.signs.map((sign) => tRun(`sign.${sign}`)).join('. ') },
        ...(outcome === 'NOT_TESTED'
            ? []
            : [
                  { key: 'decision', width: 32, wrap: true, cell: (row: AgeingResultRow) => (last(row) ? tRun(`decision.${last(row)!.code}`) : '') },
                  { key: 'explained', cell: (row: AgeingResultRow) => amountCell(last(row)?.explained ?? null) },
                  { key: 'left', cell: (row: AgeingResultRow) => amountCell(row.left) },
                  { key: 'note', width: 50, wrap: true, cell: (row: AgeingResultRow) => last(row)?.note ?? '' },
              ]),
    ];
    const sheet = sheetOf({ t }, 'items', columns, rows[outcome]);
    return { ...sheet, name: tRun(`outcome.${outcome}`).slice(0, 31) };
}

function decisionsSheet({ rows }: Workbook, { t, tRun }: Words): XlsxSheet {
    const all = AGEING_OUTCOMES.flatMap((outcome) => rows[outcome].flatMap((row) => row.decisions.map((decision) => ({ row, decision }))));
    return sheetOf({ t }, 'decisions', [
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
        if (!found || found.procedure !== 'AGEING') throw notFound('Calculation not found');
        const its: Workbook['files'] = [];
        for (const datasetId of [found.stockDatasetId, ...found.sources.map((source) => source.datasetId)]) {
            const file = await AuditInventoryReadRepository.fileOf(db, ctx, datasetId);
            its.push({ datasetId, name: file?.sourceFileName ?? null, sha256: file?.sourceFileSha256 ?? null });
        }
        return { run: found, files: its, decidedUntil: await AuditInventoryJudgementRepository.lastDecidedAt(db, ctx, found.id), view: await toAgeingView(db, ctx, found) };
    });
    const madeAt = new Date();
    const rows = Object.fromEntries(AGEING_OUTCOMES.map((outcome) => [outcome, [] as AgeingResultRow[]])) as Workbook['rows'];
    for (const outcome of AGEING_OUTCOMES) {
        for (let left = view.figures.listed[outcome]; left > 0; left -= ROWS_AT_A_TIME) {
            const after = rows[outcome].at(-1)?.rank ?? 0;
            rows[outcome].push(...(await runInTenantContext(ctx, async (db) => toAgeingRows(db, ctx, run, await AuditInventoryRunRepository.results(db, ctx, run.id, outcome, after, ROWS_AT_A_TIME), false, decidedUntil))));
        }
    }
    return { view, rows, files, madeAt, auditId: run.auditId };
}

/** The workbook of one ageing. */
export async function exportAgeingRun(ctx: RequestContext, runId: string, locale: Locale): Promise<{ bytes: Uint8Array; fileName: string }> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    const { auditId, ...book } = await readWorkbook(ctx, runId);
    const [t, tRun, tData] = await Promise.all([workspaceTranslator(locale, 'workspaceText.reports.ageingWorkbook'), workspaceTranslator(locale, 'auditInventoryAgeing'), workspaceTranslator(locale, 'auditDatasets')]);
    const plain = new Intl.NumberFormat(locale);
    const words: Words = { t, tRun, tData, number: (value) => plain.format(value) };
    const whole: Workbook = { ...book, ...(await readPartyNames(ctx.tenantId)) };
    const bytes = await writeXlsx([recordSheet(whole, words), ...AGEING_OUTCOMES.filter((outcome) => whole.rows[outcome].length > 0).map((outcome) => outcomeSheet(whole, words, outcome)), decisionsSheet(whole, words), conclusionsSheet(whole, words)]);
    const { id, number: of } = book.view;
    const lines = Object.values(book.rows).reduce((sum, its) => sum + its.length, 0);
    await runInTenantContext(ctx, (db) =>
        logEvent(db, ctx, { action: 'INVENTORY_EXPORTED', entityType: 'AuditInventoryRun', entityId: id, detailsJson: { category: 'custom', event: 'inventory_exported', auditId, what: 'AGEING_WORKBOOK', number: of, lines } }),
    );
    return { bytes, fileName: `ageing-${of}.xlsx` };
}
