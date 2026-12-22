'use client';

/**
 * The bills that cannot be posted because their supplier has an open order
 * (Inflect Business P25.3f): each with those orders and what this reader may
 * do about it. A bill is compared with an order, or somebody says that it is
 * not for one, which for unordered goods a second person confirms. Nothing is
 * shown while no bill waits.
 */
import { useState } from 'react';
import { useLocale } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Heading } from '@/components/ui/typography';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { formatDate } from '@inflect/ui/lib/format-date';
import type { ErpBillsWaiting, ErpBillWaiting } from '@/app-layer/usecases/erp/purchasing-screens';
import type { Wire } from '@/lib/erp/ledger-ui';
import { purchaseMoneyText } from '@/lib/erp/purchasing-ui';
import { useMemberName, usePurchasingT } from '../_shared/use-purchasing-ui';
import { ConfirmStatementModal } from './ConfirmStatementModal';
import { NotForOrderModal } from './NotForOrderModal';

export type BillWaitingWire = Wire<ErpBillWaiting>;

export function BillsWaiting({
    waiting,
    failed,
    onCompare,
    onDone,
    onStale,
}: {
    waiting: Wire<ErpBillsWaiting>;
    failed: boolean;
    onCompare: (bill: BillWaitingWire) => void;
    /** Something was said or confirmed; the message to show. */
    onDone: (message: string) => void;
    onStale: () => void;
}) {
    const t = usePurchasingT();
    const locale = useLocale();
    const memberName = useMemberName(t('common.unknownMember'));
    const [stating, setStating] = useState<BillWaitingWire | null>(null);
    const [confirming, setConfirming] = useState<BillWaitingWire | null>(null);

    if (failed) {
        return (
            <InlineNotice variant="error" id="erp-bills-waiting-error">
                {t('waiting.loadFailed')}
            </InlineNotice>
        );
    }
    if (waiting.items.length === 0 && !waiting.more) return null;
    if (waiting.items.length === 0) {
        return (
            <p className="text-sm text-content-muted" id="erp-bills-waiting-more">
                {t('waiting.more')}
            </p>
        );
    }
    return (
        <section className="space-y-compact" aria-labelledby="erp-bills-waiting-title" id="erp-bills-waiting">
            <div className="space-y-tight">
                <Heading level={2} id="erp-bills-waiting-title">
                    {t('waiting.title', { count: waiting.items.length })}
                </Heading>
                <p className="text-sm text-content-muted">{t('waiting.description')}</p>
            </div>
            <ul className="max-h-80 space-y-tight overflow-y-auto">
                {waiting.items.map((bill) => {
                    const name = bill.billNumber ?? t('matches.unnamedBill');
                    return (
                        <ShadedRow as="li" key={bill.id} className="flex flex-wrap items-center justify-between gap-compact" data-testid={`erp-bill-waiting-${bill.id}`}>
                            <div className="min-w-0 space-y-tight text-sm">
                                <p className="break-words font-medium text-content-emphasis">
                                    {name} · {bill.supplier?.legalName ?? t('common.unknownSupplier')}
                                </p>
                                <p className="text-content-muted">
                                    {bill.netMinor !== null && bill.currency
                                        ? t('waiting.figures', { net: purchaseMoneyText(bill.netMinor, bill.currency, locale), day: bill.dueDay ? formatDate(bill.dueDay) : '—' })
                                        : !bill.pricesShown && t('waiting.figuresNoPrice', { day: bill.dueDay ? formatDate(bill.dueDay) : '—' })}
                                </p>
                                <p className="break-words text-content-muted">
                                    {t('waiting.orders', { orders: bill.orders.map((o) => o.label).join(', ') })}
                                    {bill.orderCount > bill.orders.length && ` ${t('waiting.moreOrders', { count: bill.orderCount - bill.orders.length })}`}
                                </p>
                                {bill.statement && (
                                    <p className="break-words text-content-default">
                                        {t('waiting.stated', { name: memberName(bill.statement.statedByUserId), reason: t(`statementCode.${bill.statement.reasonCode}`) })}
                                    </p>
                                )}
                            </div>
                            <div className="flex flex-wrap gap-tight">
                                {bill.can.confirm && (
                                    <Button variant="secondary" size="sm" onClick={() => setConfirming(bill)} data-testid={`erp-bill-waiting-confirm-${bill.id}`}>
                                        {t('waiting.confirm')}
                                    </Button>
                                )}
                                {bill.can.compare && (
                                    <Button variant="secondary" size="sm" onClick={() => onCompare(bill)} data-testid={`erp-bill-waiting-compare-${bill.id}`}>
                                        {t('waiting.compare')}
                                    </Button>
                                )}
                                {bill.can.state && (
                                    <Button variant="secondary" size="sm" onClick={() => setStating(bill)} data-testid={`erp-bill-waiting-state-${bill.id}`}>
                                        {t('waiting.notForOrder')}
                                    </Button>
                                )}
                            </div>
                        </ShadedRow>
                    );
                })}
            </ul>
            {waiting.more && (
                <p className="text-sm text-content-muted" id="erp-bills-waiting-more">
                    {t('waiting.more')}
                </p>
            )}
            {stating && (
                <NotForOrderModal
                    bill={stating}
                    onClose={() => setStating(null)}
                    onDone={(waits) => {
                        setStating(null);
                        onDone(waits ? t('statement.savedWaits') : t('statement.saved'));
                    }}
                    onStale={onStale}
                />
            )}
            {confirming && (
                <ConfirmStatementModal
                    bill={confirming}
                    onClose={() => setConfirming(null)}
                    onDone={() => {
                        setConfirming(null);
                        onDone(t('statement.confirmed'));
                    }}
                    onStale={onStale}
                />
            )}
        </section>
    );
}
