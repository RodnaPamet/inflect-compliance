'use client';

/** What the newest valuation of the list on the screen found (Infleqt Audit 7c), with what it compared and what it could not test: no price is not the same as no problem. */
import { TextLink } from '@/components/ui/text-link';
import type { ListValuationView } from '@/app-layer/usecases/audit-inventory';
import { valuationSaid } from '@/lib/audit-inventory/valuation-words';

import { useValuationWords, valuationHref } from './valuation-ui';

export function ListValuation({ tenantSlug, valuation, currency }: { tenantSlug: string; valuation: ListValuationView; currency: string | null }) {
    const words = useValuationWords();
    const { t, tCount } = words;
    const { id, someGroups, tested, found, notTested, conclusion } = valuation;
    return (
        <div className="space-y-1 text-sm text-content-default" id="inventory-valuation">
            <p>
                <TextLink href={valuationHref(tenantSlug, id)}>{t('onList.found', { name: words.name(valuation) })}</TextLink> {someGroups && t('onList.someGroups')}
            </p>
            <ul className="list-disc space-y-1 pl-5">
                {valuationSaid(tested, found, notTested, words.said(currency)).map((one) => (
                    <li key={one}>{one}</li>
                ))}
                <li>
                    {tCount('conclusion.title')}: {tCount(`conclusion.state.${conclusion}`)}
                </li>
            </ul>
        </div>
    );
}
