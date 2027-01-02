'use client';

/** What is left to do about the part of a bill's VAT that cannot be claimed, if anything is. */
import { useLocale } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import type { BillTaxToCost } from '@/lib/erp/bills-ui';
import { useErpT } from '../../_shared/use-erp-ui';
import { salesMoneyText } from '../../sales-orders/sales-orders-ui';

export function BillTaxNotice({ tax }: { tax: BillTaxToCost }) {
    const t = useErpT();
    const locale = useLocale();
    if (tax.state === 'NOTHING' || tax.state === 'UNDECIDED' || tax.state === 'MOVED') return null;
    const amount = 'amountMinor' in tax ? salesMoneyText(tax.amountMinor, tax.currency, locale) : '';
    return (
        <InlineNotice variant={tax.state === 'MOVED_OTHERWISE' || tax.state === 'KEPT_BY_ASSET' ? 'warning' : 'info'} id="erp-bill-tax-to-cost">
            {t(`erp.bills.moveTax.state.${tax.state}`, { amount })}
        </InlineNotice>
    );
}
