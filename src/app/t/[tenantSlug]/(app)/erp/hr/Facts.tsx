/** A short list of labelled facts, one column on a phone (Inflect Business P22). */
import type { ReactNode } from 'react';
import { cn } from '@inflect/ui/lib/cn';

export interface Fact {
    readonly label: string;
    readonly value: ReactNode;
    readonly id?: string;
}

export function Facts({ items, wide = false }: { items: readonly Fact[]; /** One fact to a row, for a long value. */ wide?: boolean }) {
    return (
        <dl className={cn('grid grid-cols-1 gap-x-section gap-y-compact', !wide && 'sm:grid-cols-2 lg:grid-cols-3')}>
            {items.map((f) => (
                <div key={f.label} className="min-w-0">
                    <dt className="text-xs text-content-muted">{f.label}</dt>
                    <dd className="break-words text-sm text-content-default" id={f.id}>
                        {f.value}
                    </dd>
                </div>
            ))}
        </dl>
    );
}
