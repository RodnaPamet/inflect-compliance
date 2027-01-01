'use client';

/**
 * Post an approved bill to the ledger: what is owed to the supplier, and its
 * VAT when the bill carries any. A supplier with open purchase orders is
 * refused until the bill was compared with them, and the way there is shown.
 */
import { useCallback, useState } from 'react';
import Link from 'next/link';
import { useLocale } from 'next-intl';
import { Checkbox } from '@/components/ui/checkbox';
import { billPath, defaultAccount, type BillAccounts, type BillWire } from '@/lib/erp/bills-ui';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { ActModal } from '../../_shared/ActModal';
import { SelectField } from '../../_shared/SelectField';
import { useDocAct, type DocRefusal } from '../../_shared/use-doc-act';
import { useErpT } from '../../_shared/use-erp-ui';
import { salesMoneyText } from '../../sales-orders/sales-orders-ui';
import { fieldOf, POST_REFUSALS } from '../refusals';

export function PostBillModal({ bill, accounts, onClose, onDone, onStale }: {
    bill: BillWire;
    accounts: BillAccounts;
    onClose: () => void;
    onDone: () => void;
    onStale: () => void;
}) {
    const t = useErpT();
    const locale = useLocale();
    const href = useTenantHref();
    const [payable, setPayable] = useState(() => defaultAccount(accounts.payable, '401'));
    const [vat, setVat] = useState(() => defaultAccount(accounts.vat, '4531'));
    const [recovered, setRecovered] = useState(true);
    const [needsMatch, setNeedsMatch] = useState(false);
    const carriesVat = (bill.vatMinor ?? 0) > 0;

    const explain = useCallback(
        (refusal: DocRefusal): string | null => {
            if (refusal.reason === 'ERP_BILL_NEEDS_MATCH') {
                setNeedsMatch(true);
                const orders = (Array.isArray(refusal.details?.orders) ? refusal.details.orders : []) as Array<{ label?: unknown }>;
                const names = orders.map((o) => String(o.label ?? '')).filter(Boolean).join(', ');
                return t(refusal.details?.waitsFor === 'CONFIRM' ? 'erp.bills.post.needsConfirm' : 'erp.bills.post.needsMatch', { orders: names });
            }
            // The other two waits for a purchase order are settled on the same page.
            if (refusal.reason === 'ERP_BILL_MATCH_HOLDS' || refusal.reason === 'ERP_BILL_MATCH_OUTDATED') setNeedsMatch(true);
            if (refusal.reason === 'ERP_POSTING_ACCOUNT_ROLE' || refusal.reason === 'ERP_ACCOUNT_UNKNOWN') {
                return t(fieldOf(refusal) === 'vatAccount' ? 'erp.bills.post.fixVat' : 'erp.bills.post.fixPayable');
            }
            return null;
        },
        [t],
    );
    const act = useDocAct('bill-post', POST_REFUSALS, { onStale, explain });

    const submit = async () => {
        setNeedsMatch(false);
        const body = {
            expectedVersion: bill.version,
            payableAccount: payable,
            ...(carriesVat ? { vatRecoverable: recovered, ...(recovered ? { vatAccount: vat } : {}) } : {}),
        };
        if (await act.send(`${billPath(bill.id)}/post`, body)) onDone();
    };

    return (
        <ActModal
            id="erp-bill-post-form"
            title={t('erp.bills.post.title')}
            description={t('erp.bills.post.description', {
                account: bill.expenseAccountCode ?? '—',
                total: bill.grossMinor !== null && bill.currency ? salesMoneyText(bill.grossMinor, bill.currency, locale) : '—',
            })}
            confirm={t('erp.bills.post.confirm')}
            act={act}
            disabled={!payable || (carriesVat && recovered && !vat)}
            onConfirm={() => void submit()}
            onClose={onClose}
        >
            <SelectField
                id="erp-bill-post-payable"
                label={t('erp.bills.post.payable')}
                hint={accounts.payable.length === 0 ? t('erp.bills.post.withoutPayable') : undefined}
                options={accounts.payable}
                value={payable}
                onChange={setPayable}
                required
            />
            {carriesVat && (
                <>
                    <label className="flex items-start gap-compact text-sm text-content-default">
                        <Checkbox id="erp-bill-post-recovered" checked={recovered} onCheckedChange={(on) => setRecovered(on === true)} />
                        <span>{t('erp.bills.post.recovered')}</span>
                    </label>
                    {recovered && (
                        <SelectField
                            id="erp-bill-post-vat"
                            label={t('erp.bills.post.vatAccount')}
                            hint={accounts.vat.length === 0 ? t('erp.bills.post.withoutVat') : undefined}
                            options={accounts.vat}
                            value={vat}
                            onChange={setVat}
                            required
                        />
                    )}
                </>
            )}
            {needsMatch && (
                <Link href={href('/erp/purchasing/bill-matches')} className="text-sm text-content-emphasis underline" id="erp-bill-post-matches">
                    {t('erp.bills.post.openMatches')}
                </Link>
            )}
        </ActModal>
    );
}
