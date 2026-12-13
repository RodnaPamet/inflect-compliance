import type { ReactNode } from 'react';
import { notFound, redirect } from 'next/navigation';
import { orgModulePageRefusal } from '@/lib/server/org-module-page.server';

export const dynamic = 'force-dynamic';

/**
 * The CRM module's organization pages (Inflect Business P01.4). Asks on every
 * render whether the organization holds the module, and sends it home if not.
 */
export default async function OrgCRMModuleLayout({
    children,
    params,
}: {
    children: ReactNode;
    params: Promise<{ orgSlug: string }>;
}) {
    const { orgSlug } = await params;
    let refusal: string | null;
    try {
        refusal = await orgModulePageRefusal(orgSlug, 'CRM');
    } catch {
        notFound();
    }
    if (refusal) redirect(refusal);
    return <>{children}</>;
}
