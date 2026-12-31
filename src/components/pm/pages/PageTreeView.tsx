'use client';

/**
 * A PM page tree's own view (Islestone module A24; Islestone's
 * `components/pages/PageTreeView.tsx`, sub-phase 4.1a, same licensor; its owner
 * decision 341): Workspace pages, or a project's Pages. Its top level, each
 * page expandable, "Page" and "Canvas" (a new one, A29b) and the row actions where the server
 * offered them (`pageAffordances`, asked on the server: never a role or a key
 * here), and, for a holder of `pm_pages.delete`, the tree's Deleted list with
 * "Restore" for each deleted group's root.
 */
import { Plus } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { ProjectName } from '@/components/pm/projects/access/PrivateMark';
import { Button } from '@/components/ui/button';
import { CANVAS_STARTER_PARAM } from '@/lib/pm/canvas/kind';
import type { PageAffordances, PageChildren, PageData, PageScope, PageTreeKey, PageTreeOption } from '@/lib/pm/pages/types';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { Heading } from '@inflect/ui/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';

import { MovePageDialog } from './MovePageDialog';
import { PageTitleDialog, type PageTitleDialogTarget } from './PageTitleDialog';
import { PageTreeList } from './PageTree';
import { useDeletedPages, usePageChildren, usePageWrites } from './use-pages';

export function treeKeyOf(scope: PageScope): PageTreeKey {
    return scope.kind === 'project' ? { kind: 'project', projectId: scope.projectId } : { kind: 'workspace' };
}

export function PageTreeView({
    scope,
    initialChildren,
    affordances,
    trees,
    electricalDesign = false,
    back,
}: {
    scope: PageScope;
    initialChildren: PageChildren;
    affordances: PageAffordances;
    trees: readonly PageTreeOption[];
    /** A new canvas may be an electrical design (A34e). */
    electricalDesign?: boolean;
    /** The page's back affordance (a project's pages go back to their project). */
    back?: { smart: true };
}) {
    const t = useTranslations('modules.pm.pages');
    const router = useRouter();
    const tenantHref = useTenantHref();
    const tree = treeKeyOf(scope);
    const top = usePageChildren(tree, null, { fallback: initialChildren }).data ?? initialChildren;
    const [titleTarget, setTitleTarget] = useState<PageTitleDialogTarget | null>(null);
    const [moving, setMoving] = useState<PageData | null>(null);
    const title = scope.kind === 'project' ? t('projectTitle', { project: scope.name }) : t('workspaceTitle');

    return (
        <DashboardLayout
            header={{
                title,
                description: scope.kind === 'project' ? <ProjectName isPrivate={scope.isPrivate}>{t('projectDescription', { project: scope.name })}</ProjectName> : t('workspaceDescription'),
                ...(back ? { back } : {}),
                actions: affordances.create ? (
                    <span className="flex flex-wrap gap-tight">
                        <Button
                            variant="secondary"
                            icon={<Plus className="size-4" aria-hidden />}
                            text={t('newCanvas')}
                            onClick={() => setTitleTarget({ mode: 'create', tree, parentId: null, kind: 'CANVAS', electricalDesign })}
                        />
                        <Button variant="primary" icon={<Plus className="size-4" aria-hidden />} text={t('new')} onClick={() => setTitleTarget({ mode: 'create', tree, parentId: null })} />
                    </span>
                ) : undefined,
            }}
            data-testid="pm-page-tree"
        >
            <section aria-labelledby="pm-page-tree-heading" className="space-y-default">
                <Heading level={2} id="pm-page-tree-heading">
                    {t('treeHeading')}
                </Heading>
                {scope.kind === 'project' && scope.archived && <p className="text-sm text-content-muted">{t('archived')}</p>}
                {top.pages.length === 0 ? (
                    <p className="text-sm text-content-muted">
                        {t('empty')}
                        {affordances.create && ` ${t('emptyHint')}`}
                    </p>
                ) : (
                    <PageTreeList
                        tree={tree}
                        parentId={null}
                        level={0}
                        affordances={affordances}
                        fallback={initialChildren}
                        label={title}
                        actions={{
                            onNewSubpage: (parent) => setTitleTarget({ mode: 'create', tree, parentId: parent.id }),
                            onRename: (page) => setTitleTarget({ mode: 'rename', page }),
                            onMove: setMoving,
                        }}
                    />
                )}
            </section>
            {affordances.delete && <DeletedPagesSection tree={tree} />}
            <PageTitleDialog target={titleTarget} onClose={() => setTitleTarget(null)} onCreated={(page, starter) => router.push(tenantHref(`/pm/pages/${encodeURIComponent(page.id)}${starter ? `?${CANVAS_STARTER_PARAM}` : ''}`))} />
            <MovePageDialog page={moving} trees={trees} onClose={() => setMoving(null)} />
        </DashboardLayout>
    );
}

/** The tree's Deleted list, read when it is opened. */
function DeletedPagesSection({ tree }: { tree: PageTreeKey }) {
    const tSection = useTranslations('modules.pm.pages.deleted');
    const [open, setOpen] = useState(false);
    return (
        <section aria-labelledby="pm-page-deleted-heading" className="space-y-default">
            <Heading level={2} id="pm-page-deleted-heading">
                {tSection('heading')}
            </Heading>
            <Button variant="secondary" size="sm" text={open ? tSection('hide') : tSection('show')} aria-expanded={open} onClick={() => setOpen((o) => !o)} />
            {open && <DeletedPages tree={tree} />}
        </section>
    );
}

function DeletedPages({ tree }: { tree: PageTreeKey }) {
    const tDeleted = useTranslations('modules.pm.pages.deleted');
    const { data, error } = useDeletedPages(tree);
    const writes = usePageWrites();
    if (!data) return <p className="text-sm text-content-muted">{error ? tDeleted('failed') : tDeleted('loading')}</p>;
    if (data.pages.length === 0) return <p className="text-sm text-content-muted">{tDeleted('empty')}</p>;
    return (
        <ul className="space-y-px" aria-label={tDeleted('heading')}>
            {data.pages.map((page) => (
                <li key={page.id} className="flex flex-wrap items-center justify-between gap-tight border-t border-border-subtle py-2 first:border-t-0">
                    <span className="min-w-0 text-sm text-content-default">
                        {page.title}
                        <span className="ml-2 text-xs text-content-muted">{tDeleted('meta', { date: formatDate(page.deletedAt), count: page.groupSize })}</span>
                    </span>
                    <Button variant="ghost" size="sm" text={tDeleted('restore')} aria-label={tDeleted('restoreNamed', { title: page.title })} onClick={() => void writes.restore(page)} />
                </li>
            ))}
        </ul>
    );
}
