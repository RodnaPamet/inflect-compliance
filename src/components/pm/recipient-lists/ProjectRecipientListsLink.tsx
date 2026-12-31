'use client';

/**
 * A PM project page's link to its recipient lists (Islestone module A12g2;
 * Islestone's `ProjectRecipientListsLink.tsx`, same licensor), in the page
 * header's actions, offered to whoever reads projects.
 */
import { useTranslations } from 'next-intl';

import Link from '@/components/pm/links';
import { useTenantHref } from '@/lib/tenant-context-provider';

import { PROJECT_LINK_CLASS } from '../projects/project-link';

export function ProjectRecipientListsLink({ keyPrefix }: { keyPrefix: string }) {
    const tLink = useTranslations('modules.pm.recipientLists');
    const tenantHref = useTenantHref();
    return (
        <Link
            href={tenantHref(`/pm/projects/${encodeURIComponent(keyPrefix)}/recipient-lists`)}
            className={PROJECT_LINK_CLASS}
        >
            {tLink('open')}
        </Link>
    );
}
