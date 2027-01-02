'use client';

/**
 * Prepare an amount to pay from an approved tax return (Inflect Business P31).
 * It lists what the returns leave to pay that no amount carries yet. Choosing
 * one only fills the form in: the person checks it against the return and adds
 * it, and somebody else approves it. Nothing here files or pays anything.
 */
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Modal } from '@/components/ui/modal';
import { formatDate } from '@inflect/ui/lib/format-date';
import { bankAmountText } from '@/lib/erp/bank-match-ui';
import { parseAmountMinor } from '@/lib/erp/ledger';
import { amountFormFrom, payableReturnsPath, periodWords, type AmountForm, type PayableReturnsAnswer, type PayableReturnWire } from '@/lib/erp/payment-master-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';

export function PrepareFromReturnModal({
    bookId,
    open,
    onClose,
    onPick,
    onOpenAmount,
}: {
    bookId: string;
    open: boolean;
    onClose: () => void;
    /** A return was chosen: the form filled in from it. */
    onPick: (form: AmountForm) => void;
    /** Open the amount that stands for a return already. */
    onOpenAmount: (amountId: string) => void;
}) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const read = useTenantSWR<PayableReturnsAnswer>(open ? payableReturnsPath(bookId) : null);
    const items = read.data?.items ?? null;
    const nameOf = (item: PayableReturnWire) => {
        const words = periodWords(item.period);
        return t(`erp.paymentMaster.amounts.prepare.name.${item.kind}`, { period: words ? t(`erp.paymentMaster.amounts.period.${words.key}`, words.values) : item.period });
    };
    const money = (text: string) => bankAmountText(text, 'EUR', locale);

    const title = t('erp.paymentMaster.amounts.prepare.title');
    const description = t('erp.paymentMaster.amounts.prepare.description');
    return (
        <Modal showModal={open} setShowModal={(next) => !next && onClose()} title={title} description={description}>
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="space-y-default" id="erp-amount-prepare">
                    <p className="text-sm text-content-muted">{t('erp.paymentMaster.amounts.prepare.scope')}</p>
                    {read.error && !items && (
                        <InlineNotice variant="error" id="erp-amount-prepare-error">
                            {t('erp.paymentMaster.amounts.prepare.failed')}
                        </InlineNotice>
                    )}
                    {!items && !read.error && <p className="text-sm text-content-muted">{t('erp.paymentMaster.loading')}</p>}
                    {read.data?.truncated && (
                        <InlineNotice variant="warning" id="erp-amount-prepare-truncated">
                            {t('erp.paymentMaster.amounts.prepare.truncated')}
                        </InlineNotice>
                    )}
                    {items?.length === 0 && !read.data?.truncated && (
                        <p className="text-sm text-content-default" id="erp-amount-prepare-none">
                            {t('erp.paymentMaster.amounts.prepare.none')}
                        </p>
                    )}
                    {items && items.length > 0 && (
                        <ul className="divide-y divide-border-subtle" id="erp-amount-prepare-list">
                            {items.map((item) => (
                                <li key={item.sourceKey} className="flex flex-wrap items-start justify-between gap-compact py-default" id={`erp-amount-prepare-${item.sourceKey.replace(':', '-')}`}>
                                    <div className="min-w-0 space-y-tight text-sm">
                                        <p className="break-words text-content-emphasis">{nameOf(item)}</p>
                                        <p className="tabular-nums text-content-default">
                                            {t('erp.paymentMaster.amounts.prepare.left', { amount: money(item.amount), day: formatDate(item.dueDay) })}
                                        </p>
                                        {parseAmountMinor(item.carried) !== null && (
                                            <p className="tabular-nums text-content-muted">
                                                {t('erp.paymentMaster.amounts.prepare.carried', { whole: money(item.whole), carried: money(item.carried) })}
                                            </p>
                                        )}
                                        {item.outcome === 'STANDS_LOWER' && <p className="text-content-warning">{t('erp.paymentMaster.amounts.prepare.standsLower')}</p>}
                                    </div>
                                    {item.outcome === 'TO_PREPARE' ? (
                                        <Button variant="secondary" size="sm" onClick={() => onPick(amountFormFrom(item, nameOf(item)))} id={`erp-amount-prepare-pick-${item.sourceKey.replace(':', '-')}`}>
                                            {t('erp.paymentMaster.amounts.prepare.pick')}
                                        </Button>
                                    ) : (
                                        item.obligationId && (
                                            <Button variant="secondary" size="sm" onClick={() => onOpenAmount(item.obligationId as string)} id={`erp-amount-prepare-open-${item.sourceKey.replace(':', '-')}`}>
                                                {t('erp.paymentMaster.amounts.prepare.openAmount')}
                                            </Button>
                                        )
                                    )}
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose}>
                        {t('erp.paymentMaster.amounts.prepare.close')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
