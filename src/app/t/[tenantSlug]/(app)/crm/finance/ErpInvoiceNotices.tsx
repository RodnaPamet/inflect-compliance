'use client';

/**
 * The invoices ERP issued for this entry while it could not take them. One that
 * nobody settled is a warning that says nothing else can be issued; a settled one
 * is a line of history. Amounts are finance's alone: the server sends none to
 * anybody else.
 */
import { useLocale } from 'next-intl';
import { Gavel } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { useCrmT } from '../_shared/use-crm-ui';
import { formatQuoteMinor } from '../quotes/quote-ui';
import type { ErpInvoiceWire } from './finance-ui';

export function ErpInvoiceNotices({
    invoices,
    canSettle,
    memberName,
    onSettle,
}: {
    invoices: readonly ErpInvoiceWire[];
    canSettle: boolean;
    memberName: (userId: string | null) => string | null;
    onSettle: (invoice: ErpInvoiceWire) => void;
}) {
    const t = useCrmT();
    const locale = useLocale();
    const named = (i: ErpInvoiceWire) => t('crm.finance.erpInvoice.named', { number: i.documentNumber, day: i.issueDay });
    const amount = (i: ErpInvoiceWire) => (i.grossMinor !== null && i.currency !== null ? formatQuoteMinor(i.grossMinor, i.currency, locale) : null);
    const settled = invoices.filter((i) => i.settledAt !== null);
    return (
        <>
            {invoices.filter((i) => i.settledAt === null).map((i) => (
                <InlineNotice key={i.id} variant="warning" title={t('crm.finance.evidenceChain.code.ERP_ALSO_ISSUED.title')} id={`crm-finance-erp-invoice-${i.id}`}>
                    <div className="space-y-compact">
                        <p className="break-words font-medium">
                            {named(i)}
                            {amount(i) !== null && <span className="tabular-nums"> · {amount(i)}</span>}
                        </p>
                        {i.sameFigures === false && <p>{t('crm.finance.erpInvoice.differs')}</p>}
                        <p>{t('crm.finance.erpInvoice.blocked')}</p>
                        {canSettle && (
                            <Button variant="secondary" size="sm" icon={<Gavel />} onClick={() => onSettle(i)} id={`crm-finance-erp-settle-${i.id}`}>
                                {t('crm.finance.erpInvoice.action')}
                            </Button>
                        )}
                    </div>
                </InlineNotice>
            ))}
            {settled.length > 0 && (
                <ol className="space-y-compact" id="crm-finance-erp-settled">
                    {settled.map((i) => (
                        <ShadedRow as="li" key={i.id} className="space-y-tight text-sm">
                            <p className="break-words font-medium text-content-default">
                                {named(i)}
                                {amount(i) !== null && <span className="tabular-nums"> · {amount(i)}</span>}
                            </p>
                            <p className="text-xs text-content-muted">
                                {t(`crm.finance.erpInvoice.settled.${i.settleCode}`)} · {formatDateTime(i.settledAt!)}
                                {i.settledByUserId && <> · {memberName(i.settledByUserId) ?? t('crm.common.unknownMember')}</>}
                            </p>
                            {i.note && <p className="whitespace-pre-wrap break-words text-content-default">{i.note}</p>}
                        </ShadedRow>
                    ))}
                </ol>
            )}
        </>
    );
}
