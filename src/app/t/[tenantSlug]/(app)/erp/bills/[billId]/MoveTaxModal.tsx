'use client';

/**
 * Put the part of a bill's VAT that cannot be claimed into the cost of what
 * was bought. The amount and the day are the server's and are only shown; the
 * account is the bill's own unless the person chooses another one.
 */
import { useCallback, useState } from 'react';
import { useLocale } from 'next-intl';
import { formatDate } from '@inflect/ui/lib/format-date';
import { billPath, defaultAccount, type AccountChoice, type BillTaxToCost } from '@/lib/erp/bills-ui';
import { ActModal } from '../../_shared/ActModal';
import { SelectField } from '../../_shared/SelectField';
import { useDocAct, type DocRefusal } from '../../_shared/use-doc-act';
import { useErpT } from '../../_shared/use-erp-ui';
import { salesMoneyText } from '../../sales-orders/sales-orders-ui';
import { MOVE_TAX_REFUSALS } from '../refusals';

export function MoveTaxModal({ billId, tax, accounts, onClose, onDone, onStale }: {
    billId: string;
    tax: Extract<BillTaxToCost, { state: 'READY' }>;
    accounts: readonly AccountChoice[];
    onClose: () => void;
    onDone: () => void;
    onStale: () => void;
}) {
    const t = useErpT();
    const locale = useLocale();
    const [cost, setCost] = useState(() => defaultAccount(accounts, tax.costAccountCode));

    // Somebody decided the bill, or a month was closed, while this was open: the page is read again.
    const explain = useCallback((refusal: DocRefusal): string | null => {
        if (refusal.reason === 'ERP_TAX_TO_COST_CHANGED' || refusal.reason === 'ERP_TAX_TO_COST_MADE') onStale();
        return null;
    }, [onStale]);
    const act = useDocAct('bill-tax-to-cost', MOVE_TAX_REFUSALS, { onStale, explain });

    const submit = async () => {
        if (await act.send(`${billPath(billId)}/tax-to-cost`, { expectedAmountMinor: tax.amountMinor, costAccount: cost })) onDone();
    };
    return (
        <ActModal
            id="erp-bill-move-tax-form"
            title={t('erp.bills.moveTax.title')}
            description={t(tax.ownMonth ? 'erp.bills.moveTax.description' : 'erp.bills.moveTax.descriptionLater', {
                amount: salesMoneyText(tax.amountMinor, tax.currency, locale), day: formatDate(tax.entryDate), account: tax.vatAccountCode,
            })}
            confirm={t('erp.bills.moveTax.confirm')}
            act={act}
            disabled={!cost}
            onConfirm={() => void submit()}
            onClose={onClose}
        >
            <SelectField
                id="erp-bill-move-tax-account"
                label={t('erp.bills.moveTax.account')}
                hint={t('erp.bills.moveTax.accountHint')}
                options={[...accounts]}
                value={cost}
                onChange={setCost}
                required
            />
        </ActModal>
    );
}
