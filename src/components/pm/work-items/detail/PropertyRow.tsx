import type { ReactNode } from 'react';

import { RequiredMarker } from '@/components/ui/required-marker';

/** One property of a work item: its name beside its value or its picker. */
export function PropertyRow({ label, htmlFor, required, children }: { label: string; htmlFor?: string; required?: string; children: ReactNode }) {
    // `required` is the screen-reader word for a field the type requires (A10b).
    const text = required ? (
        <>
            {label}
            <RequiredMarker />
            <span className="sr-only"> ({required})</span>
        </>
    ) : (
        label
    );
    return (
        <div className="grid grid-cols-[7rem_1fr] items-center gap-tight">
            {htmlFor ? (
                <label htmlFor={htmlFor} className="text-xs text-content-muted">
                    {text}
                </label>
            ) : (
                <span className="text-xs text-content-muted">{text}</span>
            )}
            <div className="min-w-0">{children}</div>
        </div>
    );
}
