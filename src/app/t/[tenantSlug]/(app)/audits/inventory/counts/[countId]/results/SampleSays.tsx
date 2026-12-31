'use client';

/**
 * What the sample says of everything it was drawn from (Infleqt Audit 7b-2): the
 * projected misstatement, the upper limit and the tolerable one side by side, and one
 * sentence with what it is about. Whatever makes a shortage go without a decision is
 * said beside them. The page concludes nothing.
 */
import type { ReactNode } from 'react';

import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { DataTable, createColumns } from '@/components/ui/table';
import { TextLink } from '@/components/ui/text-link';
import { Heading } from '@/components/ui/typography';
import type { CountResultsView } from '@/app-layer/usecases/audit-inventory-count-results';
import type { ResultGroup } from '@/lib/audit-inventory/result-groups';
import type { ProjectedFigures, Verdict } from '@/lib/audit-inventory/results';
import { booksSaid, drawnTwiceSaid, otherwiseSaid, scopeSaid, verdictSaid } from '@/lib/audit-inventory/results-words';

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

const Scope = ({ said }: { said: readonly string[] }) => (
    <div id="count-scope">
        {said.map((one) => (
            <p key={one} className="wrap-anywhere">
                {one}
            </p>
        ))}
    </div>
);

function Asked({ id, text, onShow }: { id: string; text: string; onShow: () => void }) {
    const { t } = useCountWords();
    return (
        <p id={id}>
            {text}{' '}
            <Button variant="ghost" size="sm" onClick={onShow}>
                {t('results.showThem')}
            </Button>
        </p>
    );
}

/** What is known beside the sample: errors in lines nobody drew. They are in none of its figures. */
function OutsideTheSample({ results, currency }: { results: CountResultsView; currency: string | null }) {
    const words = useCountWords();
    const { t, number } = words;
    const { byHand, lines } = results;
    if (results.draw === null || !lines.some(({ basis, state }) => (basis === 'PICKED' || basis === 'FLOOR') && state !== 'WITHDRAWN')) return null;
    return (
        <div className="space-y-tight text-sm" id="count-by-hand">
            <p className="text-content-muted">{t('results.byHandApart')}</p>
            {byHand.errors > byHand.withoutValue && <p className="text-content-default">{t('results.byHandErrors', { said: booksSaid(byHand, words.said(currency)) })}</p>}
            {byHand.withoutValue > 0 && <p className="text-content-default">{t('results.byHandWithoutValue', { count: number(byHand.withoutValue) })}</p>}
        </div>
    );
}

/** One figure, before and after what the auditor explained. */
interface Row {
    id: string;
    label: string;
    before: ReactNode;
    after: ReactNode;
}

export function SampleSays({ results, currency, onShow, onPlaces, compareHref }: { results: CountResultsView; currency: string | null; onShow: (group: ResultGroup) => void; onPlaces: () => void; /** Where the count is brought to the list's day (Infleqt Audit 7e). */ compareHref?: string }) {
    const words = useCountWords();
    const { t, number, cents } = words;
    const said = words.said(currency);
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
                        {why === 'COUNT_NEEDS_COMPARISON' && (
                            <p id="count-what-to-compare">
                                {t('results.whatToCompare')}{' '}
                                <Button variant="ghost" size="sm" onClick={onPlaces}>
                                    {t('results.toPlaces')}
                                </Button>
                                {compareHref && (
                                    <TextLink href={compareHref} id="count-to-comparison" className="ml-1 inline-flex min-h-11 items-center text-sm">
                                        {t('results.toComparison')}
                                    </TextLink>
                                )}
                            </p>
                        )}
                    </div>
                </InlineNotice>
                <OutsideTheSample results={results} currency={currency} />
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
    const limitText = ({ limit }: ProjectedFigures) => limit && limit.amount;
    const changed = [before, after].map((figures) => JSON.stringify([figures.total, figures.tooHigh, figures.tooLow, limitText(figures)]));
    const sentence = (figures: ProjectedFigures) =>
        figures.verdict === null || draw?.certainty == null || draw.tolerable === null ? null : verdictSaid(figures.verdict, { ...figures, limit: limitText(figures) }, { certainty: draw.certainty, tolerable: draw.tolerable }, said);
    const verdict = after.verdict && sentence(after);
    /** The decisions are what makes it enough, or not enough. */
    const turned = before.verdict !== after.verdict;
    const twice = drawnTwiceSaid(results.lines.filter(({ hits }) => hits === 2).length, said);
    const scope = draw === null ? [] : scopeSaid(draw, results.count.places, said);

    return (
        <section className="space-y-default" aria-labelledby="count-sample-heading" id="count-sample">
            <Heading level={2} id="count-sample-heading">
                {t('results.sample')}
            </Heading>
            {verdict ? (
                <InlineNotice variant={turned && after.verdict === 'ENOUGH' ? 'info' : SAID[after.verdict!]} id="count-verdict">
                    <div className="space-y-tight">
                        <p>
                            {turned && `${t('results.verdictAfter')} `}
                            {verdict}
                        </p>
                        {turned && <p id="count-verdict-before">{`${t('results.verdictBefore')} ${sentence(before)}`}</p>}
                        {after.verdict !== 'ENOUGH' && <p>{t('results.whatNow')}</p>}
                        <Scope said={scope} />
                    </div>
                </InlineNotice>
            ) : (
                <div className="text-sm text-content-default">
                    <Scope said={scope} />
                </div>
            )}
            <dl className="grid grid-cols-1 gap-compact md:grid-cols-3" id="count-figures">
                <Fact label={t('results.figure.total')} value={signed(after.total)} notes={[booksSaid(after, said), changed[0] === changed[1] ? null : t('results.beforeDecisions', { said: `${signed(before.total)}, ${booksSaid(before, said)}` })]} />
                {byValue && (
                    <Fact
                        label={t('results.figure.limit')}
                        value={limitOf(after)}
                        notes={[after.limit === null || draw.certainty === null ? null : t('results.limitHint', { percent: draw.certainty }), limitText(before) === limitText(after) ? null : t('results.beforeDecisionsLimit', { amount: limitOf(before) })]}
                    />
                )}
                {draw?.tolerable != null && <Fact label={t('results.tolerable')} value={signed(draw.tolerable)} notes={[t('results.tolerableHint')]} />}
            </dl>
            <div className="space-y-tight text-sm text-content-default">
                {lines.notCounted > 0 && <Asked id="count-not-counted" text={t('results.takenAsNothing', { count: number(lines.notCounted) })} onShow={() => onShow('NOT_COUNTED')} />}
                {otherwiseSaid(lines, said).map(({ group, text }) => (
                    <Asked key={group} id={group === 'CHECKED_OTHERWISE' ? 'count-checked-otherwise' : 'count-said-otherwise'} text={text} onShow={() => onShow(group)} />
                ))}
                {twice && <p id="count-drawn-twice">{twice}</p>}
                {projection.notDrawnFrom !== null && projection.notDrawnFrom.units > 0 && <p>{t('draw.rest', { count: projection.notDrawnFrom.units, units: number(projection.notDrawnFrom.units), value: cents(projection.notDrawnFrom.value, currency) })}</p>}
                <OutsideTheSample results={results} currency={currency} />
                <p className="text-content-muted" id={byValue ? 'count-not-understated' : 'count-no-limit'}>
                    {t(byValue ? 'draw.notUnderstated' : 'results.randomNoLimit')}
                </p>
            </div>
            <Accordion type="single" collapsible className="rounded-lg border border-border-subtle px-4">
                <AccordionItem value="parts" density="compact">
                    <AccordionTrigger size="sm" id="count-parts-open" className="min-h-11">
                        <span className="text-left">{t('results.howLimit')}</span>
                    </AccordionTrigger>
                    <AccordionContent size="sm">
                        <div className="space-y-compact pt-1">
                            <p className="text-sm text-content-muted">{t('results.howLimitText')}</p>
                            {table(figures, 'count-figures-table')}
                            {parts.length > 0 && table(parts, 'count-parts-table')}
                        </div>
                    </AccordionContent>
                </AccordionItem>
            </Accordion>
        </section>
    );
}
