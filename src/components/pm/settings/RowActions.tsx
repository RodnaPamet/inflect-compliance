'use client';

/**
 * The buttons of one row of a settings list. A desktop shows them all in a
 * line. A phone's card cannot: six or seven wrapped onto three or four lines.
 * So it keeps the plain buttons and puts every `<MoreRowAction>` behind one
 * "⋯", as `<PageActions>` does for a page's header. What deletes or archives
 * stays a plain button.
 */
import type { ReactNode } from 'react';

import { OverflowAction, PageActions } from '@/components/layout/PageActions';
import { Button } from '@/components/ui/button';

export function RowActions({ children }: { children: ReactNode }) {
    return (
        <PageActions className="min-h-0 justify-start sm:justify-start md:flex-wrap" data-testid="pm-row-actions">
            {children}
        </PageActions>
    );
}

export interface RowActionProps {
    label: string;
    /** The same with the row's name in it: every row has a button of this label. */
    named: string;
    disabled?: boolean;
    onClick: () => void;
}

export function RowAction({ label, named, disabled, onClick }: RowActionProps) {
    return <Button variant="ghost" size="sm" text={label} aria-label={named} disabled={disabled} onClick={onClick} />;
}

export function MoreRowAction(props: RowActionProps) {
    return (
        <OverflowAction label={props.label} disabled={props.disabled} onSelect={props.onClick}>
            <RowAction {...props} />
        </OverflowAction>
    );
}
