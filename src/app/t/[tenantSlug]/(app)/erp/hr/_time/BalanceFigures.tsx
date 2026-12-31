'use client';

/** A paid leave balance in figures (Inflect Business P22.3), for the person and for HR alike. */
import { formatDate } from '@inflect/ui/lib/format-date';
import type { LeaveBalanceView } from '@/lib/erp/hr/wire';
import { useHrTimeT } from './use-hr-time';

const FIGURES = ['available', 'requested', 'taken', 'earned', 'opening'] as const;

export function BalanceFigures({ balance }: { balance: LeaveBalanceView }) {
    const t = useHrTimeT();
    return (
        <div className="space-y-compact" data-testid="hr-leave-balance">
            <dl className="grid grid-cols-2 gap-default text-sm md:grid-cols-5">
                {FIGURES.map((figure) => (
                    <div key={figure} className="flex flex-col justify-between">
                        <dt className="text-xs text-content-muted">{t(`erp.hrTime.balance.${figure}`)}</dt>
                        <dd className="font-medium tabular-nums text-content-default">{balance[figure]}</dd>
                    </div>
                ))}
            </dl>
            <p className="text-xs text-content-muted">
                {t('erp.hrTime.balance.through', { day: formatDate(balance.through) })}
                {!balance.openingRecorded && ` ${t('erp.hrTime.balance.openingMissing')}`}
            </p>
        </div>
    );
}
