'use client';

/**
 * A PM project page's link to its page tree (Islestone module A24;
 * Islestone's `components/pages/ProjectPagesLink.tsx`, sub-phase 4.1a, same
 * licensor; its owner decision 341), in the page header's actions beside the
 * milestones link, offered only to a reader of pages (asked on the server).
 */
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { useTenantHref } from '@/lib/tenant-context-provider';

export function ProjectPagesLink({ keyPrefix }: { keyPrefix: string }) {
    const tLink = useTranslations('modules.pm.pages');
    const tenantHref = useTenantHref();
    return (
        <Link
            href={tenantHref(`/pm/projects/${encodeURIComponent(keyPrefix)}/pages`)}
            className="rounded-md border border-border-subtle px-3 py-1.5 text-sm text-content-default hover:bg-bg-muted"
        >
            {tLink('open')}
        </Link>
    );
}
