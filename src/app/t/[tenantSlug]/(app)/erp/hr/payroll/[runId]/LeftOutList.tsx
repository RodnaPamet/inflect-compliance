'use client';

/** The people this run does not calculate, each with the reason in words and what to do about it (Inflect Business P23). */
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import type { PayRunView } from '@/app-layer/usecases/erp/hr/payroll/run-views';
import { useHrT } from '../../use-hr-ui';

export function LeftOutList({ run, onOpen, id = 'erp-payroll-left-out' }: { run: Pick<PayRunView, 'people' | 'status'>; onOpen?: (employmentId: string) => void; id?: string }) {
    const t = useHrT();
    const leftOut = run.people.filter((p) => p.isolation !== null);
    if (leftOut.length === 0) return null;
    return (
        <InlineNotice variant="warning" id={id} title={t('erp.payroll.leftOut.title', { count: leftOut.length })}>
            <p>
                {t('erp.payroll.leftOut.effect')}
                {run.status !== 'DISCARDED' && ` ${t(`erp.payroll.leftOut.next.${run.status}`)}`}
            </p>
            <ul className="mt-2 space-y-tight">
                {leftOut.map((p) => (
                    <li key={p.employmentId} className="text-sm">
                        {onOpen ? (
                            <Button variant="secondary" size="sm" onClick={() => onOpen(p.employmentId)}>
                                {p.name ?? p.employmentNumber}
                            </Button>
                        ) : (
                            <span className="font-medium">{p.name ?? p.employmentNumber}</span>
                        )}
                        <span className="block">{t(`erp.payroll.isolation.${p.isolation}`)}</span>
                    </li>
                ))}
            </ul>
        </InlineNotice>
    );
}
