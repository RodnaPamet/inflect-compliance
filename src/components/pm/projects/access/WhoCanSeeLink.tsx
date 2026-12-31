'use client';

/**
 * "Who can see this" (Islestone module 8.4d): from a project's page and from each of its
 * work items to the page that lists its people. An open project answers it too: the page
 * says that everybody with a role in Islestone sees it.
 */
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { TextLink } from '@/components/ui/text-link';
import { useTenantHref } from '@/lib/tenant-context-provider';

import { PROJECT_LINK_CLASS } from '../project-link';
import { PROJECT_ACCESS_PATHS } from './access-data';

/** In a line of text: a work item's. */
export function WhoCanSeeLink({ keyPrefix }: { keyPrefix: string }) {
    const tLink = useTranslations('modules.pm.projectAccess');
    const tenantHref = useTenantHref();
    return (
        <TextLink href={tenantHref(PROJECT_ACCESS_PATHS.page(keyPrefix))} tone="muted">
            {tLink('whoCanSee')}
        </TextLink>
    );
}

/** Among the links of a project's page. */
export function ProjectPeopleLink({ keyPrefix }: { keyPrefix: string }) {
    const tLink = useTranslations('modules.pm.projectAccess');
    const tenantHref = useTenantHref();
    return (
        <Link href={tenantHref(PROJECT_ACCESS_PATHS.page(keyPrefix))} className={PROJECT_LINK_CLASS}>
            {tLink('whoCanSee')}
        </Link>
    );
}
