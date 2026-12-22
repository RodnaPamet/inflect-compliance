'use client';

/**
 * The people `@` lists (Islestone modules A12d and A26c), drawn at the `@` for
 * the item-text editor and the page editor alike from what `PersonSuggestion`
 * hands them. The caret stays in the text, which names this list.
 */
import * as PopoverPrimitive from '@radix-ui/react-popover';
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';

import { personOptionId, type PersonPickState } from './person-suggestion';

export function PersonPickList({ listId, pick }: { listId: string; pick: PersonPickState | null }) {
    const tPeople = useTranslations('modules.pm.itemText');
    const anchor = useMemo(() => ({ current: pick && { getBoundingClientRect: pick.at } }), [pick]);
    if (!pick) return null;
    return (
        // A layer of its own above a sheet or window, so Escape closes this list and not what is around it.
        <PopoverPrimitive.Root open onOpenChange={() => pick.close()}>
            <PopoverPrimitive.Anchor virtualRef={anchor} />
            <PopoverPrimitive.Content
                asChild
                align="start"
                sideOffset={4}
                collisionPadding={8}
                // The caret stays in the text, which is outside this layer.
                onOpenAutoFocus={(e) => e.preventDefault()}
                onCloseAutoFocus={(e) => e.preventDefault()}
                onFocusOutside={(e) => e.preventDefault()}
            >
                <ul id={listId} role="listbox" aria-label={tPeople('people')} className="surface-popup-texture z-50 max-h-72 w-64 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-lg p-1 text-sm">
                    {pick.items.map((person, i) => (
                        <li
                            key={person.id}
                            id={personOptionId(listId, i)}
                            role="option"
                            aria-selected={i === pick.selected}
                            className={`cursor-pointer truncate rounded px-2 py-1 pointer-coarse:py-3 ${i === pick.selected ? 'bg-bg-muted text-content-emphasis' : 'text-content-default'}`}
                            // Before the text box loses the caret.
                            onMouseDown={(e) => {
                                e.preventDefault();
                                pick.choose(i);
                            }}
                        >
                            {person.label}
                        </li>
                    ))}
                </ul>
            </PopoverPrimitive.Content>
        </PopoverPrimitive.Root>
    );
}
