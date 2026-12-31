'use client';

/**
 * How the lines were drawn (Infleqt Audit 7b): everything another person needs to draw
 * the same ones from the client's file, and the steps to do it in a spreadsheet.
 */
import { useMemo, useState, type ReactNode } from 'react';
import { useLocale } from 'next-intl';

import { Button } from '@/components/ui/button';
import { CopyButton } from '@/components/ui/copy-button';
import { ShadedRow } from '@/components/ui/shaded-row';
import { DataTable, createColumns } from '@/components/ui/table';
import { TextLink } from '@/components/ui/text-link';
import { TOUCH_HIT_AREA_CLASS } from '@inflect/ui/components/ui/hit-area';
import { Heading } from '@/components/ui/typography';
import type { CountLineView, CountView } from '@/app-layer/usecases/audit-inventory-counts';
import { recipeOf } from '@/lib/audit-inventory/draw-recipe';
import { restNotDrawnFrom } from '@/lib/audit-inventory/draw';
import { drawnTwiceSaid } from '@/lib/audit-inventory/results-words';

import { datasetHref } from '../../../datasets/_components/dataset-ui';
import { countHref, saidByDraw, useCountWords } from '../_components/count-ui';

const SHOWN_AT_ONCE = 100;

function Hash({ value }: { value: string }) {
    return (
        <>
            <span className="font-mono text-xs wrap-anywhere">{value}</span>
            <CopyButton value={value} size="sm" className={`relative ml-1 align-middle ${TOUCH_HIT_AREA_CLASS}`} />
        </>
    );
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
    return (
        <section className="space-y-tight" aria-labelledby={`${id}-heading`} id={id}>
            <Heading level={3} id={`${id}-heading`}>
                {title}
            </Heading>
            {children}
        </section>
    );
}

export function DrawPanel({ tenantSlug, count }: { tenantSlug: string; count: CountView }) {
    const words = useCountWords();
    const { t, tInventory, tData, number, money, decimal, moment } = words;
    const locale = useLocale();
    const [shown, setShown] = useState(SHOWN_AT_ONCE);
    const showMore = () => setShown((now) => now + SHOWN_AT_ONCE);
    const { draw, list } = count;
    const currency = list?.currency ?? null;
    const sure = draw?.certainty ?? 95;
    const drawnLines = count.lines.filter(({ basis }) => basis === 'CERTAIN' || basis === 'DRAWN');

    const columns = useMemo(
        () =>
            createColumns<CountLineView>([
                { id: 'code', header: words.field('itemCode'), accessorFn: (l) => l.code ?? '', cell: ({ row: { original: l } }) => <span className="wrap-anywhere">{l.code}</span> },
                { id: 'place', header: words.field('warehouse'), accessorFn: (l) => l.place, cell: ({ row: { original: l } }) => <span className="wrap-anywhere">{words.place(l.place)}</span> },
                { id: 'row', header: t('draw.row'), accessorFn: (l) => l.listLineNo ?? 0, cell: ({ row: { original: l } }) => <span className="tabular-nums">{l.listLineNo === null ? '—' : number(l.listLineNo)}</span> },
                { id: 'value', header: t('lines.bookValue'), accessorFn: (l) => l.bookValue ?? '', cell: ({ row: { original: l } }) => <span className="tabular-nums">{l.bookValue === null ? '—' : decimal(l.bookValue, 2)}</span> },
                { id: 'running', header: t('draw.running'), accessorFn: (l) => l.runningTo ?? '', cell: ({ row: { original: l } }) => <span className="tabular-nums">{l.runningTo === null ? '—' : decimal(l.runningTo, 2)}</span> },
                { id: 'hit', header: t('draw.hit'), accessorFn: (l) => l.hitAt ?? '', cell: ({ row: { original: l } }) => <span className="tabular-nums">{l.hitAt === null ? t('basis.CERTAIN') : [l.hitAt, l.secondHitAt].flatMap((at) => (at === null ? [] : [decimal(at, 2)])).join('; ')}</span> },
            ]),
        [words, t, number, decimal],
    );

    const by = t('draw.byAt', { name: count.drawnBy.name ?? tData('someone'), at: moment(count.drawnAt) });
    if (!draw || !list) {
        return (
            <p className="text-sm text-content-default" id="count-no-draw">
                {t('draw.none')} {by}
            </p>
        );
    }
    const byValue = count.method === 'VALUE';
    const [last] = draw.rounds.slice(-1);
    const rest = byValue ? restNotDrawnFrom(draw) : null;
    // Drawn before each step had a start of its own.
    const oneStart = byValue && draw.methodVersion === 1;
    const noChance = t(rest ? 'draw.usedUp' : 'draw.allCertain');
    const twice = drawnTwiceSaid(count.lines.filter(({ secondHitAt }) => secondHitAt !== null).length, words);
    const itemsOf = (units: number) => t('draw.leftOutOf', { count: units, units: number(units) });
    const facts: [string, ReactNode][] = [
        [t('draw.drawn'), by],
        [t('list.method'), t('draw.version', { method: t(`method.${count.method}`), version: draw.methodVersion })],
        [tInventory('list'), <TextLink key="list" href={datasetHref(tenantSlug, list.datasetId)}>{list.label}</TextLink>],
        ...(draw.file ? ([[t('draw.file'), <span key="file" className="wrap-anywhere">{draw.file.name}</span>]] as [string, ReactNode][]) : []),
        [t('form.places'), count.places.length === 0 ? t('form.allPlaces') : `${count.places.map(words.place).join(', ')}. ${t('draw.placesHint')}`],
        [t('draw.unit'), t(draw.byPlace ? 'draw.unitPlace' : 'draw.unitItem')],
        [t('draw.population'), t('draw.populationOf', { count: draw.populationUnits, units: number(draw.populationUnits), value: draw.populationValue === null ? t('draw.noValue') : money(draw.populationValue, currency) })],
        ...(byValue && draw.tolerable
            ? ([
                  [t('form.tolerable', { currency: currency ?? '' }), money(draw.tolerable, currency)],
                  [t('form.certainty'), t('draw.factor', { percent: sure, factor: draw.factor ?? '' })],
              ] as [string, ReactNode][])
            : []),
        ...(draw.asked !== null ? ([[t('form.asked'), number(draw.asked)], [t('form.sizeReason'), draw.sizeReason]] as [string, ReactNode][]) : []),
        ...(draw.interval ? ([[t('draw.interval'), money(draw.interval, currency)]] as [string, ReactNode][]) : []),
        oneStart ? [t('draw.start'), draw.startAt === null ? noChance : money(draw.startAt, currency)] : [t('draw.seed'), draw.seed === null ? noChance : <Hash key="seed" value={draw.seed} />],
        ...(draw.redrawReason ? ([[t('form.redrawReason'), draw.redrawReason]] as [string, ReactNode][]) : []),
        ...(draw.file ? ([[t('draw.fileHash'), <Hash key="hash" value={draw.file.sha256} />]] as [string, ReactNode][]) : []),
        [t('draw.listHash'), <Hash key="content" value={list.contentHash} />],
    ];
    const steps = recipeOf(count, words, locale);
    return (
        <div className="space-y-section">
            <Section id="count-draw-facts" title={t('draw.title')}>
                <p className="text-sm text-content-muted">{t(byValue ? 'draw.aboutValue' : 'draw.aboutRandom')}</p>
                <dl className="grid grid-cols-1 gap-default text-sm sm:grid-cols-2">
                    {facts.map(([label, value]) => (
                        <div key={label} className="min-w-0">
                            <dt className="text-xs text-content-muted">{label}</dt>
                            <dd className="text-content-default wrap-anywhere">{value}</dd>
                        </div>
                    ))}
                </dl>
            </Section>

            {byValue && (
                <Section id="count-shows" title={t('draw.shows')}>
                    {rest && <p className="text-sm text-content-default">{t('draw.rest', { count: rest.units, units: number(rest.units), value: money(rest.value, currency) })}</p>}
                    {!rest && <p className="text-sm text-content-default">{saidByDraw(count, words)?.text ?? t('draw.limitAll')}</p>}
                    <p className="text-sm text-content-muted">{t('draw.notUnderstated')}</p>
                    {oneStart && draw.startAt !== null && <p className="text-sm text-content-muted" id="count-repeats">{t('draw.repeats')}</p>}
                </Section>
            )}

            <Section id="count-left-out" title={t('draw.leftOut')}>
                {draw.leftOut.length === 0 ? (
                    <p className="text-sm text-content-muted">{t('draw.leftOutNone')}</p>
                ) : (
                    <>
                        <ul className="space-y-1 text-sm text-content-default">
                            {draw.leftOut.map(({ reason, units, value }) => (
                                <li key={reason} className="wrap-anywhere">
                                    {t(`draw.reason.${reason}`)}: {itemsOf(units)}
                                    {value !== null && `, ${money(value, currency)}`}
                                </li>
                            ))}
                        </ul>
                        <p className="text-sm text-content-muted">{t('draw.leftOutHint')}</p>
                    </>
                )}
            </Section>

            {draw.rounds.length > 0 && (
                <Section id="count-rounds" title={t('draw.rounds')}>
                    <ol className="space-y-1 text-sm text-content-default">
                        {draw.rounds.map((round, i) => (
                            <li key={i} className="wrap-anywhere">
                                {t('draw.round', { number: i + 1, total: money(round.total, currency), interval: money(round.interval, currency), count: round.taken, units: number(round.taken), value: money(round.takenValue, currency) })}
                            </li>
                        ))}
                    </ol>
                    {draw.startAt !== null && last && <p className="text-sm text-content-muted">{t(oneStart ? 'draw.hits' : 'draw.hitsInSteps', { start: decimal(draw.startAt, 2), interval: decimal(last.interval, 2) })}</p>}
                </Section>
            )}

            {byValue && drawnLines.length > 0 && (
                <Section id="count-hits" title={t('draw.drawnLines')}>
                    {twice && <p className="text-sm text-content-default" id="count-drawn-twice">{twice}</p>}
                    <DataTable data-testid="count-hits-table" data={drawnLines.slice(0, shown)} columns={columns} getRowId={(line) => line.id} selectionEnabled={false} resourceName={(plural) => tInventory(plural ? 'resourcePlural' : 'resourceSingular')} />
                    {drawnLines.length > shown && (
                        <Button variant="secondary" size="sm" onClick={showMore}>
                            {t('enter.showMore', { count: number(drawnLines.length - shown) })}
                        </Button>
                    )}
                </Section>
            )}

            <Section id="count-recipe" title={t('recipe.title')}>
                <p className="text-sm text-content-muted">{t(!byValue ? 'recipe.hintRandom' : oneStart || draw.seed === null ? 'recipe.hintValue' : 'recipe.hintSeed')}</p>
                <ol className="list-decimal space-y-1 pl-5 text-sm text-content-default">
                    {steps.map((step, i) => (
                        <li key={i} className="wrap-anywhere">
                            {step}
                        </li>
                    ))}
                </ol>
            </Section>

            <Section id="count-all-draws" title={t('draws', { count: count.drawsFromList })}>
                <ul className="space-y-tight">
                    {count.draws.map((one) => (
                        <ShadedRow as="li" key={one.id} selected={one.id === count.id} className="text-sm wrap-anywhere">
                            {one.id === count.id ? <span className="font-medium text-content-emphasis">{words.name(one)}</span> : <TextLink href={countHref(tenantSlug, one.id)}>{words.name(one)}</TextLink>}
                            <span className="text-content-muted">
                                {' '}
                                {t(`method.${one.method}`)}, {t('draw.byAt', { name: one.drawnBy.name ?? tData('someone'), at: moment(one.drawnAt) })}
                                {one.setAside && `, ${t('state.setAside')}`}
                            </span>
                        </ShadedRow>
                    ))}
                </ul>
            </Section>
        </div>
    );
}
