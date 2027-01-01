/**
 * A TEST COUNT AS A SPREADSHEET (Infleqt Audit 7b-2), for the audit file: how the lines
 * were drawn, with the steps to draw them again from the client's file, the results and
 * what stood out in them; every line; every number that was typed; every decision; every
 * record of a place; every conclusion and review with what the results said then; every
 * piece of evidence, those taken off too; and every draw made from the same list with
 * what it found. It can be made of a completed audit and of a count set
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
import { reopenedSaid, type ReopenedUnder } from '@/lib/audit-datasets/request-reopened';
import { runInTenantContext } from '@/lib/db-context';
import { forbidden } from '@/lib/errors/types';
import { NOT_IN_EDITION } from '@/lib/edition/edition';
import { readPartyNames } from '@/lib/edition/party-names';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { recipeOf } from '@/lib/audit-inventory/draw-recipe';
import type { ProjectedFigures } from '@/lib/audit-inventory/results';
import { drawnTwiceSaid, scopeSaid, thenSaid, verdictSaid, type ResultsWords } from '@/lib/audit-inventory/results-words';
import { MEMO_QUESTIONS } from '@/lib/audit-inventory/count';
import { workspaceTranslator, type WorkspaceTranslator } from '@/lib/i18n/workspace-text';
import type { Locale } from '@/lib/locale-constants';
import { writeXlsx, type XlsxCell, type XlsxColumn, type XlsxSheet } from '@/lib/xlsx/write-xlsx';
import { assertCanRecordInventory } from '../policies/audit-inventory.policies';
import { logEvent } from '../events/audit';
import { readPlaceRecords, type AttachmentView, type ConclusionView, type PlaceRecordView } from '../services/audit-inventory-count-results';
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
    /** Of the pages of an import. */
    tData: WorkspaceTranslator;
    field: WorkspaceTranslator;
    locale: Locale;
}
interface Workbook {
    client: string;
    firm: string | null;
    view: CountView;
    results: CountResultsView;
    places: PlaceRecordView[];
    madeAt: Date;
}

/** What the sentences about the results are worded with, the same ones as on the page. */
function saidIn({ tCount, locale }: Words, currency: string | null): ResultsWords {
    const cents = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return {
        t: tCount,
        number: (value) => new Intl.NumberFormat(locale).format(value),
        cents: (amount) => `${cents.format(amount as unknown as number)}${currency === null ? '' : ` ${currency}`}`,
        place: (place) => place || tCount('noPlace'),
    };
}

export const atUtc = (iso: string) => iso.slice(0, 16).replace('T', ' ');
export const nameOf = ({ name }: Person) => name ?? '';

/** The data whose request was reopened after the import, each in the page's own words. `tData` is `auditDatasets`'s. */
export const reopenedRows = (reopened: readonly ReopenedUnder[], tData: WorkspaceTranslator): Array<[what: string, value: string]> =>
    reopened.map((one) => [tData('reopened.title'), `${one.dataset.label}. ${reopenedSaid(one, tData, (at) => `${atUtc(at)} UTC`)}`]);

export interface Column<R> {
    key: string;
    /** Instead of the file's own word for `key`. */
    header?: string;
    width?: number;
    wrap?: boolean;
    cell: (row: R) => XlsxCell;
}
export function sheetOf<R>({ t }: Pick<Words, 't'>, name: string, columns: ReadonlyArray<Column<R>>, rows: readonly R[]): XlsxSheet {
    return { name: t(`sheets.${name}`), columns: columns.map(({ key, header, width, wrap }): XlsxColumn => ({ header: header ?? t(`columns.${key}`), width, wrap })), rows: rows.map((row) => columns.map(({ cell }) => cell(row))) };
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
    const twice = drawnTwiceSaid(view.lines.filter(({ secondHitAt }) => secondHitAt !== null).length, saidIn(words, list.currency));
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
        ...(view.method === 'VALUE' ? ([[r('interval'), amountCell(draw.interval)], draw.methodVersion === 1 ? [r('start'), draw.startAt === null ? r('allCertain') : amountCell(draw.startAt)] : [r('seed'), draw.seed ?? r('allCertain')]] as Row[]) : [[r('seed'), draw.seed] as Row]),
        ...(twice === null ? [] : [[r('drawnTwice'), twice] as Row]),
        ...(draw.redrawReason === null ? [] : [[r('redrawReason'), draw.redrawReason] as Row]),
        [r('drawsFromList'), view.drawsFromList],
        ...steps.map((step, i): Row => [r('step', { number: i + 1 }), step]),
    ];
}

function whatItSays({ results, view }: Workbook, words: Words): Row[] {
    const { t, tCount } = words;
    const said = saidIn(words, view.list?.currency ?? null);
    const r = (key: string, values?: Record<string, string | number>) => t(`record.${key}`, values);
    const { projection, open, draw, byHand, since, evidenceSince } = results;
    const figures = (when: 'before' | 'after', all: ProjectedFigures): Row[] => {
        const { total, tooHigh, tooLow, certain, limit, verdict } = all;
        const row = (figure: string, value: XlsxCell): Row => [r(when, { figure: r(figure) }), value];
        return [
            ...(Object.entries({ total, tooHigh, tooLow }) as Array<[string, string]>).map(([figure, amount]) => row(figure, amountCell(amount))),
            ...(verdict === null
                ? []
                : [
                      row('certain', amountCell(certain)),
                      ...(limit === null
                          ? [row('limit', tCount('results.noLimitTooMany'))]
                          : [row('limit', amountCell(limit.amount)), row('limitNoErrors', amountCell(limit.noErrors)), row('limitForErrors', amountCell(limit.forErrors)), row('limitCertain', amountCell(limit.certain)), row('limitNotDrawnFrom', amountCell(limit.notDrawnFrom))]),
                      row('verdict', verdictSaid(verdict, { ...all, limit: limit && limit.amount }, { certainty: draw!.certainty!, tolerable: draw!.tolerable! }, said)),
                  ]),
        ];
    };
    const [last] = results.conclusions;
    const byAt = ({ by, at }: { by: Person; at: string }) => r('byAt', { name: nameOf(by), at: `${atUtc(at)} UTC` });
    return [
        [r('toCount'), open.toCount],
        [r('undecided'), open.undecided],
        ...([[r('needsComparison'), open.needsComparison], [r('notInList'), open.notInList]] as Row[]).filter(([, count]) => count !== 0),
        ...(draw === null ? [] : scopeSaid(draw, view.places, said).map((one): Row => [r('scope'), one])),
        ...(projection.why === null
            ? ([[r('notCounted'), projection.lines.notCounted], [r('checkedOtherwise'), projection.lines.checkedOtherwise], [r('saidOtherwise'), projection.lines.saidOtherwise], [r('sign'), r('signText')], ...figures('before', projection.before!), ...figures('after', projection.after!)] as Row[])
            : [[r('noProjection'), tCount(`results.noProjection.${projection.why}`)] as Row]),
        ...(draw !== null && byHand.errors > 0
            ? ([['byHandHigh', amountCell(byHand.tooHigh)], ['byHandLow', amountCell(byHand.tooLow)], ['byHandWithoutValue', byHand.withoutValue]] as Row[]).map(([key, value]): Row => [`${r(key)}. ${r('byHandNote')}`, value])
            : []),
        ...(last
            ? ([[r('conclusion'), last.text], [r('conclusionBy'), byAt(last)], [r('outOfDate'), t(results.conclusionOutOfDate ? 'yes' : 'no')], [r('reviewed'), last.review ? byAt(last.review) : r('notReviewed')]] as Row[])
            : [[r('conclusion'), r('noConclusion')] as Row]),
        ...(results.conclusions.length > 1 ? [[r('conclusionsApart'), results.conclusions.length] as Row] : []),
        ...(since
            ? [
                  ...since.numbers.map(({ name }): Row => [r('since'), r('sinceNumber', { name })]),
                  ...since.decisions.map(({ name }): Row => [r('since'), r('sinceDecision', { name })]),
                  ...since.lines.map(({ name }): Row => [r('since'), r('sinceLine', { name })]),
                  ...since.places.map((place): Row => [r('since'), r('sincePlace', { name: said.place(place) })]),
              ]
            : []),
        ...(evidenceSince.takenOff > 0 ? [[r('evidenceTakenOff'), evidenceSince.takenOff] as Row] : []),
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
        ...(view.setAside
            ? ([[r('setAsideBy'), r('byAt', { name: nameOf(view.setAside.by), at: `${atUtc(view.setAside.at)} UTC` })], [r('setAsideWhy'), [tCount(`aside.code.${view.setAside.code}`), view.setAside.note].filter(Boolean).join('. ')]] as Row[])
            : []),
        [r('countedOn'), `${view.countedOn}, ${tCount(`moment.${view.countMoment}`)}`],
        [r('drawn'), r('byAt', { name: nameOf(view.drawnBy), at: `${atUtc(view.drawnAt)} UTC` })],
        ...reopenedRows(view.requestsReopened, words.tData),
        ...howItWasDrawn(book, words),
        ...whatItSays(book, words),
        [r('made'), `${atUtc(book.madeAt.toISOString())} UTC`],
    ];
    return { name: t('sheets.record'), columns: [{ header: r('what'), width: 46, wrap: true }, { header: r('value'), width: 90, wrap: true }], rows };
}

// ─── The rest ───

type Drawn = ResultLine & Pick<CountLineView, 'hitAt' | 'secondHitAt' | 'runningTo'>;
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

function sheetsOfLines({ view, results, places }: Workbook, words: Words): XlsxSheet[] {
    const { t, tCount } = words;
    const said = saidIn(words, view.list?.currency ?? null);
    const lineOf = new Map(results.lines.flatMap((line) => line.entries.map(({ id }) => [id, line] as const)));
    const sample = results.lines.filter(({ basis }) => basis === 'CERTAIN' || basis === 'DRAWN');
    /** What a draw found: this one as it is on the other sheets, the others as the page shows them. */
    const found = (id: string) => {
        const other = results.otherDraws.find((one) => one.id === id);
        const lines = other?.lines ?? (id === view.id ? { all: sample.length, answered: sample.length - results.projection.lines.toCount, errors: sample.filter(({ error }) => error !== null && error !== '0').length } : null);
        const { certainty, tolerable, figures } = other ?? { ...results.draw, figures: results.projection.after };
        if (lines === null) return null;
        return {
            lines,
            said: figures?.verdict != null && certainty != null && tolerable != null ? verdictSaid(figures.verdict, { ...figures, limit: figures.limit && figures.limit.amount }, { certainty, tolerable }, said) : null,
            aside: other?.setAside ? [tCount(`aside.code.${other.setAside.code}`), other.setAside.note].filter(Boolean).join('. ') : null,
        };
    };
    const yesNo = (is: boolean) => t(is ? 'yes' : 'no');
    const drawn = new Map(view.lines.map((line) => [line.id, line]));
    const lines = results.lines.map((line): Drawn => ({ ...line, hitAt: drawn.get(line.id)?.hitAt ?? null, secondHitAt: drawn.get(line.id)?.secondHitAt ?? null, runningTo: drawn.get(line.id)?.runningTo ?? null }));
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
            ...(lines.some(({ secondHitAt }) => secondHitAt !== null) ? [{ key: 'secondHitAt', width: 14, cell: ({ secondHitAt }: Drawn) => amountCell(secondHitAt) }] : []),
            { key: 'bookQuantity', width: 14, cell: ({ bookQuantity }) => amountCell(bookQuantity) },
            { key: 'bookValue', width: 16, cell: ({ bookValue }) => amountCell(bookValue) },
            { key: 'state', width: 20, cell: ({ state }) => tCount(`lineState.${state}`) },
            { key: 'counted', width: 14, cell: ({ counted }) => amountCell(counted) },
            { key: 'notClients', cell: ({ notClients }) => amountCell(notClients) },
            { key: 'damaged', cell: ({ damaged }) => amountCell(damaged) },
            { key: 'difference', width: 14, cell: ({ difference }) => amountCell(difference) },
            { key: 'differenceValue', width: 16, cell: ({ differenceValue }) => amountCell(differenceValue) },
            { key: 'why', width: 34, wrap: true, cell: ({ why, state }) => (state === 'NOT_COUNTED' ? t('columns.takenAsMissing') : why && tCount(`results.notCompared.${why}`)) },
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
        sheetOf<PlaceRecordView>(words, 'places', [
            { key: 'place', width: 24, cell: ({ place }) => place || tCount('noPlace') },
            { key: 'number', cell: ({ number }) => number },
            { key: 'correctedDay', width: 30, cell: ({ correctedDay }) => correctedDay && `${correctedDay.countedOn}, ${tCount(`moment.${correctedDay.countMoment}`)}` },
            { key: 'lastReceiptNo', width: 22, cell: ({ lastReceiptNo }) => lastReceiptNo },
            { key: 'lastIssueNo', width: 22, cell: ({ lastIssueNo }) => lastIssueNo },
            { key: 'notBookedYet', width: 34, wrap: true, cell: ({ notBookedYet }) => notBookedYet },
            { key: 'countedByNames', width: 28, wrap: true, cell: ({ countedByNames }) => countedByNames },
            { key: 'attendedByNames', width: 28, wrap: true, cell: ({ attendedByNames }) => attendedByNames },
            ...MEMO_QUESTIONS.map((question) => ({
                key: question,
                header: tCount(`memo.question.${question}`),
                width: 34,
                wrap: true,
                cell: ({ memo }: PlaceRecordView) => {
                    const said = memo.find((line) => line.question === question);
                    return [said?.answer && tCount(`memo.answer.${said.answer}`), said?.note].filter(Boolean).join('. ') || null;
                },
            })),
            { key: 'by', width: 24, cell: ({ by }) => nameOf(by) },
            { key: 'at', width: 18, cell: ({ at }) => atUtc(at) },
        ], places),
        sheetOf<ConclusionView>(words, 'conclusions', [
            { key: 'number', cell: ({ ordinal }) => ordinal },
            { key: 'conclusion', width: 70, wrap: true, cell: ({ text }) => text },
            { key: 'by', width: 24, cell: ({ by }) => nameOf(by) },
            { key: 'at', width: 18, cell: ({ at }) => atUtc(at) },
            { key: 'reviewedBy', width: 24, cell: ({ review }) => review && nameOf(review.by) },
            { key: 'reviewedAt', width: 18, cell: ({ review }) => review && atUtc(review.at) },
            { key: 'standing', width: 32, wrap: true, cell: (one) => t(`columns.${one !== results.conclusions[0] ? 'replaced' : results.conclusionOutOfDate ? 'lastOld' : 'last'}`) },
            { key: 'givenOn', width: 70, wrap: true, cell: ({ figures }) => thenSaid(figures, results.draw, said).join('\n') },
        ], [...results.conclusions].reverse()),
        sheetOf<AttachmentView>(words, 'evidence', [
            { key: 'title', width: 40, wrap: true, cell: ({ evidence }) => evidence?.title ?? t('notYours') },
            { key: 'file', width: 34, wrap: true, cell: ({ evidence }) => evidence?.file?.name ?? null },
            { key: 'ofLine', width: 34, wrap: true, cell: ({ entryId }) => (entryId === null ? t('columns.wholeCount') : (lineOf.get(entryId)?.name ?? lineOf.get(entryId)?.code ?? null)) },
            { key: 'ofNumber', cell: ({ entryId }) => (entryId === null ? null : (ordinals.get(entryId) ?? null)) },
            { key: 'by', width: 24, cell: ({ by }) => nameOf(by) },
            { key: 'at', width: 18, cell: ({ at }) => atUtc(at) },
            { key: 'takenOffBy', width: 24, cell: ({ takenOff }) => takenOff && nameOf(takenOff.by) },
            { key: 'takenOffAt', width: 18, cell: ({ takenOff }) => takenOff && atUtc(takenOff.at) },
            { key: 'deleted', cell: ({ evidence }) => evidence && yesNo(evidence.deleted) },
        ], results.attachments),
        sheetOf<CountView['draws'][number]>(words, 'draws', [
            { key: 'draw', cell: ({ number }) => number },
            { key: 'label', width: 34, cell: ({ label }) => label },
            { key: 'method', width: 24, cell: ({ method }) => tCount(`method.${method}`) },
            { key: 'by', width: 24, cell: ({ drawnBy }) => nameOf(drawnBy) },
            { key: 'at', width: 18, cell: ({ drawnAt }) => atUtc(drawnAt) },
            { key: 'answered', cell: ({ id }) => found(id)?.lines.answered ?? null },
            { key: 'all', cell: ({ id }) => found(id)?.lines.all ?? null },
            { key: 'errors', cell: ({ id }) => found(id)?.lines.errors ?? null },
            { key: 'said', width: 60, wrap: true, cell: ({ id }) => found(id)?.said ?? null },
            { key: 'setAside', cell: ({ setAside }) => yesNo(setAside) },
            { key: 'why', header: t('record.setAsideWhy'), width: 34, wrap: true, cell: ({ id }) => found(id)?.aside ?? null },
        ], view.draws),
    ];
}

/** The workbook of one test count. */
export async function exportInventoryCount(ctx: RequestContext, countId: string, locale: Locale): Promise<{ bytes: Uint8Array; fileName: string }> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    const view = await getInventoryCount(ctx, countId);
    const results = await getInventoryCountResults(ctx, countId);
    const [t, tCount, tData, field] = await Promise.all([workspaceTranslator(locale, 'workspaceText.reports.countWorkbook'), workspaceTranslator(locale, 'auditInventoryCount'), workspaceTranslator(locale, 'auditDatasets'), workspaceTranslator(locale, 'auditDatasets.field')]);
    const words: Words = { t, tCount, tData, field, locale };
    const { client, firm } = await readPartyNames(ctx.tenantId);
    const places = await runInTenantContext(ctx, (db) => readPlaceRecords(db, ctx, view.id));
    await runInTenantContext(ctx, (db) =>
        logEvent(db, ctx, {
            action: 'INVENTORY_EXPORTED',
            entityType: 'AuditInventoryCount',
            entityId: view.id,
            detailsJson: { category: 'custom', event: 'inventory_exported', auditId: view.audit.id, what: 'COUNT_WORKBOOK', number: view.number, lines: results.lines.length },
        }),
    );
    const book: Workbook = { client, firm, view, results, places, madeAt: new Date() };
    return { bytes: await writeXlsx([recordSheet(book, words), ...sheetsOfLines(book, words)]), fileName: `test-count-${view.number}.xlsx` };
}
