import type { ReactNode } from 'react';
import { redirect } from 'next/navigation';
import { auth } from '@/auth';
import { ModuleReadOnlyNotice } from '@/components/modules/ModuleReadOnlyNotice';
import { TimerBar } from '@/components/pm/time/TimerBar';
import { modulePageRefusalTarget } from '@/lib/modules/module-page';

export const dynamic = 'force-dynamic';

/**
 * The PM module's section of the admin console (Islestone module A4a; decision
 * 822). Asks the module gate on every server render, so a workspace that
 * does not hold PM never reaches its settings. Each page then asks the
 * module's own `pm_admin.view` (`ADMIN_PAGE_REQUIREMENTS`), which the
 * person's role in the module decides, never an inflect role. The person's
 * running timer stands above these pages as above the module's own (A19d), and
 * so does the line that the module may only be read.
 */
export default async function PmAdminSectionLayout({
    children,
    params,
}: {
    children: ReactNode;
    params: Promise<{ tenantSlug: string }>;
}) {
    const { tenantSlug } = await params;
    const session = await auth();
    const refusal = await modulePageRefusalTarget('PM', tenantSlug, session?.user?.id);
    if (refusal) redirect(refusal);
    return (
        <>
            <TimerBar />
            <ModuleReadOnlyNotice module="PM" />
            {children}
        </>
    );
}
