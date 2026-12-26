'use client';

/**
 * A PM project page's link to its requests (Islestone module f5), beside its
 * milestones, pages and checklists, offered only to a reader of requests (asked on
 * the server). It says how many are new. The number is read after the page is
 * shown, so the page never waits for it, and until it is known, or when it cannot
 * be read, there is only the link.
 */
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { StatusBadge } from '@/components/ui/status-badge';
import { projectIntakePath } from '@/lib/pm/intake/paths';
import { useTenantHref } from '@/lib/tenant-context-provider';

import { useNewRequestCount } from './data/intake-data';

export function ProjectIntakeLink({ projectId, keyPrefix }: { projectId: string; keyPrefix: string }) {
    const tLink = useTranslations('modules.pm.intake');
    const tenantHref = useTenantHref();
    const waiting = useNewRequestCount(projectId) ?? 0;
    return (
        <Link
            href={tenantHref(projectIntakePath(keyPrefix))}
            className="inline-flex items-center gap-tight rounded-md border border-border-subtle px-3 py-1.5 text-sm text-content-default hover:bg-bg-muted"
        >
            {tLink('open')}{' '}
            {waiting > 0 && (
                <StatusBadge variant="info" size="sm" icon={null} className="tabular-nums">
                    <span aria-hidden>{waiting}</span>
                    <span className="sr-only">{tLink('newCount', { count: waiting })}</span>
                </StatusBadge>
            )}
        </Link>
    );
}
