import type { ReactNode } from 'react';

/** Label and value pairs, one column on a phone and two beside each other above it. */
export function Facts({ items, id }: { items: ReadonlyArray<{ label: string; value: ReactNode } | null>; id?: string }) {
    return (
        <dl className="grid grid-cols-1 gap-default text-sm md:grid-cols-2" id={id}>
            {items.map(
                (item) =>
                    item && (
                        <div key={item.label} className="min-w-0 space-y-tight">
                            <dt className="text-content-muted">{item.label}</dt>
                            <dd className="break-words text-content-default">{item.value}</dd>
                        </div>
                    ),
            )}
        </dl>
    );
}
