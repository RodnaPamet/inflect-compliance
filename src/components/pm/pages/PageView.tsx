'use client';

/**
 * A PM page's own view (Islestone module A24; Islestone's
 * `components/pages/PageView.tsx`, sub-phase 4.1a, same licensor): the
 * breadcrumb (its tree, then its ancestors), the header with its title and,
 * where the server offered them, "New subpage", "Rename", "Move…" and "Delete"
 * (through the undo toast), its body and the page's subpages. The body is the
 * collaborative editor (A25; `./editor/PageBodySlot.tsx`). Whoever may read
 * the page may watch it (A26c). Its comments follow its subpages (A26d,
 * `./comments/PageCommentsPanel.tsx`) and meet the editor through one bridge.
 * Every reader has its versions (A27b), its Markdown file and its print view
 * (A27c); the last two are recorded as exports, so nothing prefetches them.
 * Beside the title stand the other people who have it open (A28c).
 * Its files stand between its subpages and its comments, where the deployment
 * opened attachments (A32c, `./attachments/PageAttachmentsPanel.tsx`).
 * A canvas (A29b) is a page with another body, and its comments are on the
 * whole of it.
 * A page that anyone with an address can read says so beside its title, and
 * whoever may make or end such a link does it here (8.4e). A guest of the project reads
 * the page as it was last stored, comments on it, and is offered none of the rest (8.4g).
 */
import type { HocuspocusProvider } from '@hocuspocus/provider';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import dynamic from 'next/dynamic';
import { useMemo, useState } from 'react';

import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { OverflowAction } from '@/components/layout/PageActions';
import { useIsGuest } from '@/components/guest/guest-view';
import Link from '@/components/pm/links';
import { PrivateMark } from '@/components/pm/projects/access/PrivateMark';
import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import type { CanvasPageItems } from '@/lib/pm/canvas/work-items';
import type { PageData, PageDetail, PageTreeOption } from '@/lib/pm/pages/types';
import type { PublicLinkState } from '@/lib/pm/public-links/types';
import { useTenantApiUrl, useTenantHref } from '@/lib/tenant-context-provider';
import { Heading } from '@inflect/ui/components/ui/typography';

import { LazyPageHereNow } from '../presence/lazy-here-now';
import { usePublicLink } from '../public-links/use-public-link';
import type { CommentBridgeSlot } from './comments/comment-bridge';
import { PageBodySlot } from './editor/PageBodySlot';
import { MovePageDialog } from './MovePageDialog';
import { PageTitleDialog, type PageTitleDialogTarget } from './PageTitleDialog';
import { PageTreeList } from './PageTree';
import { treeKeyOf } from './PageTreeView';
import { PAGE_PATHS, usePage, usePageWrites } from './use-pages';

const PageAttachmentsPanel = dynamic(() => import('./attachments/PageAttachmentsPanel').then((m) => m.PageAttachmentsPanel), { ssr: false });
const PageCommentsPanel = dynamic(() => import('./comments/PageCommentsPanel'), { ssr: false });
const PublicLinkDialog = dynamic(() => import('../public-links/PublicLinkDialog'), { ssr: false });
const PageWatchButton = dynamic(() => import('./PageWatchButton').then((m) => m.PageWatchButton), { ssr: false });

export function PageView({
    initialDetail,
    trees,
    canvas,
    publicLink = null,
    back,
}: {
    initialDetail: PageDetail;
    trees: readonly PageTreeOption[];
    /** What a canvas offers with work items (A30a). */
    canvas?: CanvasPageItems;
    /** Its public link and whether the reader may make one (8.4e); null where there is nothing to say of one. */
    publicLink?: PublicLinkState | null;
    /** The page's back affordance: where the reader came from, else its tree. */
    back?: { smart: true };
}) {
    const t = useTranslations('modules.pm.pages');
    const router = useRouter();
    const guest = useIsGuest();
    const tenantHref = useTenantHref();
    const apiUrl = useTenantApiUrl();
    const { data } = usePage(initialDetail.page.id, initialDetail);
    const detail = data ?? initialDetail;
    const { page, scope, affordances } = detail;
    const writes = usePageWrites();
    const [titleTarget, setTitleTarget] = useState<PageTitleDialogTarget | null>(null);
    const [moving, setMoving] = useState<PageData | null>(null);
    // One slot a page; whichever of the editor and the panel loads first puts the bridge in it.
    const [comments] = useState<CommentBridgeSlot>(() => ({}));
    // The page's own connection while it is open, whose awareness says who is here (A28c).
    const [connection, setConnection] = useState<HocuspocusProvider | null>(null);
    const share = usePublicLink({ pageId: page.id }, publicLink);
    const [sharing, setSharing] = useState(false);
    const tree = treeKeyOf(scope);
    const treeHref = scope.kind === 'project' ? tenantHref(`/pm/projects/${encodeURIComponent(scope.keyPrefix)}/pages`) : tenantHref('/pm/pages');

    const versionsHref = tenantHref(`/pm/pages/${encodeURIComponent(page.id)}/versions`);
    const exportHref = apiUrl(PAGE_PATHS.export(page.id));
    const printHref = tenantHref(`/pm/pages/${encodeURIComponent(page.id)}/print`);

    const breadcrumbs = useMemo(
        () => [
            { label: scope.kind === 'project' ? t('projectTitle', { project: scope.name }) : t('workspaceTitle'), href: treeHref },
            ...detail.ancestors.map((a) => ({ label: a.title, href: tenantHref(`/pm/pages/${encodeURIComponent(a.id)}`) })),
            { label: page.title },
        ],
        [detail.ancestors, page.title, scope, t, tenantHref, treeHref],
    );

    return (
        <EntityDetailLayout
            back={back}
            breadcrumbs={breadcrumbs}
            title={page.title}
            meta={
                (scope.kind === 'project' && (scope.archived || scope.isPrivate)) || connection || share.link ? (
                    <span className="flex flex-wrap items-center gap-tight">
                        {scope.kind === 'project' && scope.isPrivate && <PrivateMark />}
                        {scope.kind === 'project' && scope.archived && <span className="text-xs text-content-muted">{t('archived')}</span>}
                        {share.link && <span className="text-xs text-content-warning">{share.label}</span>}
                        {connection && <LazyPageHereNow provider={connection} />}
                    </span>
                ) : undefined
            }
            actions={
                // A phone keeps watching, a new subpage and deleting; the rest are in its "⋯" menu.
                <>
                    {!guest && <PageWatchButton pageId={page.id} />}
                    {affordances.create && detail.subpageFits && (
                        <Button variant="secondary" text={t('tree.newSubpage')} onClick={() => setTitleTarget({ mode: 'create', tree, parentId: page.id })} />
                    )}
                    {affordances.edit && (
                        <>
                            <OverflowAction label={t('tree.rename')} onSelect={() => setTitleTarget({ mode: 'rename', page })}>
                                <Button variant="secondary" text={t('tree.rename')} onClick={() => setTitleTarget({ mode: 'rename', page })} />
                            </OverflowAction>
                            <OverflowAction label={t('tree.move')} onSelect={() => setMoving(page)}>
                                <Button variant="secondary" text={t('tree.move')} onClick={() => setMoving(page)} />
                            </OverflowAction>
                        </>
                    )}
                    {share.shown && (
                        <OverflowAction label={share.action} onSelect={() => setSharing(true)}>
                            <Button variant="secondary" text={share.action} aria-haspopup="dialog" onClick={() => setSharing(true)} />
                        </OverflowAction>
                    )}
                    {!guest && (
                        <>
                            <OverflowAction label={t('versions.heading')} href={versionsHref}>
                                <Link href={versionsHref} prefetch={false} className={buttonVariants({ variant: 'secondary' })}>
                                    {t('versions.heading')}
                                </Link>
                            </OverflowAction>
                            <OverflowAction label={t('exportMarkdown')} onSelect={() => window.location.assign(exportHref)}>
                                <a href={exportHref} download className={buttonVariants({ variant: 'secondary' })}>
                                    {t('exportMarkdown')}
                                </a>
                            </OverflowAction>
                            <OverflowAction label={t('print.print')} onSelect={() => window.open(printHref, '_blank', 'noopener')}>
                                <a href={printHref} target="_blank" rel="noopener noreferrer" className={buttonVariants({ variant: 'secondary' })}>
                                    {t('print.print')}
                                    <span className="sr-only"> {t('print.opensInNewTab')}</span>
                                </a>
                            </OverflowAction>
                        </>
                    )}
                    {affordances.delete && <Button variant="secondary" text={t('tree.delete')} onClick={() => writes.remove(page, () => router.push(treeHref))} />}
                </>
            }
        >
            <section aria-labelledby="pm-page-body-heading" className="space-y-default">
                <Heading level={2} id="pm-page-body-heading" className="sr-only">
                    {t('bodyHeading')}
                </Heading>
                <PageBodySlot pageId={page.id} projectId={page.projectId} kind={page.kind} canvasKind={page.canvasKind} comments={comments} files={detail.files === true} canvas={canvas} onProvider={setConnection} />
            </section>
            <section aria-labelledby="pm-page-subpages-heading" className="space-y-default">
                <Heading level={2} id="pm-page-subpages-heading">
                    {t('subpagesHeading')}
                </Heading>
                {detail.children.pages.length === 0 ? (
                    <p className="text-sm text-content-muted">{t('noSubpages')}</p>
                ) : (
                    <PageTreeList
                        tree={tree}
                        parentId={page.id}
                        level={detail.level}
                        affordances={affordances}
                        fallback={detail.children}
                        label={t('tree.subpagesOf', { title: page.title })}
                        actions={{
                            onNewSubpage: (parent) => setTitleTarget({ mode: 'create', tree, parentId: parent.id }),
                            onRename: (p) => setTitleTarget({ mode: 'rename', page: p }),
                            onMove: setMoving,
                        }}
                    />
                )}
            </section>
            {detail.files && <PageAttachmentsPanel key={`files-${page.id}`} pageId={page.id} />}
            <section aria-labelledby="pm-page-comments-heading" className="space-y-default">
                <Heading level={2} id="pm-page-comments-heading">
                    {t('comments.heading')}
                </Heading>
                <PageCommentsPanel key={page.id} pageId={page.id} projectId={page.projectId} bridge={page.kind === 'CANVAS' ? null : comments} files={detail.files === true} />
            </section>
            <PageTitleDialog target={titleTarget} onClose={() => setTitleTarget(null)} />
            {sharing && <PublicLinkDialog of="page" name={page.title} control={share} onClose={() => setSharing(false)} />}
            <MovePageDialog page={moving} trees={trees} onClose={() => setMoving(null)} />
        </EntityDetailLayout>
    );
}
