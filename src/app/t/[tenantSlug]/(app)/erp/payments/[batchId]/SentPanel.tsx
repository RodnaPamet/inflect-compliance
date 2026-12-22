'use client';

/** How a released batch left (Inflect Business P21.4): as a file or to the sandbox. It never says anybody was paid. */
import { useTranslations } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import type { PaymentBatchWire } from '@/lib/erp/payment-ui';
import { useBankMemberName } from '../../bank/use-bank-work';
import { Facts } from './Facts';

export function SentPanel({ dispatch, canExport, closed }: { dispatch: NonNullable<PaymentBatchWire['dispatch']>; canExport: boolean; closed: boolean }) {
    const t = useTranslations('modules');
    const nameOf = useBankMemberName(t('erp.payments.aMember'));
    const byFile = dispatch.channel === 'BANK_FILE';
    return (
        <div className="space-y-default" id="erp-payment-sent">
            <InlineNotice variant={closed || dispatch.state === 'UNKNOWN' ? 'warning' : dispatch.state === 'REFUSED' ? 'error' : 'info'} id="erp-payment-sent-note">
                {dispatch.state === 'UNKNOWN'
                    ? t('erp.payments.sent.unknown')
                    : dispatch.state === 'REFUSED'
                      ? t('erp.payments.sent.refused')
                      : byFile
                        ? t(closed ? 'erp.payments.sent.fileClosed' : canExport ? 'erp.payments.sent.uploadByHand' : 'erp.payments.sent.uploadByOther')
                        : t('erp.payments.sent.sandbox')}
            </InlineNotice>
            <Facts
                items={[
                    { label: t('erp.payments.sent.channel'), value: t(`erp.payments.channel.${dispatch.channel}`) },
                    byFile ? null : { label: t('erp.payments.sent.state'), value: t(`erp.payments.sent.stateOf.${dispatch.state}`) },
                    dispatch.fileFormat ? { label: t('erp.payments.sent.format'), value: dispatch.fileFormat } : null,
                    { label: t('erp.payments.sent.messageRef'), value: dispatch.messageRef },
                    { label: t('erp.payments.sent.sentBy'), value: `${nameOf(dispatch.sentByUserId)} · ${formatDateTime(dispatch.sentAt)}` },
                    dispatch.answeredAt && !byFile ? { label: t('erp.payments.sent.answeredAt'), value: formatDateTime(dispatch.answeredAt) } : null,
                    dispatch.refusalCode ? { label: t('erp.payments.sent.refusal'), value: dispatch.refusalCode } : null,
                ]}
            />
        </div>
    );
}
