'use client';

/**
 * Where the payment of each salary of an approved run is (Inflect Business
 * P24.2). Registering asks for an amount to pay: another person approves it
 * and it is paid with a payment batch. It names people and their pay, so it is
 * read only when somebody asks, and each read is recorded.
 */
import { useState } from 'react';
import { useLocale } from 'next-intl';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { cardVariants } from '@/components/ui/card';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import type { SalaryPaymentRow, SalaryPaymentsView, SalaryPaymentView } from '@/app-layer/usecases/erp/hr/payroll/instruction-payments';
import { ApiClientError } from '@/lib/api-client';
import { ledgerAmountText } from '@/lib/erp/ledger-ui';
import {
    amountPath, fixPathOf, missingAccess, registrationResult, salaryPaymentsPath, STANDING_VARIANT, standingOf, type SalaryPaymentsViewer,
} from '@/lib/erp/payroll/salary-payments-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { cn } from '@inflect/ui/lib/cn';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useHrT } from '../../use-hr-ui';
import { RegisterPaymentsModal } from './RegisterPaymentsModal';

export function SalaryPaymentsPanel({ runId, viewer }: { runId: string; viewer: SalaryPaymentsViewer }) {
    const t = useHrT();
    const [asked, setAsked] = useState(false);
    const [registering, setRegistering] = useState(false);
    const [result, setResult] = useState<readonly SalaryPaymentRow[] | null>(null);
    const { data, error, mutate } = useTenantSWR<SalaryPaymentsView>(asked && viewer.treasury ? salaryPaymentsPath(runId) : null, { revalidateOnFocus: false, revalidateOnReconnect: false });
    const missing = missingAccess(viewer);
    return (
        <section className={cn(cardVariants(), 'space-y-default')} aria-labelledby="erp-salary-payments-heading">
            <div className="flex flex-wrap items-start justify-between gap-default">
                <div className="min-w-0 space-y-tight">
                    <Heading level={2} id="erp-salary-payments-heading">
                        {t('erp.salaryPayments.title')}
                    </Heading>
                    <p className="text-sm text-content-muted">{t('erp.salaryPayments.hint')}</p>
                </div>
                {data?.can.register && (
                    <Button variant="secondary" size="sm" onClick={() => setRegistering(true)} id="erp-salary-payments-register">
                        {t('erp.salaryPayments.register.open')}
                    </Button>
                )}
            </div>
            {missing && (
                <InlineNotice variant="info" id={`erp-salary-payments-missing-${missing}`}>
                    {t(`erp.salaryPayments.missing.${missing}`)}
                </InlineNotice>
            )}
            {viewer.treasury && !asked && (
                <Button variant="secondary" size="sm" onClick={() => setAsked(true)} id="erp-salary-payments-show">
                    {t('erp.salaryPayments.show')}
                </Button>
            )}
            {asked && !data && !error && (
                <p className="text-sm text-content-muted" role="status">
                    {t('erp.hr.common.loading')}
                </p>
            )}
            {error && !data && (
                <InlineNotice variant="error" id="erp-salary-payments-failed">
                    {(error instanceof ApiClientError && error.reason) || t('erp.hr.common.loadFailed')}
                </InlineNotice>
            )}
            {result && <ResultNotice rows={result} />}
            {data &&
                (data.items.length === 0 ? (
                    <p className="text-sm text-content-muted">{t('erp.salaryPayments.empty')}</p>
                ) : (
                    <ul className="divide-y divide-border-subtle" id="erp-salary-payments-list">
                        {data.items.map((item) => (
                            <PaymentItem key={item.instructionKey} item={item} bookId={data.bookId} currency={data.currency} />
                        ))}
                    </ul>
                ))}
            {registering && data && (
                <RegisterPaymentsModal
                    runId={runId}
                    items={data.items}
                    currency={data.currency}
                    onClose={() => setRegistering(false)}
                    onReread={() => void mutate()}
                    onDone={(rows) => {
                        setRegistering(false);
                        setResult(rows);
                        void mutate();
                    }}
                />
            )}
        </section>
    );
}

function ResultNotice({ rows }: { rows: readonly SalaryPaymentRow[] }) {
    const t = useHrT();
    const counts = registrationResult(rows);
    return (
        <InlineNotice variant={counts.excluded > 0 ? 'warning' : 'success'} id="erp-salary-payments-result" title={counts.created > 0 ? t('erp.salaryPayments.result.title', { count: counts.created }) : t('erp.salaryPayments.result.nothing')}>
            {counts.created > 0 && <p>{t('erp.salaryPayments.result.next')}</p>}
            {counts.existing > 0 && <p>{t('erp.salaryPayments.result.existing', { count: counts.existing })}</p>}
            {counts.excluded > 0 && <p>{t('erp.salaryPayments.result.excluded', { count: counts.excluded })}</p>}
        </InlineNotice>
    );
}

function PaymentItem({ item, bookId, currency }: { item: SalaryPaymentView; bookId: string; currency: string }) {
    const t = useHrT();
    const locale = useLocale();
    const tenantHref = useTenantHref();
    const standing = standingOf(item);
    const fix = fixPathOf(item, bookId);
    const link = 'text-content-link hover:underline';
    return (
        <li className="space-y-tight py-3 text-sm" data-salary-payment={item.employmentId}>
            <div className="flex flex-wrap items-start justify-between gap-tight">
                <span className="min-w-0">
                    <span className="break-words font-medium text-content-default">{item.payee}</span>
                    <span className="block text-xs text-content-muted">{t('erp.salaryPayments.payOn', { day: formatDate(item.payOn) })}</span>
                </span>
                <span className="flex shrink-0 items-center gap-compact">
                    <StatusBadge variant={STANDING_VARIANT[standing]} size="sm">
                        {t(`erp.salaryPayments.standing.${standing}`)}
                    </StatusBadge>
                    <span className="tabular-nums">{ledgerAmountText(item.amount, currency, locale)}</span>
                </span>
            </div>
            {item.code && (
                <p className="text-content-muted">
                    {t(`erp.salaryPayments.exclusion.${item.code}`)}
                    {fix && (
                        <>
                            {' '}
                            <Link href={tenantHref(fix)} className={link}>
                                {t(item.code === 'POSSIBLE_DUPLICATE' ? 'erp.salaryPayments.openAmounts' : 'erp.salaryPayments.openPayees')}
                            </Link>
                        </>
                    )}
                </p>
            )}
            {item.accountChangedSinceApproval && item.state === 'READY' && <p className="text-content-muted">{t('erp.salaryPayments.accountChanged')}</p>}
            {item.obligation && (
                <p>
                    <Link href={tenantHref(amountPath(bookId, item.obligation.id))} className={link}>
                        {t('erp.salaryPayments.openAmount')}
                    </Link>
                </p>
            )}
        </li>
    );
}
