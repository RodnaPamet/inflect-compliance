'use client';

/** What the valuations of the audit found of one item (Infleqt Audit 7c). An item in none of them has nothing here, and that is not the same as "no problem". */
import { ShadedRow } from '@/components/ui/shaded-row';
import { TextLink } from '@/components/ui/text-link';
import { Heading } from '@/components/ui/typography';
import type { ItemValuationView } from '@/app-layer/usecases/audit-inventory';
import { withoutSign } from '@/lib/audit-inventory/result-groups';

import { useValuationWords, valuationHref } from './valuation-ui';

export function ItemValuations({ tenantSlug, valuations }: { tenantSlug: string; valuations: readonly ItemValuationView[] }) {
    const words = useValuationWords();
    const { t, tCount, amount } = words;
    if (valuations.length === 0) return null;
    return (
        <section className="space-y-tight" aria-labelledby="inventory-item-valuations-heading">
            <Heading level={3} id="inventory-item-valuations-heading">
                {t('onItem.title')}
            </Heading>
            <ul className="space-y-tight" id="inventory-item-valuations">
                {valuations.map((of) => (
                    <ShadedRow as="li" key={of.id} className="space-y-1 text-sm wrap-anywhere">
                        <p>
                            <TextLink href={valuationHref(tenantSlug, of.id, of.rows[0])}>{words.name(of)}</TextLink>
                            {of.otherList && <span className="text-content-muted">, {t('onItem.otherList')}</span>}
                            {of.setAside && <span className="text-content-muted">, {t('onItem.setAside')}</span>}
                        </p>
                        {of.rows.map(({ outcome, about, left, whyNot, signs, decision }) => (
                            <p key={outcome} className="text-content-default">
                                {about === null
                                    ? whyNot === null
                                        ? signs.map((sign) => t(`sign.${sign}`)).join('. ')
                                        : t(outcome === 'NOT_COMPARED_WITH_PURCHASE' ? 'item.notCompared' : 'item.notTested', { why: t(`why.${whyNot}`) })
                                    : [
                                          t('onItem.found', { outcome: t(`outcome.${outcome}`), amount: amount(about, of.currency) }),
                                          decision && t(`decision.${decision}`),
                                          decision && decision !== 'ERROR' && left !== null && withoutSign(left) !== '0' && tCount('results.leftAsError', { said: amount(left, of.currency) }),
                                      ]
                                          .filter(Boolean)
                                          .join('. ')}
                            </p>
                        ))}
                    </ShadedRow>
                ))}
            </ul>
        </section>
    );
}
