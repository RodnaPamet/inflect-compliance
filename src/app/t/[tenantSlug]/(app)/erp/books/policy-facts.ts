/** A version of the VAT and numbering settings as label and value pairs (Inflect Business), the same on the page and in the approval. */
import { seriesNumberText, seriesOf, type SetupPolicy } from '@/lib/erp/setup-ui';
import type { ErpTranslate } from '../_shared/use-erp-ui';

export function policyFacts(t: ErpTranslate, policy: SetupPolicy, day: (value: string) => string): Array<readonly [string, string]> {
    const from = (kind: 'INVOICE' | 'PROTOCOL') => {
        const series = seriesOf(policy, kind);
        return series ? seriesNumberText(series.prefix, series.nextNumber) ?? '—' : '—';
    };
    return [
        [t('erp.setup.policy.vatStatus'), t(`erp.setup.vatStatus.${policy.vatStatus}`)],
        [t('erp.setup.policy.effectiveFrom'), day(policy.effectiveFrom)],
        [t('erp.setup.policy.invoicesFrom'), from('INVOICE')],
        [t('erp.setup.policy.protocolsFrom'), from('PROTOCOL')],
    ];
}
