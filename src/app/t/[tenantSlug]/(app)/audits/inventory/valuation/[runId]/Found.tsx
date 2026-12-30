'use client';

/**
 * What a valuation found (Infleqt Audit 7c). How much was tested always stands beside how
 * much of it was really sold, and what was not tested is said with its reason and value,
 * because no price is not the same as no problem. The words are "carried above what it
 * can be sold for": whether something has to be written down is the auditor's to say.
 */
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { TextLink } from '@/components/ui/text-link';
import { Heading } from '@/components/ui/typography';
import type { RunView } from '@/app-layer/usecases/audit-inventory-runs';
import { foundOf, percentOf, type NotTested, type ValuationOutcome } from '@/lib/audit-inventory/valuation';

import { countHref } from '../../counts/_components/count-ui';
import { useValuationWords } from '../_components/valuation-ui';

function Fact({ id, label, value, note }: { id: string; label: string; value: string; note: string | null }) {
    return (
        <ShadedRow className="min-w-0 space-y-1" id={id}>
            <dt className="text-xs text-content-muted">{label}</dt>
            <dd className="text-lg font-medium tabular-nums text-content-emphasis wrap-anywhere">{value}</dd>
            {note && <dd className="text-xs text-content-muted">{note}</dd>}
        </ShadedRow>
    );
}

function Reasons({ id, title, text, reasons, currency, onShow }: { id: string; title: string; text?: string; reasons: ReadonlyArray<NotTested<string>>; currency: string | null; onShow?: () => void }) {
    const { t, items, amount } = useValuationWords();
    return (
        <section className="space-y-tight" aria-labelledby={`${id}-heading`} id={id}>
            <Heading level={3} id={`${id}-heading`}>
                {title}
            </Heading>
            {text && <p className="text-sm text-content-muted">{text}</p>}
            <ul className="space-y-1 text-sm text-content-default">
                {[...reasons]
                    .sort((a, b) => b.items - a.items)
                    .map(({ why, items: count, value }) => (
                        <li key={why} className="flex flex-wrap justify-between gap-x-default border-b border-border-subtle py-1 last:border-b-0">
                            <span className="min-w-0">{t(`why.${why}`)}</span>
                            <span className="tabular-nums text-content-muted">
                                {items(count)}, {amount(value, currency)}
                            </span>
                        </li>
                    ))}
            </ul>
            {onShow && (
                <Button variant="ghost" size="sm" onClick={onShow}>
                    {t('result.showThem')}
                </Button>
            )}
        </section>
    );
}

export function Found({ tenantSlug, run, onShow, onOpen }: { tenantSlug: string; run: RunView; onShow: (outcome: ValuationOutcome) => void; onOpen: (at: { outcome: ValuationOutcome; rank: number }) => void }) {
    const words = useValuationWords();
    const { t, tCount, number, day, amount, items, pieces } = words;
    const { figures: { all, selling, purchases, arithmetic, nothingInStock }, list: { currency } } = run;
    const money = (value: string) => amount(value, currency);
    const ofAll = (part: string) => t('result.ofAll', { part: money(part), all: money(all.value) });
    const none = (tested: number) => t(tested === 0 ? 'result.nothingTested' : 'result.none');
    const own = foundOf(run.figures, 'DOES_NOT_MULTIPLY');
    const testedPercent = selling && percentOf(selling.tested.value, all.value);
    const soldPercent = selling?.soldValue ? percentOf(selling.soldValue, all.value) : null;
    const small = [
        ...(selling && selling.small.items > 0 ? [t('result.small.selling', { items: items(selling.small.items), amount: money(selling.small.amount) })] : []),
        ...(purchases && purchases.small.items > 0 ? [t('result.small.purchases', { items: items(purchases.small.items), amount: money(purchases.small.amount) })] : []),
        ...(arithmetic && arithmetic.small.items > 0 ? [t('result.small.own', { items: items(arithmetic.small.items), amount: money(arithmetic.small.amount) })] : []),
    ];
    const signs = [...Object.entries(selling?.signs ?? {}), ...Object.entries(purchases?.signs ?? {})].filter(([, count]) => count > 0);
    const unnamed = (selling?.unitNotNamed ?? 0) + (purchases?.unitNotNamed ?? 0);
    return (
        <section className="space-y-default" aria-labelledby="valuation-found-heading" id="valuation-found">
            <Heading level={2} id="valuation-found-heading">
                {t('result.found')}
            </Heading>
            {selling === null && (
                <InlineNotice variant="info" id="valuation-not-compared">
                    {t('result.notComparedSelling')}
                </InlineNotice>
            )}
            <dl className="grid grid-cols-1 gap-tight md:grid-cols-3">
                {selling && (
                    <>
                        <Fact
                            id="valuation-tested"
                            label={t('result.tested')}
                            value={ofAll(selling.tested.value)}
                            note={testedPercent === null ? t('result.testedItems', { items: number(selling.tested.items), all: number(all.items) }) : t('result.testedNote', { percent: number(testedPercent), items: number(selling.tested.items), all: number(all.items) })}
                        />
                        <Fact
                            id="valuation-sold"
                            label={t('result.sold')}
                            value={selling.soldValue === null ? t('result.soldUnknown') : money(selling.soldValue)}
                            note={selling.soldValue === null ? t('result.soldUnknownNote') : soldPercent === null ? t('result.soldNoteOnly') : t('result.soldNote', { percent: number(soldPercent) })}
                        />
                        <Fact
                            id="valuation-above"
                            label={t('result.above')}
                            value={selling.above.items === 0 ? none(selling.tested.items) : money(selling.above.amount)}
                            note={selling.above.items > 0 ? items(selling.above.items) : selling.tested.items === 0 ? t('result.nothingTestedNote') : null}
                        />
                    </>
                )}
                {purchases && (
                    <Fact
                        id="valuation-above-cost"
                        label={t('result.aboveCost')}
                        value={purchases.above.items === 0 ? none(purchases.tested.items) : money(purchases.above.amount)}
                        note={t('result.costNote', { items: items(purchases.above.items), tested: number(purchases.tested.items), all: number(all.items), value: money(purchases.tested.value) })}
                    />
                )}
                {arithmetic && (
                    <Fact
                        id="valuation-own"
                        label={t('result.own')}
                        value={own.items === 0 ? t('result.none') : money(own.amount)}
                        note={own.items === 0 ? t('result.ownNone') : t('result.ownNote', { items: items(own.items), high: money(arithmetic.tooHigh.amount), low: money(arithmetic.tooLow.amount) })}
                    />
                )}
            </dl>
            <p className="text-sm text-content-muted">{t('result.apart')}</p>
            {small.length > 0 && (
                <div className="space-y-1 text-sm text-content-default" id="valuation-small">
                    {small.map((one) => (
                        <p key={one}>{one}</p>
                    ))}
                </div>
            )}
            {(signs.length > 0 || unnamed > 0) && (
                <section className="space-y-tight" aria-labelledby="valuation-signs-heading" id="valuation-signs">
                    <Heading level={3} id="valuation-signs-heading">
                        {t('result.signs')}
                    </Heading>
                    <ul className="list-disc space-y-1 pl-5 text-sm text-content-default">
                        {signs.map(([sign, count]) => (
                            <li key={sign}>{t('result.sign', { sign: t(`sign.${sign}`), items: items(count) })}</li>
                        ))}
                        {unnamed > 0 && <li>{t('result.unitNotNamed', { items: items(unnamed) })}</li>}
                    </ul>
                </section>
            )}
            {selling && (selling.notTested.length > 0 ? <Reasons id="valuation-not-tested" title={t('result.notTested')} text={t('result.notTestedText')} reasons={selling.notTested} currency={currency} onShow={() => onShow('NOT_TESTED')} /> : selling.tested.items > 0 && <p className="text-sm text-content-default">{t('result.allTested')}</p>)}
            {purchases && purchases.notTested.length > 0 && <Reasons id="valuation-not-tested-cost" title={t('result.notTestedCost')} reasons={purchases.notTested} currency={currency} onShow={selling === null ? () => onShow('NOT_TESTED') : undefined} />}
            {nothingInStock > 0 && <p className="text-sm text-content-muted">{t('result.nothingInStock', { items: items(nothingInStock) })}</p>}
            {run.damaged.length > 0 && (
                <section className="space-y-tight" aria-labelledby="valuation-damaged-heading" id="valuation-damaged">
                    <Heading level={3} id="valuation-damaged-heading">
                        {t('result.damaged')}
                    </Heading>
                    <p className="text-sm text-content-muted">{t('result.damagedText')}</p>
                    <ul className="space-y-tight">
                        {run.damaged.map((one) => (
                            <ShadedRow as="li" key={`${one.code} ${one.count.id}`} className="space-y-1 text-sm text-content-default wrap-anywhere">
                                <p className="text-content-emphasis">{one.name ? `${one.name}, ${one.code}` : one.code}</p>
                                <p>
                                    {t('result.damagedItem', { damaged: pieces(one.damaged, one.unit), counted: pieces(one.counted, one.unit), day: day(one.count.countedOn) })}{' '}
                                    <TextLink href={countHref(tenantSlug, one.count.id, 'results')}>{tCount('name', { number: one.count.number, label: one.count.label })}</TextLink>
                                </p>
                                {one.listed.map((at) => (
                                    <Button key={at.outcome} variant="ghost" size="sm" className="max-w-full" onClick={() => onOpen(at)}>
                                        <span className="truncate">{t(`outcome.${at.outcome}`)}</span>
                                    </Button>
                                ))}
                            </ShadedRow>
                        ))}
                    </ul>
                </section>
            )}
        </section>
    );
}
