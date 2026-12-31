'use client';

/**
 * The people `@` lists (Islestone modules A12d and A26c), drawn at the `@` for
 * the item-text editor and the page editor alike from what `PersonSuggestion`
 * hands them. The caret stays in the text, which names this list. The agents a
 * new comment may ask (6.3d) follow the people as a group of their own, under a
 * heading that says what they are.
 */
import * as PopoverPrimitive from '@radix-ui/react-popover';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo } from 'react';

import { personOptionId, type PersonOption, type PersonPickState } from './person-suggestion';

export function PersonPickList({ listId, pick }: { listId: string; pick: PersonPickState | null }) {
    const tPeople = useTranslations('modules.pm.itemText');
    const anchor = useMemo(() => ({ current: pick && { getBoundingClientRect: pick.at } }), [pick]);
    const selectedId = pick && personOptionId(listId, pick.selected);
    // The arrows may go past what the list shows at once. The list alone is scrolled, never the page behind it.
    useEffect(() => {
        const list = document.getElementById(listId);
        const option = selectedId && document.getElementById(selectedId);
        if (!list || !option) return;
        const [box, at] = [list.getBoundingClientRect(), option.getBoundingClientRect()];
        if (at.top < box.top) list.scrollTop -= box.top - at.top;
        else if (at.bottom > box.bottom) list.scrollTop += at.bottom - box.bottom;
    }, [listId, selectedId]);
    if (!pick) return null;
    const firstAgent = pick.items.findIndex((o) => o.agent);
    const people = firstAgent < 0 ? pick.items : pick.items.slice(0, firstAgent);
    const agents = firstAgent < 0 ? [] : pick.items.slice(firstAgent);
    const option = ({ id, label }: PersonOption, i: number) => (
        <div
            key={id}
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
            {label}
        </div>
    );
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
                <div id={listId} role="listbox" aria-label={tPeople(agents.length > 0 ? 'peopleAndAgents' : 'people')} className="surface-popup-texture z-50 max-h-72 w-64 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-lg p-1 text-sm">
                    {people.map(option)}
                    {agents.length > 0 && (
                        <div role="group" aria-labelledby={`${listId}-agents`}>
                            <span id={`${listId}-agents`} className="block px-2 pb-1 pt-2 text-xs font-medium text-content-muted">
                                {tPeople('agents')}
                            </span>
                            {agents.map((agent, i) => option(agent, firstAgent + i))}
                        </div>
                    )}
                </div>
            </PopoverPrimitive.Content>
        </PopoverPrimitive.Root>
    );
}
