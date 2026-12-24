/** Labelled amounts in one column, the figure to the right; the last may stand out (Inflect Business P23). */
import type { ReactNode } from 'react';
import { cn } from '@inflect/ui/lib/cn';

export interface AmountRow {
    readonly id: string;
    readonly label: string;
    readonly value: string;
    /** What stands under the label. */
    readonly hint?: ReactNode;
    readonly strong?: boolean;
}

export function AmountRows({ rows, id }: { rows: readonly AmountRow[]; id?: string }) {
    return (
        <dl className="divide-y divide-border-subtle" id={id}>
            {rows.map((row) => (
                <div key={row.id} className="flex items-baseline justify-between gap-default py-2 text-sm" data-row={row.id}>
                    <dt className="min-w-0">
                        <span className={cn('break-words', row.strong ? 'font-semibold text-content-emphasis' : 'text-content-default')}>{row.label}</span>
                        {row.hint && <span className="block break-words text-xs text-content-muted">{row.hint}</span>}
                    </dt>
                    <dd className={cn('shrink-0 text-right tabular-nums', row.strong ? 'font-semibold text-content-emphasis' : 'text-content-default')}>{row.value}</dd>
                </div>
            ))}
        </dl>
    );
}
