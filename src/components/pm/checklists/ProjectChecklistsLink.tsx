'use client';

/**
 * A PM project page's link to its checklists (Islestone module A33c; Islestone's
 * `ProjectChecklistsLink.tsx`, its owner decision 479, same licensor), in the page
 * header's actions, offered only to a reader of checklists (asked on the server).
 */
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { useTenantHref } from '@/lib/tenant-context-provider';

export function ProjectChecklistsLink({ keyPrefix }: { keyPrefix: string }) {
    const tLink = useTranslations('modules.pm.checklists');
    const tenantHref = useTenantHref();
    return (
        <Link
            href={tenantHref(`/pm/projects/${encodeURIComponent(keyPrefix)}/checklists`)}
            className="rounded-md border border-border-subtle px-3 py-1.5 text-sm text-content-default hover:bg-bg-muted"
        >
            {tLink('open')}
        </Link>
    );
}
