import { randomUUID } from 'node:crypto';
import type { ReactNode } from 'react';
import { ModuleFrame } from '@/components/modules/ModuleFrame';
import { TimerBar } from '@/components/pm/time/TimerBar';
import { redirect } from 'next/navigation';
import { auth } from '@/auth';
import { modulePageRefusalTarget } from '@/lib/modules/module-page';

export const dynamic = 'force-dynamic';

/**
 * The PM module's frame (Islestone; module map, F1). Asks the module gate on
 * every server render, so every navigation into the module is judged here,
 * and hands the frame a fresh render id so a copy restored from a cache is
 * confirmed before it is shown (see `ModuleFrame`). The person's running timer
 * stands above every page (A19d).
 */
export default async function PMModuleLayout({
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
        <ModuleFrame module="PM" renderId={randomUUID()}>
            <TimerBar />
            {children}
        </ModuleFrame>
    );
}
