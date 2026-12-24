'use client';

/**
 * What payroll needs to know about one person beside the contract (Inflect
 * Business P23): how they are insured from which month, and what is added to
 * or taken from their pay. Both are written once: a change is a new record
 * with its reference, and an addition is ended, never edited.
 */
import { useState } from 'react';
import { Plus } from 'lucide-react';
import { useLocale } from 'next-intl';
import { Button } from '@/components/ui/button';
import { cardVariants } from '@/components/ui/card';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import type { PayComponentsView } from '@/app-layer/usecases/erp/hr/payroll/components';
import type { PayTermsView } from '@/app-layer/usecases/erp/hr/payroll/pay-terms';
import { ledgerAmountText } from '@/lib/erp/ledger-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { cn } from '@inflect/ui/lib/cn';
import { formatDate, formatMonthYear } from '@inflect/ui/lib/format-date';
import { monthInText, PAYROLL_CURRENCY, PAYROLL_PATH } from '../payroll/payroll-ui';
import { useHrT } from '../use-hr-ui';
import { AddComponentModal, EndComponentModal, RecordTermsModal } from './PayrollDetailsModals';

export type PayComponentRow = PayComponentsView['components'][number];


export function PayrollDetailsSection({ employmentId }: { employmentId: string }) {
    return (
        <>
            <TermsSection employmentId={employmentId} />
            <ComponentsSection employmentId={employmentId} />
        </>
    );
}

function TermsSection({ employmentId }: { employmentId: string }) {
    const t = useHrT();
    const { data, error, mutate } = useTenantSWR<PayTermsView>(`${PAYROLL_PATH}/employments/${employmentId}/terms`);
    const [recording, setRecording] = useState(false);
    const reread = () => void mutate();
    return (
        <section className={cn(cardVariants(), 'space-y-default')} aria-labelledby="erp-hr-pay-terms-heading" id="erp-hr-pay-terms">
            <div className="flex flex-wrap items-center justify-between gap-tight">
                <Heading level={2} id="erp-hr-pay-terms-heading">
                    {t('erp.payroll.terms.title')}
                </Heading>
                {data?.can.record && (
                    <Button variant="secondary" size="sm" onClick={() => setRecording(true)} id="erp-hr-pay-terms-record">
                        {t(data.terms.length > 0 ? 'erp.payroll.terms.change' : 'erp.payroll.terms.set')}
                    </Button>
                )}
            </div>
            <ReadState data={data} error={error} />
            {data?.terms.length === 0 && <p className="text-sm text-content-muted">{t('erp.payroll.terms.missing')}</p>}
            {data && data.terms.length > 0 && (
                <ul className="divide-y divide-border-subtle">
                    {data.terms.map((terms) => (
                        <li key={terms.id} className="space-y-tight py-3 text-sm">
                            <span className="flex flex-wrap items-center gap-tight font-medium text-content-default">
                                {t('erp.payroll.common.fromMonth', { month: monthInText(terms.effectiveFrom) })}
                                {terms.replaced && (
                                    <StatusBadge variant="neutral" size="sm">
                                        {t('erp.payroll.terms.replaced')}
                                    </StatusBadge>
                                )}
                            </span>
                            <span className="block text-content-muted">
                                {[t(`erp.payroll.workerKind.${terms.workerKind}`), t(`erp.payroll.category.${terms.labourCategory}`), t(`erp.payroll.cohortBorn.${terms.pensionCohort}`)].join('. ')}
                            </span>
                            <Recorded name={terms.recordedByName} at={terms.recordedAt} reference={terms.sourceReference} />
                        </li>
                    ))}
                </ul>
            )}
            {data && recording && (
                <RecordTermsModal
                    view={data}
                    onDone={() => {
                        setRecording(false);
                        reread();
                    }}
                    onReread={reread}
                    onClose={() => setRecording(false)}
                />
            )}
        </section>
    );
}

function ComponentsSection({ employmentId }: { employmentId: string }) {
    const t = useHrT();
    const locale = useLocale();
    const { data, error, mutate } = useTenantSWR<PayComponentsView>(`${PAYROLL_PATH}/employments/${employmentId}/components`);
    const [adding, setAdding] = useState(false);
    const [endingId, setEndingId] = useState<string | null>(null);
    const ending = data?.components.find((c) => c.id === endingId) ?? null;
    const reread = () => void mutate();
    const done = () => {
        setAdding(false);
        setEndingId(null);
        reread();
    };
    const monthsOf = (c: PayComponentRow) => {
        if (c.withdrawn) return t('erp.payroll.component.withdrawn');
        if (!c.toPeriod) return t('erp.payroll.common.fromMonth', { month: monthInText(c.fromPeriod) });
        return c.toPeriod === c.fromPeriod ? formatMonthYear(`${c.fromPeriod}-01`) : t('erp.payroll.component.months', { from: formatMonthYear(`${c.fromPeriod}-01`), to: monthInText(c.toPeriod) });
    };
    return (
        <section className={cn(cardVariants(), 'space-y-default')} aria-labelledby="erp-hr-pay-components-heading" id="erp-hr-pay-components">
            <div className="flex flex-wrap items-center justify-between gap-tight">
                <Heading level={2} id="erp-hr-pay-components-heading">
                    {t('erp.payroll.component.title')}
                </Heading>
                {data?.can.add && (
                    <Button variant="secondary" size="sm" icon={<Plus />} onClick={() => setAdding(true)} id="erp-hr-pay-component-add">
                        {t('erp.payroll.component.add')}
                    </Button>
                )}
            </div>
            <ReadState data={data} error={error} />
            {data?.components.length === 0 && <p className="text-sm text-content-muted">{t('erp.payroll.component.empty')}</p>}
            {data?.truncated && <InlineNotice variant="warning">{t('erp.payroll.component.truncated')}</InlineNotice>}
            {data && data.components.length > 0 && (
                <ul className="divide-y divide-border-subtle">
                    {data.components.map((c) => (
                        <li key={c.id} className="flex flex-wrap items-start justify-between gap-compact py-3 text-sm">
                            <span className="min-w-0 space-y-tight">
                                <span className="block break-words font-medium text-content-default">{c.label}</span>
                                <span className="block text-content-muted">
                                    {t(`erp.payroll.componentKind.${c.componentKind}`)}. {monthsOf(c)}
                                </span>
                                <Recorded name={c.recordedByName} at={c.recordedAt} reference={c.sourceReference} />
                            </span>
                            <span className="flex flex-wrap items-center gap-tight">
                                <span className="tabular-nums text-content-emphasis">{ledgerAmountText(c.amount, PAYROLL_CURRENCY, locale)}</span>
                                {c.can.end && (
                                    <Button variant="secondary" size="sm" onClick={() => setEndingId(c.id)} aria-label={t('erp.payroll.component.endAria', { label: c.label })}>
                                        {t('erp.payroll.component.end')}
                                    </Button>
                                )}
                            </span>
                        </li>
                    ))}
                </ul>
            )}
            {adding && <AddComponentModal employmentId={employmentId} onDone={done} onReread={reread} onClose={() => setAdding(false)} />}
            {ending && <EndComponentModal employmentId={employmentId} component={ending} onDone={done} onReread={reread} onClose={() => setEndingId(null)} />}
        </section>
    );
}

function ReadState({ data, error }: { data: unknown; error: unknown }) {
    const t = useHrT();
    if (data) return null;
    return error ? <InlineNotice variant="error">{t('erp.hr.common.loadFailed')}</InlineNotice> : <p className="text-sm text-content-muted">{t('erp.hr.common.loading')}</p>;
}

function Recorded({ name, at, reference }: { name: string | null; at: string; reference: string }) {
    const t = useHrT();
    return (
        <span className="block break-words text-xs text-content-muted">
            {t('erp.payroll.common.recorded', { name: name ?? t('erp.payroll.common.unknownPerson'), day: formatDate(at), reference })}
        </span>
    );
}
