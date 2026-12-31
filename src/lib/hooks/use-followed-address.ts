'use client';

import { useCallback, useEffect, useRef } from 'react';

/**
 * State that a page keeps in its address, changed also by a link to the same
 * page (#6857): the page stays, so what it made its state of on opening is not
 * asked again.
 *
 * `asked` is the part of the router's address that the state is about, as text.
 * `follow` is called when that part has changed and the page did not write it.
 * The page says what it writes through the returned function: the router brings
 * its address a moment later, by then the person may have changed something
 * more, and an answer to the change before must not undo it.
 */
export function useFollowedAddress(asked: string, follow: () => void): (written: string) => void {
    const awaited = useRef<string[]>([]);
    const seen = useRef(asked);
    const followRef = useRef(follow);
    useEffect(() => {
        followRef.current = follow;
    });

    useEffect(() => {
        if (asked === seen.current) return;
        seen.current = asked;
        const own = awaited.current.lastIndexOf(asked);
        // Of several writes in a row the router may bring the last alone.
        awaited.current = own < 0 ? [] : awaited.current.slice(own + 1);
        if (own < 0) followRef.current();
    }, [asked]);

    return useCallback((written: string) => {
        // Back to where the address still is: no change of it may follow.
        if (written === seen.current) awaited.current = [];
        else awaited.current.push(written);
    }, []);
}
