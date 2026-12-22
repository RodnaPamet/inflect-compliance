'use client';

/**
 * A page as it was last stored, read-only (Islestone module A25; the module's
 * own): what a reader sees while the collaboration server cannot be reached,
 * from `GET /pm/pages/:id/content`, the validated projection of the last
 * store. It is drawn by the page schema's own extensions, so a link or a node
 * the schema refuses is refused here too. The live editor takes its place when
 * the connection is made (`PageBody.tsx`).
 */
import { EditorContent, useEditor } from '@tiptap/react';
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';

import { Card } from '@/components/ui/card';
import { ErrorState } from '@/components/ui/error-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Skeleton } from '@/components/ui/skeleton';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import type { StoredPageContentData } from '@/lib/pm/pages/types';

import { PAGE_PATHS } from '../use-pages';
import { drawableContent } from './drawable-content';
import { drawnPageExtensions } from './page-extensions';
import { ReferenceProvider } from './references';
import './page-text.css';

export default function StoredPageText({ pageId }: { pageId: string }) {
    const t = useTranslations('modules.pm.pages.editor');
    const tPages = useTranslations('modules.pm.pages');
    const { data, error, mutate } = useTenantSWR<StoredPageContentData>(PAGE_PATHS.content(pageId));
    const drawable = useMemo(() => (data?.content ? drawableContent(data.content) : null), [data?.content]);
    if (error && !data) return <ErrorState title={t('storedFailed')} onRetry={() => void mutate()} />;
    if (!data) return <Skeleton className="h-64 w-full" />;
    // Something was stored that cannot be shown: never told as an empty page.
    if (!data.content && data.contentUpdatedAt) return <ErrorState title={t('storedFailed')} onRetry={() => void mutate()} />;
    if (!drawable) return <p className="text-sm text-content-muted">{tPages('noContent')}</p>;
    return <Shown key={data.contentUpdatedAt ?? ''} pageId={pageId} content={drawable.content} leftOut={drawable.leftOut} label={t('storedAria')} />;
}

function Shown({ pageId, content, leftOut, label }: { pageId: string; content: Record<string, unknown>; leftOut: boolean; label: string }) {
    const t = useTranslations('modules.pm.pages.editor');
    const extensions = useMemo(() => drawnPageExtensions(), []);
    const editor = useEditor({
        extensions,
        content,
        editable: false,
        immediatelyRender: false,
        editorProps: { attributes: { class: 'pm-page-text', role: 'document', 'aria-label': label } },
    });
    return (
        <Card elevation="inset" density="none">
            {leftOut && <InlineNotice variant="warning">{t('leftOut')}</InlineNotice>}
            <ReferenceProvider editor={editor} pageId={pageId}>
                <EditorContent editor={editor} />
            </ReferenceProvider>
        </Card>
    );
}
