'use client';

/**
 * The files among a module's records, for the workspace's owner to take away one by
 * one (Islestone module 8.1b). The records name the files and do not hold them, and the
 * module's own pages may be closed. So the owner's export hands out the bytes itself,
 * for as long as it is open: each row here is a link to `?file=<id>` of the export's
 * route. The list is read a page at a time, from the kind whose rows are the files.
 */
import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { InlineNotice } from '@/components/ui/inline-notice';
import { apiRefusalMessage } from '@/lib/api-error';
import { formatBytes } from '@/lib/format-bytes';

import { readExportFilesPage, type NamedExportFile } from './module-export-file';

export function ModuleExportFiles({ exportUrl, filesKind, moduleName }: { readonly exportUrl: string; readonly filesKind: string; readonly moduleName: string }) {
    const t = useTranslations('admin.modules.records');
    const locale = useLocale();
    const [files, setFiles] = useState<readonly NamedExportFile[]>([]);
    /** The cursor of the page to read; `undefined` when there is none left. */
    const [next, setNext] = useState<string | null | undefined>(null);
    const [reading, setReading] = useState(true);
    const [failed, setFailed] = useState<string | null>(null);
    /** Raised to read the page `next` names. */
    const [asked, setAsked] = useState(0);

    useEffect(() => {
        let current = true;
        const cursor = next;
        if (cursor === undefined) return;
        void readExportFilesPage(() => fetch(`${exportUrl}?kind=${encodeURIComponent(filesKind)}${cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`}`)).then((page) => {
            if (!current) return;
            setReading(false);
            if (!page.ok) return setFailed(apiRefusalMessage(page.body, t('filesFailed')));
            setFiles((before) => [...before, ...page.files]);
            setNext(page.nextCursor ?? undefined);
        });
        return () => {
            current = false;
        };
        // One page each time it is asked for; `next` is what that page is, not a reason to read it.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [asked]);

    function readNext() {
        setReading(true);
        setFailed(null);
        setAsked((n) => n + 1);
    }

    return (
        <div className="space-y-tight" data-testid="module-export-files">
            <p className="text-sm text-content-muted">{t('filesIntro')}</p>
            {files.length > 0 && (
                <ul className="space-y-tight" aria-label={t('filesLabel', { module: moduleName })}>
                    {files.map((f) => (
                        <li key={f.id} className="flex flex-wrap items-center gap-tight">
                            <span className="min-w-0 flex-1 basis-48">
                                <span className="block break-words text-sm text-content-emphasis">{f.fileName}</span>
                                <span className="block text-xs text-content-muted">
                                    {formatBytes(f.byteCount, locale)}
                                    {f.state !== 'READY' && ` · ${t(f.state === 'HELD' ? 'filesHeld' : 'filesChecking')}`}
                                </span>
                            </span>
                            {f.state === 'READY' && (
                                <a
                                    href={`${exportUrl}?file=${encodeURIComponent(f.id)}`}
                                    className={buttonVariants({ variant: 'ghost', size: 'sm' })}
                                    aria-label={t('filesDownloadNamed', { name: f.fileName })}
                                >
                                    {t('download')}
                                </a>
                            )}
                        </li>
                    ))}
                </ul>
            )}
            {!reading && failed === null && files.length === 0 && next === undefined && <p className="text-sm text-content-muted">{t('filesNone')}</p>}
            {reading && (
                <p className="text-sm text-content-muted" role="status">
                    {t('filesReading')}
                </p>
            )}
            {failed !== null && (
                <InlineNotice variant="error" title={t('filesFailedHeading')}>
                    {failed}
                </InlineNotice>
            )}
            {!reading && next !== undefined && (
                <Button variant="secondary" size="sm" onClick={readNext}>
                    {failed === null ? t('filesMore') : t('retry')}
                </Button>
            )}
        </div>
    );
}
