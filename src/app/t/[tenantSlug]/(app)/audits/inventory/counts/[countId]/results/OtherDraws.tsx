'use client';

/**
 * What the other draws from the same list found (Infleqt Audit 7b-2). A new draw does
 * not undo what an earlier one showed, so whoever reads this one reads those too.
 */
import { ShadedRow } from '@/components/ui/shaded-row';
import { TextLink } from '@/components/ui/text-link';
import { Heading } from '@/components/ui/typography';
import type { CountResultsView } from '@/app-layer/usecases/audit-inventory-count-results';
import { verdictSaid } from '@/lib/audit-inventory/results-words';

import { countHref, useCountWords } from '../../_components/count-ui';

export function OtherDraws({ tenantSlug, draws }: { tenantSlug: string; draws: CountResultsView['otherDraws'] }) {
    const words = useCountWords();
    const { t, number } = words;
    if (draws.length === 0) return null;
    return (
        <section className="space-y-tight" aria-labelledby="count-other-draws-heading" id="count-other-draws">
            <Heading level={2} id="count-other-draws-heading">
                {t('results.otherDraws.title')}
            </Heading>
            <p className="text-sm text-content-muted">{t('results.otherDraws.text')}</p>
            <ul className="space-y-tight">
                {draws.map(({ id, number: of, label, setAside, lines, currency, certainty, tolerable, figures }) => (
                    <ShadedRow as="li" key={id} className="space-y-1 text-sm text-content-default wrap-anywhere">
                        <p>
                            <TextLink href={countHref(tenantSlug, id, 'results')}>{words.name({ number: of, label })}</TextLink>
                        </p>
                        <p>{t('results.otherDraws.lines', { answered: number(lines.answered), all: number(lines.all), errors: number(lines.errors) })}</p>
                        {figures?.verdict != null && certainty !== null && tolerable !== null && <p>{verdictSaid(figures.verdict, { ...figures, limit: figures.limit && figures.limit.amount }, { certainty, tolerable }, words.said(currency))}</p>}
                        {setAside && (
                            <p className="text-content-muted">
                                {t('results.otherDraws.aside', { why: t(`aside.code.${setAside.code}`) })} {setAside.note}
                            </p>
                        )}
                    </ShadedRow>
                ))}
            </ul>
        </section>
    );
}
