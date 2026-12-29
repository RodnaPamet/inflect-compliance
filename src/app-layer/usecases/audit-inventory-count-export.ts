/**
 * A TEST COUNT AS A SPREADSHEET (Infleqt Audit 7b-2), for the audit file: how the lines
 * were drawn, with the steps to draw them again from the client's file, the results and
 * what was concluded; every line; every number that was typed; every decision; and every
 * draw made from the same list. It can be made of a completed audit and of a count set
 * aside too: it changes nothing.
 *
 *   - A number of more than 15 digits is written as text, because a spreadsheet would
 *     change it. Every text is an inline string, so nothing in it runs as a formula
 *     (`writeXlsx`).
 *   - It is the desk's file: the figures of the book are in it. The blind sheet is
 *     `usecases/audit-inventory-count-print.ts`'s.
 *
 * Worded in the exporter's language. Fieldwork. Audit edition only.
 */
import { runInTenantContext } from '@/lib/db-context';
import { forbidden } from '@/lib/errors/types';
import { NOT_IN_EDITION } from '@/lib/edition/edition';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { recipeOf } from '@/lib/audit-inventory/draw-recipe';
import { ERRORS_JUDGED_MAX } from '@/lib/audit-inventory/factors';
import type { ProjectedFigures } from '@/lib/audit-inventory/results';
import { workspaceTranslator, type WorkspaceTranslator } from '@/lib/i18n/workspace-text';
import type { Locale } from '@/lib/locale-constants';
import { writeXlsx, type XlsxCell, type XlsxColumn, type XlsxSheet } from '@/lib/xlsx/write-xlsx';
import { assertCanRecordInventory } from '../policies/audit-inventory.policies';
import { logEvent } from '../events/audit';
import type { Person } from '../services/audit-inventory-records';
import type { RequestContext } from '../types';
import { getInventoryCountResults, type CountResultsView, type DecisionView, type ResultEntry, type ResultLine } from './audit-inventory-count-results';
import { getInventoryCount, type CountLineView, type CountView } from './audit-inventory-counts';

async function assertInEdition(ctx: RequestContext): Promise<void> {
    if ((await readTenantEdition({ tenantId: ctx.tenantId })) !== 'AUDIT') {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }
}

/** What a spreadsheet keeps of a number. */
const DIGITS_KEPT = 15;

/** Decimal text as a cell: a number where a spreadsheet keeps every digit of it, else the text. */
export function amountCell(amount: string | null): XlsxCell {
    if (amount === null) return null;
    return amount.replace(/^-?0*\.?0*|\./g, '').length > DIGITS_KEPT ? amount : Number(amount);
}

interface Words {
    /** Of this file. */
    t: WorkspaceTranslator;
    /** Of the pages of a count. */
    tCount: WorkspaceTranslator;
    field: WorkspaceTranslator;
    locale: Locale;
}
interface Workbook {
    client: string;
    firm: string | null;
    view: CountView;
    results: CountResultsView;
    madeAt: Date;
}

const atUtc = (iso: string) => iso.slice(0, 16).replace('T', ' ');
const nameOf = ({ name }: Person) => name ?? '';

interface Column<R> {
    key: string;
    width?: number;
    wrap?: boolean;
    cell: (row: R) => XlsxCell;
}
function sheetOf<R>({ t }: Words, name: string, columns: ReadonlyArray<Column<R>>, rows: readonly R[]): XlsxSheet {
    return { name: t(`sheets.${name}`), columns: columns.map(({ key, width, wrap }): XlsxColumn => ({ header: t(`columns.${key}`), width, wrap })), rows: rows.map((row) => columns.map(({ cell }) => cell(row))) };
}

// ─── Record ───

type Row = [what: string, value: XlsxCell];

function howItWasDrawn({ view }: Workbook, words: Words): Row[] {
    const { t, tCount, field, locale } = words;
    const { draw, list } = view;
    const r = (key: string, values?: Record<string, string | number>) => t(`record.${key}`, values);
    if (!draw || !list) return [[r('method'), tCount(`method.${view.method}`)], ...view.places.map((place): Row => [r('place'), place || r('noPlace')])];
    const { reading } = draw;
    const [wide, plain] = [{ minimumFractionDigits: 0, maximumFractionDigits: 6 }, new Intl.NumberFormat(locale)];
    const steps = recipeOf(view, {
        t: tCount,
        field,
        number: (value) => plain.format(value),
        decimal: (value, digits = 0) => new Intl.NumberFormat(locale, { ...wide, minimumFractionDigits: digits }).format(value as unknown as number),
    }, locale);
    return [
        [r('file'), draw.file?.name ?? null],
        [r('fileHash'), draw.file?.sha256 ?? null],
        ...(reading
            ? ([
                  ...(reading.sheet === null ? [] : [[r('sheet'), reading.sheet]]),
                  [r('headerLine'), reading.headerLine],
                  [r('firstLine'), reading.firstLine ?? reading.headerLine + 1],
                  [r('lastLine'), reading.lastLine ?? r('toEnd')],
                  [r('leftOutRows'), reading.leftOutAbove + reading.leftOutBelow],
                  ...reading.columns.map(({ field: name, column, header }) => [r('column', { field: field(name) }), r('columnIs', { column, header })]),
              ] as Row[])
            : []),
        [r('list'), list.label],
        [r('listHash'), list.contentHash],
        [r('listDay'), list.day],
        [r('currency'), list.currency],
        [r('unit'), r(draw.byPlace ? 'unitPlace' : 'unitItem')],
        ...(view.places.length === 0 ? [[r('place'), r('allPlaces')] as Row] : view.places.map((place): Row => [r('place'), place || r('noPlace')])),
        [r('method'), tCount(`method.${view.method}`)],
        [r('methodVersion'), draw.methodVersion],
        ...(view.method === 'VALUE' ? ([[r('tolerable'), amountCell(draw.tolerable)], [r('certainty'), draw.certainty], [r('factor'), amountCell(draw.factor)]] as Row[]) : []),
        ...(draw.asked === null ? [] : ([[r('asked'), draw.asked], [r('sizeReason'), draw.sizeReason]] as Row[])),
        [r('population'), draw.populationUnits],
        [r('populationValue'), draw.populationValue === null ? r('notWhole') : amountCell(draw.populationValue)],
        ...draw.leftOut.flatMap(({ reason, units, value }): Row[] => [[r('leftOut', { reason: tCount(`draw.reason.${reason}`) }), units], [r('leftOutValue'), value === null ? r('notWhole') : amountCell(value)]]),
        ...draw.rounds.flatMap(({ total, asked, interval, taken, takenValue }, i): Row[] => {
            const number = i + 1;
            return [[r('roundTotal', { number }), amountCell(total)], ...(asked === null ? [] : [[r('roundAsked', { number }), asked] as Row]), [r('roundInterval', { number }), amountCell(interval)], [r('roundTaken', { number }), taken], [r('roundValue', { number }), amountCell(takenValue)]];
        }),
        ...(view.method === 'VALUE' ? ([[r('interval'), amountCell(draw.interval)], [r('start'), draw.startAt === null ? r('allCertain') : amountCell(draw.startAt)]] as Row[]) : [[r('seed'), draw.seed] as Row]),
        ...(draw.redrawReason === null ? [] : [[r('redrawReason'), draw.redrawReason] as Row]),
        [r('drawsFromList'), view.drawsFromList],
        ...steps.map((step, i): Row => [r('step', { number: i + 1 }), step]),
    ];
}

function whatItSays({ results }: Workbook, { t, tCount }: Words): Row[] {
    const r = (key: string, values?: Record<string, string | number>) => t(`record.${key}`, values);
    const { projection, open, draw } = results;
    const figures = (when: 'before' | 'after', { total, tooHigh, tooLow, certain, limit, verdict }: ProjectedFigures): Row[] => {
        const row = (figure: string, value: XlsxCell): Row => [r(when, { figure: r(figure) }), value];
        return [
            ...(Object.entries({ total, tooHigh, tooLow }) as Array<[string, string]>).map(([figure, amount]) => row(figure, amountCell(amount))),
            ...(verdict === null
                ? []
                : [
                      row('certain', amountCell(certain)),
                      ...(limit === null
                          ? [row('limit', r('noLimit', { max: ERRORS_JUDGED_MAX }))]
                          : [row('limit', amountCell(limit.amount)), row('limitNoErrors', amountCell(limit.noErrors)), row('limitForErrors', amountCell(limit.forErrors)), row('limitCertain', amountCell(limit.certain)), row('limitNotDrawnFrom', amountCell(limit.notDrawnFrom))]),
                      row('verdict', tCount(`results.verdict.${verdict}`, { percent: draw!.certainty! })),
                  ]),
        ];
    };
    const [last] = results.conclusions;
    const byAt = ({ by, at }: { by: Person; at: string }) => r('byAt', { name: nameOf(by), at: `${atUtc(at)} UTC` });
    return [
        [r('toCount'), open.toCount],
        [r('undecided'), open.undecided],
        ...(projection.why === null
            ? ([[r('notCounted'), projection.lines.notCounted], [r('sign'), r('signText')], ...figures('before', projection.before!), ...figures('after', projection.after!)] as Row[])
            : [[r('noProjection'), tCount(`results.noProjection.${projection.why}`)] as Row]),
        ...(last
            ? ([[r('conclusion'), last.text], [r('conclusionBy'), byAt(last)], [r('outOfDate'), t(results.conclusionOutOfDate ? 'yes' : 'no')], [r('reviewed'), last.review ? byAt(last.review) : r('notReviewed')]] as Row[])
            : [[r('conclusion'), r('noConclusion')] as Row]),
        ...results.attachments.flatMap(({ evidence }): Row[] => (evidence ? [[r('evidence'), evidence.title]] : [])),
    ];
}

function recordSheet(book: Workbook, words: Words): XlsxSheet {
    const { t, tCount } = words;
    const { view } = book;
    const r = (key: string, values?: Record<string, string | number>) => t(`record.${key}`, values);
    const rows: Row[] = [
        [r('client'), book.client],
        [r('firm'), book.firm],
        [r('audit'), view.audit.title],
        [r('count'), tCount('name', { number: view.number, label: view.label })],
        [r('state'), r(view.setAside ? 'setAside' : 'inUse')],
        [r('countedOn'), `${view.countedOn}, ${tCount(`moment.${view.countMoment}`)}`],
        [r('drawn'), r('byAt', { name: nameOf(view.drawnBy), at: `${atUtc(view.drawnAt)} UTC` })],
        ...howItWasDrawn(book, words),
        ...whatItSays(book, words),
        [r('made'), `${atUtc(book.madeAt.toISOString())} UTC`],
    ];
    return { name: t('sheets.record'), columns: [{ header: r('what'), width: 46, wrap: true }, { header: r('value'), width: 90, wrap: true }], rows };
}

// ─── The rest ───

type Drawn = ResultLine & Pick<CountLineView, 'hitAt' | 'runningTo'>;
interface OfLine<T> {
    line: ResultLine;
    one: T;
}

/** What stands for a line on the sheets about it. */
const itsLine = <T,>({ tCount }: Words): Array<Column<OfLine<T>>> => [
    { key: 'code', width: 18, cell: ({ line }) => line.code },
    { key: 'name', width: 34, cell: ({ line }) => line.name },
    { key: 'place', width: 18, cell: ({ line }) => line.place || tCount('noPlace') },
];

function sheetsOfLines({ view, results }: Workbook, words: Words): XlsxSheet[] {
    const { t, tCount } = words;
    const yesNo = (is: boolean) => t(is ? 'yes' : 'no');
    const drawn = new Map(view.lines.map((line) => [line.id, line]));
    const lines = results.lines.map((line): Drawn => ({ ...line, hitAt: drawn.get(line.id)?.hitAt ?? null, runningTo: drawn.get(line.id)?.runningTo ?? null }));
    const ordinals = new Map(results.lines.flatMap(({ entries }) => entries.map(({ id, ordinal }) => [id, ordinal])));
    return [
        sheetOf<Drawn>(words, 'lines', [
            { key: 'code', width: 18, cell: ({ code }) => code },
            { key: 'name', width: 34, cell: ({ name }) => name },
            { key: 'group', width: 18, cell: ({ group }) => group },
            { key: 'unit', cell: ({ unit }) => unit },
            { key: 'place', width: 18, cell: ({ place }) => place || tCount('noPlace') },
            { key: 'basis', width: 20, cell: ({ basis }) => tCount(`basis.${basis}`) },
            { key: 'inList', width: 24, cell: ({ inList }) => (inList === 'NO_LIST' ? null : tCount(`inList.${inList}`)) },
            { key: 'listLineNo', cell: ({ listLineNo }) => listLineNo },
            { key: 'runningTo', width: 16, cell: ({ runningTo }) => amountCell(runningTo) },
            { key: 'hitAt', width: 14, cell: ({ hitAt }) => amountCell(hitAt) },
            { key: 'bookQuantity', width: 14, cell: ({ bookQuantity }) => amountCell(bookQuantity) },
            { key: 'bookValue', width: 16, cell: ({ bookValue }) => amountCell(bookValue) },
            { key: 'state', width: 20, cell: ({ state }) => tCount(`lineState.${state}`) },
            { key: 'counted', width: 14, cell: ({ counted }) => amountCell(counted) },
            { key: 'notClients', cell: ({ notClients }) => amountCell(notClients) },
            { key: 'damaged', cell: ({ damaged }) => amountCell(damaged) },
            { key: 'difference', width: 14, cell: ({ difference }) => amountCell(difference) },
            { key: 'differenceValue', width: 16, cell: ({ differenceValue }) => amountCell(differenceValue) },
            { key: 'why', width: 34, wrap: true, cell: ({ why }) => why && tCount(`results.notCompared.${why}`) },
            { key: 'error', width: 14, cell: ({ error }) => amountCell(error) },
            { key: 'errorValue', width: 16, cell: ({ errorValue }) => amountCell(errorValue) },
            { key: 'projected', width: 16, cell: ({ projected }) => amountCell(projected) },
        ], lines),
        sheetOf<OfLine<ResultEntry>>(words, 'entries', [
            ...itsLine<ResultEntry>(words),
            { key: 'number', cell: ({ one }) => one.ordinal },
            { key: 'round', cell: ({ one }) => one.round },
            { key: 'kind', width: 24, cell: ({ one }) => tCount(`enter.recorded.${one.kind}`) },
            { key: 'counts', cell: ({ one }) => yesNo(one.counts) },
            { key: 'quantity', width: 14, cell: ({ one }) => amountCell(one.quantity) },
            { key: 'typedAs', width: 16, cell: ({ one }) => one.typedAs },
            { key: 'notClients', cell: ({ one }) => amountCell(one.notClients) },
            { key: 'damaged', cell: ({ one }) => amountCell(one.damaged) },
            { key: 'spot', width: 18, cell: ({ one }) => one.spot },
            { key: 'corrects', cell: ({ one }) => (one.replacesEntryId === null ? null : (ordinals.get(one.replacesEntryId) ?? null)) },
            { key: 'countedOn', cell: ({ one }) => one.countedOn },
            { key: 'countMoment', width: 22, cell: ({ one }) => tCount(`momentShort.${one.countMoment}`) },
            { key: 'dayCorrected', cell: ({ one }) => yesNo(one.dayCorrected) },
            { key: 'cameIn', cell: ({ one }) => amountCell(one.cameIn) },
            { key: 'wentOut', cell: ({ one }) => amountCell(one.wentOut) },
            { key: 'fromPaper', cell: ({ one }) => yesNo(one.fromPaper) },
            { key: 'remark', width: 26, cell: ({ one }) => one.remarkCode && tCount(`remark.${one.remarkCode}`) },
            { key: 'note', width: 40, wrap: true, cell: ({ one }) => one.note },
            { key: 'by', width: 24, cell: ({ one }) => nameOf(one.by) },
            { key: 'countedAt', width: 18, cell: ({ one }) => one.countedAt && atUtc(one.countedAt) },
            { key: 'at', width: 18, cell: ({ one }) => atUtc(one.at) },
        ], results.lines.flatMap((line) => line.entries.map((one) => ({ line, one })))),
        sheetOf<OfLine<DecisionView>>(words, 'decisions', [
            ...itsLine<DecisionView>(words),
            { key: 'number', cell: ({ one }) => one.ordinal },
            { key: 'about', width: 14, cell: ({ one }) => amountCell(one.about) },
            { key: 'decision', width: 28, cell: ({ one }) => tCount(`results.decision.${one.code}`) },
            { key: 'explained', width: 14, cell: ({ one }) => amountCell(one.explained) },
            { key: 'note', width: 50, wrap: true, cell: ({ one }) => one.note },
            { key: 'stands', cell: ({ line, one }) => yesNo(line.decision === 'STANDS' && one === line.decisions.at(-1)) },
            { key: 'by', width: 24, cell: ({ one }) => nameOf(one.by) },
            { key: 'at', width: 18, cell: ({ one }) => atUtc(one.at) },
        ], results.lines.flatMap((line) => line.decisions.map((one) => ({ line, one })))),
        sheetOf<CountView['draws'][number]>(words, 'draws', [
            { key: 'draw', cell: ({ number }) => number },
            { key: 'label', width: 34, cell: ({ label }) => label },
            { key: 'method', width: 24, cell: ({ method }) => tCount(`method.${method}`) },
            { key: 'by', width: 24, cell: ({ drawnBy }) => nameOf(drawnBy) },
            { key: 'at', width: 18, cell: ({ drawnAt }) => atUtc(drawnAt) },
            { key: 'setAside', cell: ({ setAside }) => yesNo(setAside) },
        ], view.draws),
    ];
}

/** The workbook of one test count. */
export async function exportInventoryCount(ctx: RequestContext, countId: string, locale: Locale): Promise<{ bytes: Uint8Array; fileName: string }> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    const view = await getInventoryCount(ctx, countId);
    const results = await getInventoryCountResults(ctx, countId);
    const [t, tCount, field] = await Promise.all([workspaceTranslator(locale, 'workspaceText.reports.countWorkbook'), workspaceTranslator(locale, 'auditInventoryCount'), workspaceTranslator(locale, 'auditDatasets.field')]);
    const words: Words = { t, tCount, field, locale };
    const { client, firm } = await runInTenantContext(ctx, async (db) => {
        const tenant = await db.tenant.findUniqueOrThrow({ where: { id: ctx.tenantId }, select: { name: true, organization: { select: { name: true } } } });
        await logEvent(db, ctx, {
            action: 'INVENTORY_EXPORTED',
            entityType: 'AuditInventoryCount',
            entityId: view.id,
            detailsJson: { category: 'custom', event: 'inventory_exported', auditId: view.audit.id, what: 'COUNT_WORKBOOK', number: view.number, lines: results.lines.length },
        });
        return { client: tenant.name, firm: tenant.organization?.name ?? null };
    });
    const book: Workbook = { client, firm, view, results, madeAt: new Date() };
    return { bytes: await writeXlsx([recordSheet(book, words), ...sheetsOfLines(book, words)]), fileName: `test-count-${view.number}.xlsx` };
}
