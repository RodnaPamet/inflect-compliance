'use client';

/**
 * A PM project page's link to its recipient lists (Islestone module A12g2;
 * Islestone's `ProjectRecipientListsLink.tsx`, same licensor), in the page
 * header's actions, offered to whoever reads projects.
 */
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { useTenantHref } from '@/lib/tenant-context-provider';

export function ProjectRecipientListsLink({ keyPrefix }: { keyPrefix: string }) {
    const tLink = useTranslations('modules.pm.recipientLists');
    const tenantHref = useTenantHref();
    return (
        <Link
            href={tenantHref(`/pm/projects/${encodeURIComponent(keyPrefix)}/recipient-lists`)}
            className="rounded-md border border-border-subtle px-3 py-1.5 text-sm text-content-default hover:bg-bg-muted"
        >
            {tLink('open')}
        </Link>
    );
}
