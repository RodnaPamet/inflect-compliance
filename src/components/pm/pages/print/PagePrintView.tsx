'use client';

/**
 * A PM page to print (Islestone module A27c; Islestone's
 * `(print)/pages/[pageId]/print` page and `PrintPageButton`, sub-phase 4.1e,
 * same licensor; its owner decision 365): the title, when it was last saved and
 * the stored text with every toggle open, which the browser prints or saves as
 * PDF. As the module's other text it is drawn by the schema's own extensions,
 * so a reference reads as this reader may see it now.
 *
 * It lives under the app's shell, as the Statement of Applicability's print
 * view does: the shell's chrome is `no-print`. Always in the light theme, since
 * paper is.
 */
import { useTranslations } from 'next-intl';
import dynamic from 'next/dynamic';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { isBlankDocument, type PagePrintData } from '@/lib/pm/pages/types';
import { Heading } from '@inflect/ui/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';

const DrawnPage = dynamic(() => import('../editor/DrawnPage'), { ssr: false, loading: () => <Skeleton className="h-64 w-full" /> });

export function PagePrintView({ page }: { page: PagePrintData }) {
    const t = useTranslations('modules.pm.pages.print');
    return (
        <div data-theme="light" className="pm-page-print mx-auto w-full max-w-3xl space-y-default bg-bg-default px-default py-default text-content-default print:max-w-none print:p-0">
            <header className="space-y-tight border-b border-border-subtle pb-default">
                <div className="flex flex-wrap items-start justify-between gap-default">
                    <Heading level={1}>{page.title}</Heading>
                    <Button variant="secondary" text={t('print')} className="no-print" onClick={() => window.print()} />
                </div>
                {page.contentUpdatedAt && <p className="text-xs text-content-muted">{t('storedAt', { when: formatDateTime(page.contentUpdatedAt) })}</p>}
            </header>
            {isBlankDocument(page.content) ? (
                <p className="text-sm text-content-muted">{t('empty')}</p>
            ) : (
                <DrawnPage pageId={page.id} content={page.content!} label={page.title} openToggles />
            )}
        </div>
    );
}
