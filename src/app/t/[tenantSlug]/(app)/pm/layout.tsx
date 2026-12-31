import { randomUUID } from 'node:crypto';
import type { ReactNode } from 'react';
import { ModuleFrame } from '@/components/modules/ModuleFrame';
import { ModuleReadOnlyNotice } from '@/components/modules/ModuleReadOnlyNotice';
import { LiveUpdatesProvider } from '@/components/pm/live/live-updates';
import { ReadsTogether } from '@/components/pm/live/ReadsTogether';
import { UpdatesPausedChip } from '@/components/pm/live/UpdatesPausedChip';
import { TimerBar } from '@/components/pm/time/TimerBar';
import { redirect } from 'next/navigation';
import { auth } from '@/auth';
import { modulePageRefusalTarget } from '@/lib/modules/module-page';
import { refusedPageHome } from '@/lib/server/external-auditor-frame.server';

export const dynamic = 'force-dynamic';

/**
 * The PM module's frame (Islestone; module map, F1). Asks the module gate on
 * every server render, so every navigation into the module is judged here,
 * and hands the frame a fresh render id so a copy restored from a cache is
 * confirmed before it is shown (see `ModuleFrame`). The person's running timer
 * stands above every page (A19d), and the tab's change-notice stream is open
 * while one is shown (A28a). What a page reads at one moment travels in one request
 * (`ReadsTogether`). While the workspace may only read the module, every
 * page says so (`ModuleReadOnlyNotice`).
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
    let refusal = await modulePageRefusalTarget('PM', tenantSlug, session?.user?.id);
    if (refusal && session?.user?.id) refusal = await refusedPageHome({ userId: session.user.id, tenantSlug, memberships: session.user.memberships }, refusal);
    if (refusal) redirect(refusal);
    return (
        <ModuleFrame module="PM" renderId={randomUUID()}>
            <LiveUpdatesProvider>
                <ReadsTogether>
                    <UpdatesPausedChip />
                    <TimerBar />
                    <ModuleReadOnlyNotice module="PM" />
                    {children}
                </ReadsTogether>
            </LiveUpdatesProvider>
        </ModuleFrame>
    );
}
