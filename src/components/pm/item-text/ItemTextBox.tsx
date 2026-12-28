'use client';

/**
 * Where a person writes a PM work item's text (Islestone module A12d;
 * Islestone's `ItemTextBox` and `ItemTextPrompt`, same licensor): the
 * item-text editor, loaded when it is first shown, and the quiet box that
 * stands for it until then, so no view loads an editor nobody has opened.
 *
 * `@` offers the members who see the project the text stands in (`GET /pm/members`),
 * who are the people a mention may name; the server checks each again as it records them.
 */
import dynamic from 'next/dynamic';
import { useMemo } from 'react';

import { Skeleton } from '@/components/ui/skeleton';

import { memberLabel, useMembersOf, type PeopleOf } from '../work-items/data/use-work-config';
import type { ItemTextEditorProps } from './ItemTextEditor';

const ItemTextEditor = dynamic(() => import('./ItemTextEditor').then((m) => m.ItemTextEditor), {
    ssr: false,
    loading: () => <Skeleton className="h-32 w-full" />,
});

export type ItemTextBoxProps = Omit<ItemTextEditorProps, 'people'> & {
    /** Whose people `@` offers: the project the text stands in, or null for what belongs to none. */
    projectId: PeopleOf;
};

export function ItemTextBox({ projectId, ...props }: ItemTextBoxProps) {
    const { members } = useMembersOf(projectId);
    const people = useMemo(
        () =>
            members.flatMap((m) => {
                const label = memberLabel(m);
                return label ? [{ id: m.id, label }] : [];
            }),
        [members],
    );
    return <ItemTextEditor {...props} people={people} />;
}

/** Opens the editor: reads like the field it stands for. */
export function ItemTextPrompt({ id, label, text, onOpen }: { id?: string; label: string; text: string; onOpen: () => void }) {
    return (
        <button
            id={id}
            type="button"
            aria-label={label}
            onClick={onOpen}
            className="w-full rounded-md border border-border-subtle bg-bg-default px-3 py-2 text-left text-sm text-content-muted pointer-coarse:min-h-11 hover:border-border-emphasis focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
            {text}
        </button>
    );
}
