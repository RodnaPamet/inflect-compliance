'use client';

/** The other valuations of the audit (Infleqt Audit 7c). A new one does not undo what an earlier one showed, so whoever reads this one reads those too. */
import { ShadedRow } from '@/components/ui/shaded-row';
import { TextLink } from '@/components/ui/text-link';
import { Heading } from '@/components/ui/typography';
import type { RunSummary } from '@/app-layer/usecases/audit-inventory-runs';
import { notTestedOf, testedOf } from '@/lib/audit-inventory/valuation';
import { valuationSaid } from '@/lib/audit-inventory/valuation-words';

import { standingOfConclusion } from '../../counts/_components/count-ui';
import { foundByOutcome, useValuationWords, valuationHref } from '../_components/valuation-ui';

export function OtherValuations({ tenantSlug, runs }: { tenantSlug: string; runs: readonly RunSummary[] }) {
    const words = useValuationWords();
    const { t, tCount, day } = words;
    if (runs.length === 0) return null;
    return (
        <section className="space-y-tight" aria-labelledby="valuation-others-heading" id="valuation-others">
            <Heading level={2} id="valuation-others-heading">
                {t('others.title')}
            </Heading>
            <p className="text-sm text-content-muted">{t('others.text')}</p>
            <ul className="space-y-tight">
                {runs.map((run) => {
                    const { list, figures, setAside } = run;
                    return (
                        <ShadedRow as="li" key={run.id} className="space-y-1 text-sm text-content-default wrap-anywhere">
                            <p>
                                <TextLink href={valuationHref(tenantSlug, run.id)}>{words.name(run)}</TextLink>, {list.label}, {day(list.day)}
                            </p>
                            {valuationSaid(testedOf(figures), foundByOutcome(figures), notTestedOf(figures), words.said(list.currency)).map((one) => (
                                <p key={one}>{one}</p>
                            ))}
                            {!setAside && (
                                <p>
                                    {tCount('conclusion.title')}: {tCount(`conclusion.state.${standingOfConclusion(run.conclusion).key}`)}
                                </p>
                            )}
                            {setAside && (
                                <p className="text-content-muted">
                                    {t('others.aside', { why: t(`aside.code.${setAside.code}`) })} {setAside.note}
                                </p>
                            )}
                        </ShadedRow>
                    );
                })}
            </ul>
        </section>
    );
}
