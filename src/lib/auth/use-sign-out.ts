'use client';

/**
 * SIGNING OUT BY HAND: the one place that does it (`local/sign-out-single-seam`).
 *
 * Numbers of a stock count may still wait on this device (Infleqt Audit 7b,
 * `lib/audit-inventory/waiting-numbers.ts`), and nobody else can send them. So
 * whoever signs out is asked first, and only of their own. On yes they are cleared
 * with the session; on no nothing happens.
 *
 * Nothing waits for nearly everybody, and then nothing is asked and nothing is read.
 * When it cannot be read who is signed in, the numbers stay: they are that person's
 * when they sign in again. A session that runs out is not signing out, and clears
 * nothing.
 */
import { useCallback } from 'react';
import { getSession, signOut } from 'next-auth/react';
import { useTranslations } from 'next-intl';

import { clearWaitingOf, howManyWaitFor, isAnythingWaiting } from '@/lib/audit-inventory/waiting-numbers';

/** Whether to go on. Clears what waits for this person when they say so. */
async function mayLeave(question: (count: number) => string): Promise<boolean> {
    if (!isAnythingWaiting()) return true;
    const userId = await getSession().then(
        (session) => session?.user?.id,
        () => undefined,
    );
    const count = userId ? howManyWaitFor(userId) : 0;
    if (!userId || count === 0) return true;
    // The browser's own window: it can be asked from every page, also one outside a workspace, and stops the page while it is open.
    if (!window.confirm(question(count))) return false;
    clearWaitingOf(userId);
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
        if (!(await may())) return false;
        await signOut({ callbackUrl });
        return true;
    }, [may, callbackUrl]);
}
