/**
 * A MARGIN AS A PDF (Infleqt Audit 8e, owner decision 2027-01-01): the profitability report of one
 * margin, for the audit file and for the client. What it was worked out from; the whole; each
 * period; each product group; what it found, with the products of each exception that fell
 * shortest and what was last decided of each; the products with the largest revenue; the last
 * conclusion and its review. The Excel file has every product; the report says where it shows only
 * the first of them.
 *
 * Every figure is the run page's, in the reader's language: amounts to the cent and a margin rate
 * to one decimal, or the page's sentence for why there is none. It changes nothing. Fieldwork.
 * Audit edition only.
 */
import { NOT_IN_EDITION } from '@/lib/edition/edition';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { forbidden } from '@/lib/errors/types';
import { MARGIN_FOUND, type MarginFigure, type MarginPeriod } from '@/lib/audit-inventory/margin';
import type { MarginSide } from '@/lib/audit-inventory/margin-reconcile';
import { marginText } from '@/lib/audit-inventory/margin-text';
import { runInTenantContext } from '@/lib/db-context';
import { workspaceTranslator, type WorkspaceTranslator } from '@/lib/i18n/workspace-text';
import { CONTENT_WIDTH } from '@/lib/pdf/pdfKitFactory';
import { renderSectionedReport, type ReportBlock, type ReportSection } from '@/lib/pdf/sectioned-report';
import type { TableColumn } from '@/lib/pdf/types';
import { reportDates, type ReportWording } from '@/lib/pdf/wording';
import { assertCanRecordInventory } from '../policies/audit-inventory.policies';
import { logEvent } from '../events/audit';
import type { MarginResultRow } from '../services/audit-inventory-margin-runs';
import type { RequestContext } from '../types';
import { nameOf } from './audit-inventory-count-export';
import { readMarginBook, type MarginBook } from './audit-inventory-margin-export';

async function assertInEdition(ctx: RequestContext): Promise<void> {
    if ((await readTenantEdition({ tenantId: ctx.tenantId })) !== 'AUDIT') {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }
}

/** How many of each exception, and of the listed products, the report shows. */
export const REPORT_FOUND_SHOWN = 20;
export const REPORT_LISTED_SHOWN = 25;

export interface MarginReportWords {
    /** Of the report, over `workspaceText.reports`. */
    wording: ReportWording;
    /** Of the pages of a margin. */
    tRun: WorkspaceTranslator;
}

/** The report's words and figures, as the page says them. */
function sayers({ wording, tRun }: MarginReportWords, currency: string | null) {
    const t = (key: string, values?: Record<string, string | number>) => wording.t(`marginReport.${key}`, values);
    // The page's own formats (8H), so the report says what the screen says.
    const written = marginText(wording.locale);
    const plain = new Intl.NumberFormat(wording.locale);
    const cents = (amount: string) => written.cents(amount, currency);
    const dates = reportDates(wording);
    return {
        t,
        tRun,
        cents,
        number: (value: number) => plain.format(value),
        margin: (figure: MarginFigure) => (figure.margin === null ? '—' : cents(figure.margin)),
        percent: (figure: MarginFigure) => {
            const rate = written.rate(figure);
            return rate.text ?? tRun(`run.marginNotGiven.${rate.why}`);
        },
        group: (group: string | null) => group ?? tRun('noGroup'),
        at: (iso: string) => dates.dateTime(iso),
        day: (iso: string) => dates.dateShort(iso),
        /** A period by its first day, as the page names it. */
        period: (startOn: string, period: MarginPeriod) => written.periodName(startOn, period),
    };
}
type Sayers = ReturnType<typeof sayers>;

const FIGURE_WIDTH = 78;
const RATE_WIDTH = 64;

/** A table of figures: a first column of `label`, then revenue, cost, margin and its rate. */
function figureTable<R>(
    say: Sayers,
    label: string,
    rows: readonly R[],
    named: (row: R) => string,
    of: (row: R) => MarginFigure,
    extra: Array<{ key: string; header: string; width: number; cell: (row: R) => string }> = [],
): ReportBlock {
    const widthOfExtra = extra.reduce((sum, { width }) => sum + width, 0);
    const columns: TableColumn[] = [
        { key: 'name', header: label, width: CONTENT_WIDTH - FIGURE_WIDTH * 3 - RATE_WIDTH - widthOfExtra },
        ...extra.map(({ key, header, width }): TableColumn => ({ key, header, width, align: 'right' })),
        { key: 'revenue', header: say.tRun('run.revenue'), width: FIGURE_WIDTH, align: 'right' },
        { key: 'cost', header: say.tRun('run.cost'), width: FIGURE_WIDTH, align: 'right' },
        { key: 'margin', header: say.tRun('run.margin'), width: FIGURE_WIDTH, align: 'right' },
        { key: 'rate', header: say.tRun('run.marginPercent'), width: RATE_WIDTH, align: 'right' },
    ];
    return {
        kind: 'table',
        columns,
        rows: rows.map((row) => {
            const figure = of(row);
            return {
                name: named(row),
                ...Object.fromEntries(extra.map(({ key, cell }) => [key, cell(row)])),
                revenue: say.cents(figure.revenue),
                cost: say.cents(figure.cost),
                margin: say.margin(figure),
                rate: say.percent(figure),
            };
        }),
    };
}

const productName = (row: MarginResultRow) => (row.name ? `${row.code} ${row.name}` : row.code);

/** What the report says, section by section. Pure, so a test reads it without a PDF. */
export function marginReportContent(book: MarginBook, words: MarginReportWords): ReportSection[] {
    const { view, files, client, firm } = book;
    const { parameters, figures, list, sources } = view;
    const say = sayers(words, list.currency);
    const { t, tRun } = say;
    const fileOf = (datasetId: string) => files.find((one) => one.datasetId === datasetId);
    const purchases = sources.find(({ datasetId }) => datasetId === parameters.purchases?.datasetId);
    const salesFile = fileOf(list.datasetId);

    const made: ReportSection = {
        title: t('made.title'),
        blocks: [
            {
                kind: 'pairs',
                pairs: [
                    [t('made.client'), client],
                    ...(firm ? ([[t('made.firm'), firm]] as Array<[string, string]>) : []),
                    [t('made.audit'), view.audit.title],
                    [t('made.name'), tRun('name', { number: view.number })],
                    [t('made.sales'), tRun('run.sales', { label: list.label, day: say.day(list.day) })],
                    [t('made.salesFile'), salesFile?.name ?? '—'],
                    [t('made.salesHash'), salesFile?.sha256 ?? '—'],
                    [t('made.vat'), parameters.vatRate === null ? t('made.vatNotIncluded') : t('made.vatRate', { rate: parameters.vatRate })],
                    [t('made.purchases'), purchases ? tRun('run.purchases', { label: purchases.label }) : t('made.noPurchases')],
                    [t('made.period'), tRun(`period.${parameters.period}`)],
                    [t('made.groups'), parameters.groups === null ? t('made.allGroups') : parameters.groups.map(say.group).join(', ')],
                    [t('made.madeBy'), tRun('run.madeBy', { moment: say.at(view.madeAt), name: nameOf(view.madeBy) })],
                ],
            },
            ...view.warnings.map((warning): ReportBlock => ({ kind: 'text', text: tRun(`run.warning.${warning}`) })),
            ...(view.formulasChanged ? [{ kind: 'text', text: tRun('run.formulasChanged') } as ReportBlock] : []),
            ...(view.setAside
                ? [
                      {
                          kind: 'text',
                          text: `${tRun('run.setAsideSaid', { moment: say.at(view.setAside.at), name: nameOf(view.setAside.by) })} ${tRun(`aside.code.${view.setAside.code}`)}.`,
                      } as ReportBlock,
                  ]
                : []),
            { kind: 'text', text: tRun('yours') },
        ],
    };

    const whole: ReportSection = {
        title: tRun('run.figures'),
        blocks: [
            {
                kind: 'metrics',
                metrics: [
                    { label: tRun('run.revenue'), value: say.cents(figures.all.revenue) },
                    { label: tRun('run.cost'), value: say.cents(figures.all.cost) },
                    { label: tRun('run.margin'), value: say.margin(figures.all) },
                    { label: tRun('run.marginPercent'), value: say.percent(figures.all) },
                ],
            },
            {
                kind: 'text',
                text: [
                    t('whole.items', { items: say.number(figures.all.items), groups: say.number(figures.all.groups) }),
                    tRun('run.lines', { costed: say.number(figures.all.costedLines), lines: say.number(figures.all.lines) }),
                    ...(figures.all.purchaseCostedLines > 0 ? [tRun('run.fromPurchases', { count: figures.all.purchaseCostedLines })] : []),
                ].join(' '),
            },
        ],
    };

    // 8H: whether it adds up, check by check, as the page says it.
    const side = ({ lines, amount }: MarginSide) => [tRun('reconcile.lines', { count: lines }), ...(amount === null ? [] : [say.cents(amount)])].join(', ');
    const reconciled: ReportSection = {
        title: tRun('reconcile.title'),
        blocks: [
            { kind: 'text', text: `${tRun(`reconcile.state.${view.reconciled.state}`)} ${tRun('reconcile.exactly')}` },
            {
                kind: 'table',
                columns: [
                    { key: 'check', header: t('columns.check'), width: CONTENT_WIDTH - 330 },
                    { key: 'run', header: tRun('reconcile.run'), width: 120, align: 'right' },
                    { key: 'against', header: tRun('reconcile.against'), width: 120, align: 'right' },
                    { key: 'state', header: t('columns.result'), width: 90 },
                ],
                rows: view.reconciled.checks.map((one) => ({
                    check: one.state === 'NOT_CHECKED' ? `${tRun(`reconcile.check.${one.check}`)}. ${tRun(`reconcile.notChecked.${one.why}`)}` : tRun(`reconcile.check.${one.check}`),
                    run: one.state === 'NOT_CHECKED' ? '—' : side(one.run),
                    against: one.state === 'NOT_CHECKED' ? '—' : side(one.against),
                    state: tRun(`reconcile.badge.${one.state}`),
                })),
            },
        ],
    };

    const periods: ReportSection = {
        title: tRun('run.periods'),
        blocks: [
            figureTable(
                say,
                tRun('run.period'),
                figures.periods,
                (row) => `${say.period(row.startOn, parameters.period)}${row.partial ? ` (${tRun('run.partial')})` : ''}`,
                (row) => row,
            ),
        ],
    };

    type GroupRow = { name: string; items: number | null; all: MarginFigure };
    const groupRows: GroupRow[] = [
        ...figures.groups.map((group): GroupRow => ({ name: say.group(group.group), items: group.items ?? null, all: group.all })),
        ...(figures.otherGroups ? [{ name: tRun('run.otherGroups', { count: figures.otherGroups.groups }), items: null, all: figures.otherGroups.all }] : []),
    ];
    const groups: ReportSection = {
        title: tRun('run.groups'),
        blocks: [
            figureTable(
                say,
                tRun('run.group'),
                groupRows,
                (row) => row.name,
                (row) => row.all,
                [{ key: 'items', header: t('columns.products'), width: 50, cell: (row) => (row.items === null ? '' : say.number(row.items)) }],
            ),
        ],
    };

    const found: ReportSection = { title: tRun('found.title'), blocks: [] };
    if (!figures.found || !parameters.thresholds) {
        found.blocks.push({ kind: 'text', text: tRun('found.notWorkedOut') });
    } else {
        const counted = figures.found;
        found.blocks.push({ kind: 'text', text: tRun('found.thresholds', { thin: parameters.thresholds.thinPercent, sharp: parameters.thresholds.sharpPoints }) });
        found.blocks.push({
            kind: 'table',
            columns: [
                { key: 'outcome', header: t('columns.found'), width: CONTENT_WIDTH - 240 },
                { key: 'items', header: t('columns.products'), width: 80, align: 'right' },
                { key: 'shortfall', header: t('columns.shortfall'), width: 160, align: 'right' },
            ],
            rows: MARGIN_FOUND.map((outcome) => ({ outcome: tRun(`outcome.${outcome}`), items: say.number(counted[outcome].items), shortfall: say.cents(counted[outcome].shortfall) })),
        });
        for (const outcome of MARGIN_FOUND) {
            const rows = book.rows[outcome];
            if (rows.length === 0) continue;
            found.blocks.push({
                kind: 'text',
                text: `${tRun(`outcome.${outcome}`)}: ${tRun(`outcomeHint.${outcome}`)}${counted[outcome].kept > rows.length ? ` ${t('found.first', { shown: say.number(rows.length), kept: say.number(counted[outcome].kept) })}` : ''}`,
            });
            found.blocks.push({
                kind: 'table',
                columns: [
                    { key: 'product', header: tRun('run.product'), width: CONTENT_WIDTH - 310 },
                    { key: 'revenue', header: tRun('run.revenue'), width: 80, align: 'right' },
                    { key: 'rate', header: tRun('run.marginPercent'), width: 60, align: 'right' },
                    { key: 'shortfall', header: t('columns.shortfall'), width: 80, align: 'right' },
                    { key: 'decision', header: t('columns.decision'), width: 90 },
                ],
                rows: rows.map((row) => {
                    const last = row.decisions.at(-1);
                    return {
                        product: productName(row),
                        revenue: say.cents(row.revenue),
                        rate: say.percent(row),
                        shortfall: row.shortfall === null ? '—' : say.cents(row.shortfall),
                        decision: last ? tRun(`decision.${last.code}`) : t('found.undecided'),
                    };
                }),
            });
        }
    }

    const listed = book.rows.LISTED;
    const products: ReportSection = {
        title: tRun('run.products'),
        blocks: [
            {
                kind: 'text',
                text:
                    figures.listed > listed.length
                        ? t('products.first', { shown: say.number(listed.length), listed: say.number(figures.listed) })
                        : t('products.all', { listed: say.number(figures.listed) }),
            },
            figureTable(say, tRun('run.product'), listed, productName, (row) => row),
        ],
    };

    const last = view.conclusions[0];
    const conclusion: ReportSection = {
        title: t('conclusion.title'),
        blocks: last
            ? [
                  {
                      kind: 'pairs',
                      pairs: [
                          [t('conclusion.by'), `${nameOf(last.by)}, ${say.at(last.at)}`],
                          [t('conclusion.reviewed'), last.review ? `${nameOf(last.review.by)}, ${say.at(last.review.at)}` : t('conclusion.notReviewed')],
                      ],
                  },
                  { kind: 'text', text: last.text },
                  ...(view.conclusionOutOfDate ? [{ kind: 'text', text: t('conclusion.outOfDate') } as ReportBlock] : []),
              ]
            : [{ kind: 'text', text: t('conclusion.none') }],
    };
    return [made, whole, reconciled, periods, groups, found, products, conclusion];
}

/** The profitability report of one margin, in the reader's language. */
export async function printMarginRun(ctx: RequestContext, runId: string, wording: ReportWording): Promise<{ pdf: Buffer; fileName: string }> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    const book = await readMarginBook(ctx, runId, Math.max(REPORT_FOUND_SHOWN, REPORT_LISTED_SHOWN));
    for (const outcome of MARGIN_FOUND) book.rows[outcome] = book.rows[outcome].slice(0, REPORT_FOUND_SHOWN);
    book.rows.LISTED = book.rows.LISTED.slice(0, REPORT_LISTED_SHOWN);
    const tRun = await workspaceTranslator(wording.locale, 'auditProfitability');
    const sections = marginReportContent(book, { wording, tRun });
    const { id, number: of } = book.view;
    await runInTenantContext(ctx, (db) =>
        logEvent(db, ctx, {
            action: 'INVENTORY_EXPORTED',
            entityType: 'AuditInventoryRun',
            entityId: id,
            detailsJson: { category: 'custom', event: 'inventory_exported', auditId: book.auditId, what: 'MARGIN_REPORT', number: of },
        }),
    );
    const pdf = await renderSectionedReport(
        {
            wording,
            tenantName: book.client,
            reportTitle: wording.t('marginReport.title'),
            reportSubtitle: `${book.view.audit.title} · ${tRun('name', { number: of })}`,
            generatedAt: book.madeAt.toISOString(),
            madeWith: 'Infleqt Audit',
        },
        sections,
    );
    return { pdf, fileName: `margin-${of}.pdf` };
}
