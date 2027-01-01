'use client';

/**
 * A PM project page's link to its milestones (Islestone module A7b;
 * Islestone's `ProjectMilestonesLink.tsx`, same licensor), in the page
 * header's actions, offered only to a reader of milestones (asked on the
 * server).
 */
import { useTranslations } from 'next-intl';

import Link from '@/components/pm/links';
import { useTenantHref } from '@/lib/tenant-context-provider';

import { PROJECT_LINK_CLASS } from '../projects/project-link';

export function ProjectMilestonesLink({ keyPrefix }: { keyPrefix: string }) {
    const tLink = useTranslations('modules.pm.milestones');
    const tenantHref = useTenantHref();
    return (
        <Link
            href={tenantHref(`/pm/projects/${encodeURIComponent(keyPrefix)}/milestones`)}
            className={PROJECT_LINK_CLASS}
        >
            {tLink('open')}
        </Link>
    );
}
