'use client';

/**
 * What the sample says of everything it was drawn from (Infleqt Audit 7b-2): the
 * projected misstatement, the upper limit and the tolerable one side by side, and one
 * sentence. The page concludes nothing.
 */
import type { ReactNode } from 'react';

import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { DataTable, createColumns } from '@/components/ui/table';
import { Heading } from '@/components/ui/typography';
import type { CountResultsView } from '@/app-layer/usecases/audit-inventory-count-results';
import type { ResultGroup } from '@/lib/audit-inventory/result-groups';
import type { ProjectedFigures, Verdict } from '@/lib/audit-inventory/results';

import { useCountWords } from '../../_components/count-ui';

const SAID: Record<Verdict, 'success' | 'warning' | 'error'> = { ENOUGH: 'success', NOT_ENOUGH: 'warning', PROJECTED_ABOVE: 'error', TOO_MANY_ERRORS: 'error' };

function Fact({ label, value, notes }: { label: string; value: string; notes: ReadonlyArray<string | null> }) {
    return (
        <ShadedRow className="min-w-0 space-y-1">
            <dt className="text-xs text-content-muted">{label}</dt>
            <dd className="text-lg font-medium tabular-nums text-content-emphasis wrap-anywhere">{value}</dd>
            {notes.map((note) => note && <dd key={note} className="text-xs text-content-muted">{note}</dd>)}
        </ShadedRow>
    );
}

/** One figure, before and after what the auditor explained. */
interface Row {
    id: string;
    label: string;
    before: ReactNode;
    after: ReactNode;
}

export function SampleSays({ results, currency, onShow }: { results: CountResultsView; currency: string | null; onShow: (group: ResultGroup) => void }) {
    const words = useCountWords();
    const { t, number, cents, booksBy } = words;
    const { projection, draw } = results;
    const { before, after, lines, why } = projection;
    const signed = (amount: string) => cents(amount, currency);

    if (why !== null || before === null || after === null) {
        const missing: [ResultGroup, number, string][] = [
            ['TO_COUNT', lines.toCount, 'results.stillToCount'],
            ['NOT_COMPARED', lines.notComparable, 'results.stillToCompare'],
        ];
        return (
            <section className="space-y-default" aria-labelledby="count-sample-heading" id="count-sample">
                <Heading level={2} id="count-sample-heading">
                    {t('results.sample')}
                </Heading>
                <InlineNotice variant="info" id="count-no-projection">
                    <div className="space-y-tight">
                        <p>{t(`results.noProjection.${why ?? 'NO_LIST'}`)}</p>
                        {missing.map(([group, count, key]) =>
                            count === 0 ? null : (
                                <p key={group} className="flex flex-wrap items-center gap-x-compact">
                                    <span className="tabular-nums">{t(key, { count: number(count), all: number(lines.all) })}</span>
                                    <Button variant="ghost" size="sm" onClick={() => onShow(group)}>
                                        {t('results.showThem')}
                                    </Button>
                                </p>
                            ),
                        )}
                    </div>
                </InlineNotice>
            </section>
        );
    }

    const limitOf = ({ limit }: ProjectedFigures) => (limit === null ? t('results.noLimitTooMany') : signed(limit.amount));
    const byValue = draw?.method === 'VALUE';
    const row = (id: string, of: (figures: ProjectedFigures) => ReactNode): Row => ({ id, label: t(`results.figure.${id}`), before: of(before), after: of(after) });
    const figures = [
        row('total', ({ total }) => signed(total)),
        row('tooHigh', ({ tooHigh }) => signed(tooHigh)),
        row('tooLow', ({ tooLow }) => signed(tooLow)),
        ...(byValue ? [row('limit', limitOf)] : []),
        row('errors', ({ errors }) => number(errors)),
    ];
    const parts = byValue
        ? [
              row('certain', ({ certain }) => signed(certain)),
              row('drawn', ({ drawn }) => signed(drawn)),
              ...(['noErrors', 'forErrors', 'limitCertain', 'notDrawnFrom'] as const).map((id) => row(id, ({ limit }) => (limit === null ? '—' : signed(id === 'limitCertain' ? limit.certain : limit[id])))),
          ]
        : [];
    const columns = createColumns<Row>([
        { id: 'label', header: t('results.figure.name'), accessorFn: (r) => r.label, cell: ({ row: { original: r } }) => <span className="text-content-default">{r.label}</span> },
        { id: 'before', header: t('results.figure.before'), accessorFn: (r) => r.id, cell: ({ row: { original: r } }) => <span className="tabular-nums text-content-muted">{r.before}</span> },
        { id: 'after', header: t('results.figure.after'), accessorFn: (r) => r.id, cell: ({ row: { original: r } }) => <span className="tabular-nums text-content-emphasis">{r.after}</span> },
    ]);
    const table = (rows: Row[], id: string) => <DataTable data-testid={id} data={rows} columns={columns} getRowId={(r) => r.id} selectionEnabled={false} resourceName={() => t('results.figure.name')} />;
    const byHand = results.lines.some(({ basis, state }) => (basis === 'PICKED' || basis === 'FLOOR') && state !== 'WITHDRAWN');

    return (
        <section className="space-y-default" aria-labelledby="count-sample-heading" id="count-sample">
            <Heading level={2} id="count-sample-heading">
                {t('results.sample')}
            </Heading>
            {after.verdict !== null && draw?.certainty != null && (
                <InlineNotice variant={SAID[after.verdict]} id="count-verdict">
                    {t(`results.verdict.${after.verdict}`, { percent: draw.certainty })}
                </InlineNotice>
            )}
            <dl className="grid grid-cols-1 gap-compact md:grid-cols-3" id="count-figures">
                <Fact label={t('results.figure.total')} value={signed(after.total)} notes={[booksBy(after.total, currency), before.total === after.total ? null : t('results.beforeDecisions', { said: booksBy(before.total, currency) })]} />
                {byValue && <Fact label={t('results.figure.limit')} value={limitOf(after)} notes={[draw.certainty === null ? null : t('results.limitHint', { percent: draw.certainty })]} />}
                {draw?.tolerable != null && <Fact label={t('results.tolerable')} value={signed(draw.tolerable)} notes={[t('results.tolerableHint')]} />}
            </dl>
            <div className="space-y-tight text-sm text-content-muted">
                {!byValue && <p id="count-no-limit">{t('results.randomNoLimit')}</p>}
                {lines.notCounted > 0 && (
                    <p id="count-not-counted" className="text-content-default">
                        {t('results.takenAsNothing', { count: number(lines.notCounted) })}{' '}
                        <Button variant="ghost" size="sm" onClick={() => onShow('NOT_COUNTED')}>
                            {t('results.showThem')}
                        </Button>
                    </p>
                )}
                {projection.notDrawnFrom !== null && projection.notDrawnFrom.units > 0 && <p>{t('draw.rest', { count: projection.notDrawnFrom.units, units: number(projection.notDrawnFrom.units), value: cents(projection.notDrawnFrom.value, currency) })}</p>}
                {byHand && <p>{t('results.byHandApart')}</p>}
            </div>
            {table(figures, 'count-figures-table')}
            {parts.length > 0 && (
                <Accordion type="single" collapsible className="rounded-lg border border-border-subtle px-4">
                    <AccordionItem value="parts" density="compact">
                        <AccordionTrigger size="sm" id="count-parts-open" className="min-h-11">
                            <span className="text-left">{t('results.howLimit')}</span>
                        </AccordionTrigger>
                        <AccordionContent size="sm">
                            <div className="space-y-compact pt-1">
                                <p className="text-sm text-content-muted">{t('results.howLimitText')}</p>
                                {table(parts, 'count-parts-table')}
                            </div>
                        </AccordionContent>
                    </AccordionItem>
                </Accordion>
            )}
        </section>
    );
}
