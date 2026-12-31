import type { ReactNode } from 'react';

/**
 * What stopped a step in a bank dialog (Inflect Business P20.3d). It stands
 * between the body and the buttons, where it is seen however far a long form
 * is scrolled.
 */
export function DialogError({ id, children }: { id: string; children: ReactNode }) {
    return (
        <p className="shrink-0 border-t border-border-subtle px-5 py-3 text-sm text-content-error" role="alert" id={id}>
            {children}
        </p>
    );
}
