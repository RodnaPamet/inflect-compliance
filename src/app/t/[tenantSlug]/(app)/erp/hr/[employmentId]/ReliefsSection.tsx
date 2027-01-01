'use client';

/**
 * What a person stated to the employer so that tax reliefs lower their monthly
 * tax (P29): children, and a reduced working capacity of their own. Each
 * statement says everything from its month on.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { cardVariants } from '@/components/ui/card';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import type { ReliefStatementItem, ReliefStatementsView } from '@/app-layer/usecases/erp/hr/payroll/reliefs';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { cn } from '@inflect/ui/lib/cn';
import { formatDate } from '@inflect/ui/lib/format-date';
import { monthInText, PAYROLL_PATH } from '../payroll/payroll-ui';
import { useHrT } from '../use-hr-ui';
import { ReadState, Recorded } from './record-bits';
import { RecordReliefsModal } from './RecordReliefsModal';

export function ReliefsSection({ employmentId }: { employmentId: string }) {
    const t = useHrT();
    const { data, error, mutate } = useTenantSWR<ReliefStatementsView>(`${PAYROLL_PATH}/employments/${employmentId}/reliefs`);
    const [recording, setRecording] = useState(false);
    const reread = () => void mutate();
    return (
        <section className={cn(cardVariants(), 'space-y-default')} aria-labelledby="erp-hr-reliefs-heading" id="erp-hr-reliefs">
            <div className="flex flex-wrap items-center justify-between gap-tight">
                <Heading level={2} id="erp-hr-reliefs-heading">
                    {t('erp.payroll.reliefs.title')}
                </Heading>
                {data?.can.record && (
                    <Button variant="secondary" size="sm" onClick={() => setRecording(true)} id="erp-hr-reliefs-record">
                        {t(data.statements.length > 0 ? 'erp.payroll.reliefs.change' : 'erp.payroll.reliefs.set')}
                    </Button>
                )}
            </div>
            <ReadState data={data} error={error} />
            {data?.statements.length === 0 && <p className="text-sm text-content-muted">{t('erp.payroll.reliefs.empty')}</p>}
            {data && data.statements.length > 0 && (
                <ul className="divide-y divide-border-subtle">
                    {data.statements.map((s) => (
                        <Statement key={s.id} statement={s} />
                    ))}
                </ul>
            )}
            {data && recording && (
                <RecordReliefsModal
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

function Statement({ statement: s }: { statement: ReliefStatementItem }) {
    const t = useHrT();
    const own = s.reducedCapacity;
    return (
        <li className="space-y-tight py-3 text-sm">
            <span className="flex flex-wrap items-center gap-tight font-medium text-content-default">
                {t('erp.payroll.common.fromMonth', { month: monthInText(s.effectiveFrom) })}
                {s.replaced && (
                    <StatusBadge variant="neutral" size="sm">
                        {t('erp.payroll.terms.replaced')}
                    </StatusBadge>
                )}
            </span>
            {s.children.length === 0 && !own && <span className="block text-content-muted">{t('erp.payroll.reliefs.none')}</span>}
            {s.children.map((c, at) => (
                <span key={`${c.bornOn}-${at}`} className="block text-content-muted">
                    {t(c.disabled ? 'erp.payroll.reliefs.childDisabled' : 'erp.payroll.reliefs.child', { day: formatDate(c.bornOn) })}
                </span>
            ))}
            {own && (
                <span className="block text-content-muted">
                    {own.throughPeriod ? t('erp.payroll.reliefs.capacityThrough', { month: monthInText(own.throughPeriod) }) : t('erp.payroll.reliefs.capacity')}
                </span>
            )}
            <Recorded name={s.recordedByName} at={s.recordedAt} reference={s.sourceReference} />
        </li>
    );
}
