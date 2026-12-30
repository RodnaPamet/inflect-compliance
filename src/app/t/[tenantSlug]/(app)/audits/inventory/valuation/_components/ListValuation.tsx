'use client';

/** What the newest valuation of the list on the screen found (Infleqt Audit 7c), with what it could not test: no price is not the same as no problem. */
import { TextLink } from '@/components/ui/text-link';
import type { ListValuationView } from '@/app-layer/usecases/audit-inventory';
import { VALUATION_FOUND } from '@/lib/audit-inventory/valuation';

import { useValuationWords, valuationHref } from './valuation-ui';

export function ListValuation({ tenantSlug, valuation, currency }: { tenantSlug: string; valuation: ListValuationView; currency: string | null }) {
    const words = useValuationWords();
    const { t, items, amount } = words;
    const { id, someGroups, found, notTested } = valuation;
    const some = VALUATION_FOUND.filter((outcome) => found[outcome].items > 0);
    return (
        <div className="space-y-1 text-sm text-content-default" id="inventory-valuation">
            <p>
                <TextLink href={valuationHref(tenantSlug, id)}>{t('onList.found', { name: words.name(valuation) })}</TextLink> {someGroups && t('onList.someGroups')}
            </p>
            <ul className="list-disc space-y-1 pl-5">
                {some.map((outcome) => (
                    <li key={outcome}>{t('onList.one', { outcome: t(`outcome.${outcome}`), items: items(found[outcome].items), amount: amount(found[outcome].amount, currency) })}</li>
                ))}
                {some.length === 0 && <li>{t('conclusion.then.none')}</li>}
                {notTested.items > 0 && <li>{t('conclusion.then.notTested', { items: items(notTested.items), value: amount(notTested.value, currency) })}</li>}
            </ul>
        </div>
    );
}
