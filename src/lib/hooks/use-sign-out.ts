'use client';

/**
 * SIGNING OUT BY HAND: the one place that does it (`local/sign-out-single-seam`).
 *
 * Work may still wait on this device to be sent (`unsent-work.ts`: the numbers of a
 * stock count, Infleqt Audit 7b), and nobody else can send it. So whoever signs out
 * is asked first, and only of their own. On yes it is cleared with the session; on no
 * nothing happens.
 *
 * Nothing waits for nearly everybody, and then nothing is asked and nothing is read.
 * When it cannot be read who is signed in, it stays: it is that person's when they
 * sign in again. A session that runs out is not signing out, and clears
 * nothing.
 */
import { useCallback } from 'react';
import { getSession, signOut } from 'next-auth/react';
import { useTranslations } from 'next-intl';

import { dropUnsent, isAnythingUnsent, unsentOf } from './unsent-work';

/** Whether to go on. Clears what waits for this person when they say so. */
async function mayLeave(question: (count: number) => string): Promise<boolean> {
    if (!isAnythingUnsent()) return true;
    const userId = await getSession().then(
        (session) => session?.user?.id,
        () => undefined,
    );
    const theirs = userId ? unsentOf(userId) : [];
    if (theirs.length === 0) return true;
    // The browser's own window: it can be asked from every page, also one outside a workspace, and stops the page while it is open.
    if (!window.confirm(question(theirs.length))) return false;
    dropUnsent(...theirs);
    return true;
}

/** Ask, where there is something to ask. True: go on. */
export function useMayLeave(): () => Promise<boolean> {
    const t = useTranslations('nav');
    return useCallback(() => mayLeave((count) => t('numbersWait', { count })), [t]);
}

/** Sign out. False: the person stays. */
export function useSignOut(callbackUrl = '/login'): () => Promise<boolean> {
    const may = useMayLeave();
    return useCallback(async () => {
        if (isAnythingUnsent() && !(await may())) return false;
        await signOut({ callbackUrl });
        return true;
    }, [may, callbackUrl]);
}
