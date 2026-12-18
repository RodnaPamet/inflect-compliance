import type { ReactNode } from 'react';
import { notFound, redirect } from 'next/navigation';
import { orgModulePageRefusal } from '@/lib/server/org-module-page.server';

export const dynamic = 'force-dynamic';

/**
 * The PM module's organization pages (Islestone; module map, F1, as P01.4 built CRM's). Asks on every
 * render whether the organization holds the module, and sends it home if not.
 */
export default async function OrgPMModuleLayout({
    children,
    params,
}: {
    children: ReactNode;
    params: Promise<{ orgSlug: string }>;
}) {
    const { orgSlug } = await params;
    let refusal: string | null;
    try {
        refusal = await orgModulePageRefusal(orgSlug, 'PM');
    } catch {
        notFound();
    }
    if (refusal) redirect(refusal);
    return <>{children}</>;
}
