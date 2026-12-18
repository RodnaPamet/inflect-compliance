'use client';

/**
 * A granted module's organization page (Inflect Business P01.4): the
 * workspaces in the organization that use the module and that the viewer can
 * open, each linking into the module there. The organization sidebar's module
 * switcher opens it.
 *
 * The list is read on the server (`orgModuleWorkspaces`); an organization
 * admin sees every workspace using the module, anybody else only those they
 * are a member of. Nothing of the module's own records is shown here.
 */
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { ChevronRight } from 'lucide-react';
import { OfficeBuilding } from '@inflect/ui/components/ui/icons/glyphs';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { EmptyState } from '@/components/ui/empty-state';
import { StatusBadge } from '@/components/ui/status-badge';
import type { GrantedModuleId } from '@/lib/modules/gate';

export interface OrgModuleOverviewWorkspace {
    readonly slug: string;
    readonly name: string;
}

/**
 * The module's home in one workspace. Each path is written out, not built
 * from the module's root, so the tenant-link guard can check it names a page.
 */
function workspaceModuleHref(module: GrantedModuleId, slug: string): string {
    switch (module) {
        case 'CRM':
            return `/t/${slug}/crm`;
        case 'ERP':
            return `/t/${slug}/erp`;
        case 'PM':
            // No PM page exists until pull request F1, and no organization
            // page lists PM's workspaces before then (its manifest names no
            // organization page), so this is unreachable. F1 returns the
            // module's home here, beside the page itself.
            throw new Error('The PM module has no workspace page yet.');
    }
}

export function OrgModuleOverview({
    module,
    root,
    workspaces,
}: {
    module: GrantedModuleId;
    /** The module's root under a workspace (`crm`, `erp`). */
    root: string;
    workspaces: readonly OrgModuleOverviewWorkspace[];
}) {
    const t = useTranslations('modules');
    const name = (t as unknown as (key: string) => string)(`names.${module}`);
    return (
        <DashboardLayout
            data-testid={`org-module-overview-${root}`}
            header={{
                title: t('org.overview.title', { module: name }),
                description: t('org.overview.description', { module: name }),
                meta: <StatusBadge variant="info">{t('preview.badge')}</StatusBadge>,
            }}
        >
            {workspaces.length === 0 ? (
                <EmptyState
                    icon={OfficeBuilding}
                    title={t('org.overview.emptyTitle', { module: name })}
                    description={t('org.overview.emptyDescription')}
                    data-testid={`org-module-overview-${root}-empty`}
                />
            ) : (
                <ul
                    className="divide-y divide-border-subtle rounded-lg border border-border-subtle bg-bg-default"
                    aria-label={t('org.nav.workspaces')}
                    id={`org-module-${root}-workspaces`}
                >
                    {workspaces.map((w) => (
                        <li key={w.slug}>
                            <Link
                                href={workspaceModuleHref(module, w.slug)}
                                prefetch={false}
                                className="flex flex-wrap items-center gap-default px-4 py-3 text-sm transition-colors hover:bg-bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                data-testid={`org-module-${root}-workspace-${w.slug}`}
                            >
                                <OfficeBuilding className="size-4 shrink-0 text-content-muted" aria-hidden="true" />
                                <span className="min-w-0 flex-1 break-words font-medium text-content-emphasis">{w.name}</span>
                                <span className="inline-flex items-center gap-tight text-content-muted">
                                    {t('org.overview.open', { module: name })}
                                    <ChevronRight className="size-4" aria-hidden="true" />
                                </span>
                            </Link>
                        </li>
                    ))}
                </ul>
            )}
        </DashboardLayout>
    );
}
