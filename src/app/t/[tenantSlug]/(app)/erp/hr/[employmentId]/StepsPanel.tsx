'use client';

/**
 * What somebody still has to do about this employment (Inflect Business
 * P22.2), kept as tasks on the shared engine. The register steps complete
 * with the record; the others a person marks done.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { cardVariants } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import type { HrStepView } from '@/lib/erp/hr/wire';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { cn } from '@inflect/ui/lib/cn';
import { formatDate } from '@inflect/ui/lib/format-date';
import { employmentPath } from '../hr-ui';
import { useHrSend, useHrT } from '../use-hr-ui';

export function StepsPanel({ employmentId }: { employmentId: string }) {
    const t = useHrT();
    const send = useHrSend();
    const steps = useTenantSWR<{ items: HrStepView[] }>(`${employmentPath(employmentId)}/steps`);
    const [busy, setBusy] = useState<string | null>(null);
    const [refusal, setRefusal] = useState<string | null>(null);

    async function complete(step: HrStepView) {
        setBusy(step.taskId);
        setRefusal(null);
        const result = await send(`${employmentPath(employmentId)}/steps/${step.taskId}/complete`, {});
        setBusy(null);
        if (!result.ok) setRefusal(result.status === 0 ? t('erp.hr.common.answerMissingReread') : result.message);
        void steps.mutate();
    }

    if (steps.error && !steps.data) return <InlineNotice variant="error">{t('erp.hr.common.loadFailed')}</InlineNotice>;
    if (!steps.data) return <p className="text-sm text-content-muted">{t('erp.hr.common.loading')}</p>;
    if (steps.data.items.length === 0) return <EmptyState title={t('erp.hr.steps.none')} description={t('erp.hr.steps.noneHint')} />;
    return (
        <div className="space-y-default">
            {refusal && (
                <InlineNotice variant="error" id="erp-hr-steps-error">
                    {refusal}
                </InlineNotice>
            )}
            <ul className={cn(cardVariants({ density: 'none' }), 'divide-y divide-border-subtle')} id="erp-hr-steps">
                {steps.data.items.map((s) => (
                    <li key={s.taskId} className="flex flex-wrap items-center justify-between gap-tight p-4">
                        <span className="min-w-0 space-y-1">
                            <span className="block text-sm text-content-default">{t(`erp.hr.step.${s.step}`)}</span>
                            <span className="block text-xs text-content-muted">
                                {[s.dueOn && t('erp.hr.steps.due', { day: formatDate(s.dueOn) }), s.assigneeName].filter(Boolean).join(' · ')}
                            </span>
                        </span>
                        {s.done ? (
                            <StatusBadge variant="success" size="sm">
                                {t('erp.hr.steps.done')}
                            </StatusBadge>
                        ) : s.canComplete ? (
                            <Button
                                variant="secondary"
                                size="sm"
                                onClick={() => void complete(s)}
                                disabled={busy !== null}
                                loading={busy === s.taskId}
                                id={`erp-hr-step-done-${s.taskId}`}
                            >
                                {t('erp.hr.steps.markDone')}
                            </Button>
                        ) : (
                            <StatusBadge variant="neutral" size="sm">
                                {t('erp.hr.steps.withRecord')}
                            </StatusBadge>
                        )}
                    </li>
                ))}
            </ul>
        </div>
    );
}
