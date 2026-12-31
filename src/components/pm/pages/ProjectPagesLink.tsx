'use client';

/**
 * A PM project page's link to its page tree (Islestone module A24;
 * Islestone's `components/pages/ProjectPagesLink.tsx`, sub-phase 4.1a, same
 * licensor; its owner decision 341), in the page header's actions beside the
 * milestones link, offered only to a reader of pages (asked on the server).
 */
import { useTranslations } from 'next-intl';

import Link from '@/components/pm/links';
import { useTenantHref } from '@/lib/tenant-context-provider';

import { PROJECT_LINK_CLASS } from '../projects/project-link';

export function ProjectPagesLink({ keyPrefix }: { keyPrefix: string }) {
    const tLink = useTranslations('modules.pm.pages');
    const tenantHref = useTenantHref();
    return (
        <Link
            href={tenantHref(`/pm/projects/${encodeURIComponent(keyPrefix)}/pages`)}
            className={PROJECT_LINK_CLASS}
        >
            {tLink('open')}
        </Link>
    );
}
