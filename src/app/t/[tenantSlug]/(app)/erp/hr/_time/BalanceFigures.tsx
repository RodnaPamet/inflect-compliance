'use client';

/**
 * A paid leave balance in figures (Inflect Business P22.3), for the person and
 * for HR alike, with each year's days and the day what is left of them lapses
 * (P32.3).
 */
import { InlineNotice } from '@/components/ui/inline-notice';
import { formatDate } from '@inflect/ui/lib/format-date';
import type { LeaveBalanceView } from '@/lib/erp/hr/wire';
import { useHrTimeT } from './use-hr-time';

const FIGURES = ['available', 'requested', 'taken', 'earned', 'opening', 'lapsed'] as const;

export function BalanceFigures({ balance }: { balance: LeaveBalanceView }) {
    const t = useHrTimeT();
    const left = balance.years.filter((y) => y.left > 0);
    return (
        <div className="space-y-compact" data-testid="hr-leave-balance">
            <dl className="grid grid-cols-2 gap-default text-sm md:grid-cols-5">
                {FIGURES.filter((figure) => figure !== 'lapsed' || balance.lapsed > 0).map((figure) => (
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
            {left.length > 0 && (
                <ul className="space-y-tight text-sm" data-testid="hr-leave-years">
                    {left.map((y) => (
                        <li key={y.year}>
                            {y.lapsesAfter
                                ? t('erp.labourLimits.leave.year', { year: String(y.year), days: y.left, day: formatDate(y.lapsesAfter) })
                                : t('erp.labourLimits.leave.yearPostponed', { year: String(y.year), days: y.left })}
                        </li>
                    ))}
                </ul>
            )}
            {balance.notices.length > 0 && (
                <InlineNotice variant="warning" id="hr-leave-notices">
                    <ul className="list-disc space-y-tight pl-5">
                        {balance.notices.map((n) => (
                            <li key={`${n.code}-${n.year ?? ''}`}>
                                {t(`erp.labourLimits.leave.notice.${n.code}`, { year: String(n.year ?? ''), days: n.days ?? 0, day: n.day ? formatDate(n.day) : '' })}
                            </li>
                        ))}
                    </ul>
                </InlineNotice>
            )}
        </div>
    );
}
