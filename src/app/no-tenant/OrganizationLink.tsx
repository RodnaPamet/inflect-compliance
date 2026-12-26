'use client';

import type { MouseEvent, ReactNode } from 'react';
import { useRouter } from 'next/navigation';

import { refreshSessionClaims } from '@/lib/auth/refresh-session-claims';

/**
 * A link from /no-tenant to an organization the person belongs to.
 *
 * The page lists organizations from the DATABASE; the edge admits `/org/<slug>`
 * from the session cookie, which names only the memberships held when it was
 * written. For one granted since, a plain link came straight back here until
 * the person signed in again. So a click re-mints the claims first, as
 * accepting an invitation does.
 */
export function OrganizationLink({
    href,
    className,
    children,
}: {
    href: string;
    className?: string;
    children: ReactNode;
}) {
    const router = useRouter();

    const open = async (e: MouseEvent<HTMLAnchorElement>) => {
        // A new tab or window is the browser's to open.
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        await refreshSessionClaims();
        router.refresh();
        router.push(href);
    };

    return (
        <a href={href} className={className} onClick={open}>
            {children}
        </a>
    );
}
