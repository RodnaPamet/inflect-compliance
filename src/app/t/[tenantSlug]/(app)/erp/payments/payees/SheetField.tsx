import type { ReactNode } from 'react';

/** One labelled value in a payment side sheet's `<dl>` (Inflect Business P21). */
export function SheetField({ label, children, id }: { label: string; children: ReactNode; id?: string }) {
    return (
        <div className="min-w-0" id={id}>
            <dt className="text-content-muted">{label}</dt>
            <dd className="break-words text-content-default">{children}</dd>
        </div>
    );
}
