'use client';

/** Small pieces ERP's time and leave screens share (Inflect Business P22.3). */
import { useEffect, useRef } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { formatDate, formatDateRange, formatMonthYear } from '@inflect/ui/lib/format-date';
import { stepMonth } from './time-ui';
import { useHrTimeT, type HrTimeList } from './use-hr-time';

/** One day, or a range of days, in the reader's language. */
export function daysText(from: string, to: string): string {
    return from === to ? formatDate(from) : formatDateRange(from, to);
}

/** Why a form was not saved. It sits under the fields, so on a phone it is brought into view. */
export function FormProblem({ text }: { text: string | null }) {
    const ref = useRef<HTMLParagraphElement>(null);
    useEffect(() => {
        if (text) ref.current?.scrollIntoView?.({ block: 'nearest' });
    }, [text]);
    if (!text) return null;
    return (
        <p ref={ref} className="text-sm text-content-error" role="alert">
            {text}
        </p>
    );
}

export function MonthNavigator({ month, onChange }: { month: string; onChange: (month: string) => void }) {
    const t = useHrTimeT();
    return (
        <div className="flex items-center gap-tight" role="group" aria-label={t('erp.hrTime.month.navigator')}>
            <Button
                variant="ghost"
                size="sm"
                icon={<ChevronLeft />}
                aria-label={t('erp.hrTime.month.previous')}
                onClick={() => onChange(stepMonth(month, -1))}
                id="hr-time-month-previous"
            />
            <span className="min-w-28 text-center text-sm font-medium text-content-default" aria-live="polite" id="hr-time-month">
                {formatMonthYear(`${month}-01`)}
            </span>
            <Button
                variant="ghost"
                size="sm"
                icon={<ChevronRight />}
                aria-label={t('erp.hrTime.month.next')}
                onClick={() => onChange(stepMonth(month, 1))}
                id="hr-time-month-next"
            />
        </div>
    );
}

export interface DayRange {
    from: string | null;
    to: string | null;
}

/** First and last day. Moving the first day past the last one takes the last with it. */
export function DayRangeFields({ idPrefix, value, onChange }: { idPrefix: string; value: DayRange; onChange: (next: DayRange) => void }) {
    const t = useHrTimeT();
    return (
        <div className="grid grid-cols-1 gap-default md:grid-cols-2">
            <FormField label={t('erp.hrTime.field.firstDay')} required>
                <DatePicker
                    id={`${idPrefix}-from`}
                    className="w-full"
                    align="start"
                    value={parseYMD(value.from)}
                    onChange={(next) => {
                        // The calendar answers null when the day already chosen is clicked again: keep it.
                        const from = toYMD(next) ?? value.from;
                        onChange({ from, to: from && (!value.to || value.to < from) ? from : value.to });
                    }}
                />
            </FormField>
            <FormField label={t('erp.hrTime.field.lastDay')} required>
                <DatePicker
                    id={`${idPrefix}-to`}
                    className="w-full"
                    align="start"
                    value={parseYMD(value.to)}
                    onChange={(next) => onChange({ ...value, to: toYMD(next) ?? value.to })}
                />
            </FormField>
        </div>
    );
}

export function LoadMoreFooter({ list, id }: { list: HrTimeList<unknown>; id: string }) {
    const t = useHrTimeT();
    if (!list.hasMore) return null;
    return (
        <div className="flex flex-col items-center gap-tight pt-3">
            <Button variant="secondary" size="sm" onClick={list.loadMore} disabled={list.loadingMore} loading={list.loadingMore} id={id}>
                {t('erp.hrTime.common.loadMore')}
            </Button>
            {list.moreFailed && (
                <p className="text-xs text-content-error" role="alert">
                    {t('erp.hrTime.common.loadMoreFailed')}
                </p>
            )}
        </div>
    );
}
