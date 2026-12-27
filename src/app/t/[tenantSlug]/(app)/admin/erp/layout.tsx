import type { ReactNode } from 'react';
import { redirect } from 'next/navigation';
import { auth } from '@/auth';
import { ModuleReadOnlyNotice } from '@/components/modules/ModuleReadOnlyNotice';
import { modulePageRefusalTarget } from '@/lib/modules/module-page';

export const dynamic = 'force-dynamic';

/**
 * ERP's section of the admin console (Inflect Business P16.H, U24). Asks
 * the module gate on every server render, as the ERP frame does, so a
 * workspace that does not hold ERP never reaches its settings. The
 * console's own frame and navigation stay around it: no module frame here,
 * but the line that the module may only be read, while it may (`ModuleReadOnlyNotice`).
 */
export default async function ErpAdminSectionLayout({
    children,
    params,
}: {
    children: ReactNode;
    params: Promise<{ tenantSlug: string }>;
}) {
    const { tenantSlug } = await params;
    const session = await auth();
    const refusal = await modulePageRefusalTarget('ERP', tenantSlug, session?.user?.id);
    if (refusal) redirect(refusal);
    return (
        <>
            <ModuleReadOnlyNotice module="ERP" />
            {children}
        </>
    );
}
