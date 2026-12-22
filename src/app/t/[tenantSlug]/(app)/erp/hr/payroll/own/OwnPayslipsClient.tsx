'use client';

/**
 * A person's own payslips (Inflect Business P23.3): the approved ones, newest
 * first, each opening with every step in a sentence. A run nobody approved yet
 * is not listed, and somebody whose account is not linked to an employment is
 * told what to ask for.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { cardVariants } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { PageHeader } from '@/components/layout/PageHeader';
import { Sheet } from '@/components/ui/sheet';
import type { MyPayslipSummary, OwnPayslip } from '@/app-layer/usecases/erp/hr/payroll/payslips';
import { ApiClientError } from '@/lib/api-client';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { cn } from '@inflect/ui/lib/cn';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useHrT } from '../../use-hr-ui';
import { monthInText, PAYROLL_PATH } from '../payroll-ui';
import { MonthChanges, PayslipBody } from '../PayslipBody';

export function OwnPayslipsClient() {
    const t = useHrT();
    const { data, error, mutate } = useTenantSWR<MyPayslipSummary[]>(`${PAYROLL_PATH}/own-payslips`);
    const [open, setOpen] = useState<MyPayslipSummary | null>(null);
    const notLinked = error instanceof ApiClientError && error.status === 404;
    return (
        <div className="space-y-section">
            <PageHeader title={t('erp.payroll.own.title')} description={t('erp.payroll.own.description')} />
            {!data && !error && (
                <p className="text-sm text-content-muted" role="status">
                    {t('erp.hr.common.loading')}
                </p>
            )}
            {!data && notLinked && (
                <InlineNotice variant="info" id="erp-own-payslips-not-linked" title={t('erp.payroll.own.notLinkedTitle')}>
                    {t('erp.payroll.own.notLinked')}
                </InlineNotice>
            )}
            {!data && error && !notLinked && (
                <InlineNotice variant="error">
                    <span className="flex flex-wrap items-center gap-tight">
                        {t('erp.hr.common.loadFailed')}
                        <Button variant="secondary" size="sm" onClick={() => void mutate()}>
                            {t('erp.payroll.own.retry')}
                        </Button>
                    </span>
                </InlineNotice>
            )}
            {data?.length === 0 && <EmptyState variant="no-records" title={t('erp.payroll.own.emptyTitle')} description={t('erp.payroll.own.emptyDesc')} />}
            {data && data.length > 0 && (
                <ul className={cn(cardVariants(), 'divide-y divide-border-subtle')} id="erp-own-payslips">
                    {data.map((slip) => (
                        <li key={slip.id} className="flex flex-wrap items-center justify-between gap-compact py-3 text-sm">
                            <span className="min-w-0">
                                <span className="font-medium text-content-default">{titleOf(slip, t)}</span>
                                <span className="block text-xs text-content-muted">{t('erp.payroll.own.paymentOn', { day: formatDate(slip.paymentOn) })}</span>
                            </span>
                            <Button variant="secondary" size="sm" onClick={() => setOpen(slip)} aria-label={t('erp.payroll.own.openAria', { title: titleOf(slip, t) })}>
                                {t('erp.payroll.own.open')}
                            </Button>
                        </li>
                    ))}
                </ul>
            )}
            {open && <OwnPayslipSheet slip={open} onClose={() => setOpen(null)} />}
        </div>
    );
}

function titleOf(slip: Pick<MyPayslipSummary, 'periodCode' | 'runKind'>, t: ReturnType<typeof useHrT>): string {
    return t(slip.runKind === 'DELTA' ? 'erp.payroll.own.correctionOf' : 'erp.payroll.own.payslipOf', { month: monthInText(slip.periodCode) });
}

function OwnPayslipSheet({ slip, onClose }: { slip: MyPayslipSummary; onClose: () => void }) {
    const t = useHrT();
    const { data, error } = useTenantSWR<OwnPayslip>(`${PAYROLL_PATH}/own-payslips/${slip.id}`);
    const title = titleOf(slip, t);
    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={t('erp.payroll.own.paymentOn', { day: formatDate(slip.paymentOn) })} />
            <Sheet.Body>
                {data ? (
                    <div className="space-y-section" id="erp-own-payslip">
                        <PayslipBody slip={data} mine />
                        <MonthChanges month={data.previousMonth?.periodCode ?? null} lines={data.previousMonth?.lines ?? null} none={t('erp.payroll.own.firstPayslip')} />
                    </div>
                ) : (
                    <p className="text-sm text-content-muted" role="status">
                        {t(error ? 'erp.hr.common.loadFailed' : 'erp.hr.common.loading')}
                    </p>
                )}
            </Sheet.Body>
        </Sheet>
    );
}
