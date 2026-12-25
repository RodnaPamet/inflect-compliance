'use client';

/**
 * A PM project page's link to its status (Islestone module 7.4a), in the page
 * header's actions beside its other pages, offered only to a reader of
 * analytics (asked on the server).
 */
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { useTenantHref } from '@/lib/tenant-context-provider';

export function ProjectStatusLink({ keyPrefix }: { keyPrefix: string }) {
    const tLink = useTranslations('modules.pm.projectStatus');
    const tenantHref = useTenantHref();
    return (
        <Link
            href={tenantHref(`/pm/projects/${encodeURIComponent(keyPrefix)}/status`)}
            className="rounded-md border border-border-subtle px-3 py-1.5 text-sm text-content-default hover:bg-bg-muted"
        >
            {tLink('open')}
        </Link>
    );
}
