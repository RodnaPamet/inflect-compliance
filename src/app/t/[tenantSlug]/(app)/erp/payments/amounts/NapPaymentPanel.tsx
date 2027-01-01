'use client';

/**
 * What a person types to pay a tax to НАП (Inflect Business P31): each value
 * with a button that copies it. Inflect keeps and prints no account of НАП, so
 * the panel says where to copy it from. Paying is done elsewhere and recorded
 * by the bank statement; nothing here marks anything paid or filed.
 */
import type { ReactNode } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { CopyButton } from '@/components/ui/copy-button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Heading } from '@/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';
import { bankAmountText } from '@/lib/erp/bank-match-ui';
import { NAP_PORTAL_URL, NAP_SITE_URL } from '@/lib/erp/nap-links-ui';
import { NAP_PAYMENT_CODE_NAMES } from '@/lib/erp/nap-payments';
import { napPaymentToMake, periodWords, type ObligationWire } from '@/lib/erp/payment-master-ui';

export function NapPaymentPanel({ amount }: { amount: ObligationWire }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const pay = napPaymentToMake(amount);
    if (!pay) return null;
    const { code, taxpayerId, document } = pay.facts;
    const words = document ? periodWords(document.periodLabel) : null;
    const period = words ? t(`erp.paymentMaster.amounts.period.${words.key}`, words.values) : (document?.periodLabel ?? '');
    const what = document ? `${t(`erp.paymentMaster.amounts.service.${document.service}`)}, ${period}` : amount.label;
    const codeName = code ? NAP_PAYMENT_CODE_NAMES[code][locale === 'bg' ? 'bg' : 'en'] : null;

    /** One value and the button that copies it. */
    const line = (id: string, value: string, shown: ReactNode = value) => (
        <div className="flex items-start justify-between gap-compact py-compact" id={`erp-nap-pay-${id}`}>
            <div className="min-w-0">
                <dt className="text-content-muted">{t(`erp.paymentMaster.amounts.nap.${id}`)}</dt>
                <dd className="break-words tabular-nums text-content-emphasis">{shown}</dd>
            </div>
            <CopyButton value={value} label={t(`erp.paymentMaster.amounts.nap.copy.${id}`)} successMessage={t('erp.paymentMaster.amounts.nap.copied')} errorMessage={t('erp.paymentMaster.amounts.nap.copyFailed')} className="shrink-0" />
        </div>
    );
    const away = (href: string, id: string, text: string) => (
        <a href={href} target="_blank" rel="noopener noreferrer" className="text-content-link hover:underline" id={id}>
            {text}
        </a>
    );

    return (
        <section className="space-y-default" id="erp-nap-pay">
            <Heading level={2}>{t('erp.paymentMaster.amounts.nap.title')}</Heading>
            {amount.status === 'PROPOSED' && (
                <InlineNotice variant="warning" id="erp-nap-pay-waiting">
                    {t('erp.paymentMaster.amounts.nap.waiting')}
                </InlineNotice>
            )}
            <dl className="divide-y divide-border-subtle text-sm">
                {code ? (
                    line('code', code, <>{code} <span className="text-content-default">{codeName}</span></>)
                ) : (
                    <div className="py-compact" id="erp-nap-pay-code">
                        <dt className="text-content-muted">{t('erp.paymentMaster.amounts.nap.code')}</dt>
                        <dd className="text-content-default">{t('erp.paymentMaster.amounts.nap.codeMissing')}</dd>
                    </div>
                )}
                {line('taxpayer', taxpayerId)}
                {what && line('document', what)}
                {line('amount', pay.amount, bankAmountText(pay.amount, amount.currency, locale))}
                {line('due', formatDate(pay.dueDay))}
            </dl>
            <ul className="list-disc space-y-tight pl-default text-sm text-content-default" id="erp-nap-pay-how">
                <li>
                    {t('erp.paymentMaster.amounts.nap.account')} {away(NAP_SITE_URL, 'erp-nap-pay-site', t('erp.paymentMaster.amounts.nap.openSite'))}
                </li>
                <li>
                    {t('erp.paymentMaster.amounts.nap.card')} {away(NAP_PORTAL_URL, 'erp-nap-pay-portal', t('erp.paymentMaster.amounts.nap.openPortal'))}
                </li>
                <li>{t('erp.paymentMaster.amounts.nap.notFiled')}</li>
            </ul>
        </section>
    );
}
