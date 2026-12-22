import { getTranslations } from 'next-intl/server';

import { InboxView } from '@/components/pm/inbox/InboxView';
import { inboxPageContext } from '@/lib/pm/server/inbox-pages.server';

export const dynamic = 'force-dynamic';

/**
 * The PM Inbox: what happened to the person in the module (Islestone module
 * A12f; Islestone's `/inbox`, sub-phase 2.7c). `?type=` opens it on one kind
 * of notification, "Mentioned you" among them.
 */
export default async function PmInboxPage({ params, searchParams }: { params: Promise<{ tenantSlug: string }>; searchParams: Promise<{ type?: string | string[] }> }) {
    const { tenantSlug } = await params;
    const { type } = await searchParams;
    const { initialType } = await inboxPageContext(tenantSlug, type);
    const t = await getTranslations('modules.pm.nav');
    return <InboxView title={t('inbox')} initialType={initialType} />;
}
