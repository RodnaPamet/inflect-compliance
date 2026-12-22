/** A short list of labelled facts, one column on a phone (Inflect Business P22). */
import type { ReactNode } from 'react';

export interface Fact {
    readonly label: string;
    readonly value: ReactNode;
    readonly id?: string;
}

export function Facts({ items }: { items: readonly Fact[] }) {
    return (
        <dl className="grid grid-cols-1 gap-x-section gap-y-compact sm:grid-cols-2 lg:grid-cols-3">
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
