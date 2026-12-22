/** Labelled facts in columns that become one on a phone (Inflect Business P18). A fact with no value is left out. */
import type { ReactNode } from 'react';

export interface Fact {
    label: string;
    value: ReactNode;
    id?: string;
}

export function Facts({ items }: { items: readonly Fact[] }) {
    return (
        <dl className="grid grid-cols-1 gap-default sm:grid-cols-2">
            {items
                .filter((f) => f.value !== null && f.value !== undefined && f.value !== '')
                .map((f) => (
                    <div key={f.label} className="min-w-0">
                        <dt className="text-xs text-content-muted">{f.label}</dt>
                        <dd className="break-words text-sm text-content-emphasis" id={f.id}>
                            {f.value}
                        </dd>
                    </div>
                ))}
        </dl>
    );
}
