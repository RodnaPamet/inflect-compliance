'use client';

/**
 * The form of a page that signs out on the server. It asks what
 * `lib/hooks/use-sign-out.ts` asks before it goes; where nothing waits on this
 * device it is an ordinary form, also before the page's scripts have come.
 */
import { useRef, type FormEvent, type ReactNode } from 'react';

import { isAnythingUnsent } from '@/lib/hooks/unsent-work';
import { useMayLeave } from '@/lib/hooks/use-sign-out';

export function SignOutForm({ action, children }: { action: () => Promise<void>; children: ReactNode }) {
    const mayLeave = useMayLeave();
    const asked = useRef(false);
    const ask = (event: FormEvent<HTMLFormElement>) => {
        if (asked.current || !isAnythingUnsent()) return;
        event.preventDefault();
        const form = event.currentTarget;
        void mayLeave().then((goes) => {
            if (!goes) return;
            asked.current = true;
            form.requestSubmit();
        });
    };
    return (
        <form action={action} onSubmit={ask}>
            {children}
        </form>
    );
}
