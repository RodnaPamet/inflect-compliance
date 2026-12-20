import { randomUUID } from 'node:crypto';
import type { ReactNode } from 'react';
import { ModuleFrame } from '@/components/modules/ModuleFrame';
import { redirect } from 'next/navigation';
import { auth } from '@/auth';
import { modulePageRefusalTarget } from '@/lib/modules/module-page';

export const dynamic = 'force-dynamic';

/**
 * The ERP module's frame (Inflect Business P01.3). Asks the module gate on
 * every server render, so every navigation into the module is judged here,
 * and hands the frame a fresh render id so a copy restored from a cache is
 * confirmed before it is shown (see `ModuleFrame`).
 */
export default async function ERPModuleLayout({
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
        <ModuleFrame module="ERP" renderId={randomUUID()}>
            {children}
        </ModuleFrame>
    );
}
