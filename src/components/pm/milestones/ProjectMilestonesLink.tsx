'use client';

/**
 * A PM project page's link to its milestones (Islestone module A7b;
 * Islestone's `ProjectMilestonesLink.tsx`, same licensor), in the page
 * header's actions, offered only to a reader of milestones (asked on the
 * server).
 */
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { useTenantHref } from '@/lib/tenant-context-provider';

export function ProjectMilestonesLink({ keyPrefix }: { keyPrefix: string }) {
    const tLink = useTranslations('modules.pm.milestones');
    const tenantHref = useTenantHref();
    return (
        <Link
            href={tenantHref(`/pm/projects/${encodeURIComponent(keyPrefix)}/milestones`)}
            className="rounded-md border border-border-subtle px-3 py-1.5 text-sm text-content-default hover:bg-bg-muted"
        >
            {tLink('open')}
        </Link>
    );
}
