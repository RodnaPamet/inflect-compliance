'use client';

/**
 * Attached files as a list (Islestone modules A31c and A32c; Islestone's
 * `AttachmentList.tsx`, sub-phases 4.4b and 4.4c, same licensor; its owner
 * decisions 458 to 462), shared by an item's Attachments, a page's, and the files
 * of a comment on either.
 *
 * A row names the file, its size, who attached it and when, and its state:
 * being checked, held (no byte of a held file is ever served), or available,
 * with its thumbnail, "Preview" for an image or a PDF, and "Download".
 * "Remove" shows only where the server said the reader may. Every byte comes
 * from the module's read routes (`useFileUrls`), same origin; a download is a redirect to a
 * short-lived link the page never sees. Uploads on their way are listed with
 * their progress and "Stop" (`UploadingRows`).
 */
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { useLocale, useTranslations } from 'next-intl';
import dynamic from 'next/dynamic';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { ProgressBar } from '@/components/ui/progress-bar';
import { formatBytes } from '@/lib/format-bytes';
import type { AttachmentData } from '@/lib/pm/files/attachments';

import { useFileUrls } from '../data/file-paths';
import type { UploadingFile } from '../data/use-uploads';

const AttachmentPreview = dynamic(() => import('./AttachmentPreview').then((m) => m.AttachmentPreview), { ssr: false });
const HeldFileActions = dynamic(() => import('./HeldFileActions').then((m) => m.HeldFileActions), { ssr: false });

const ROW = 'flex flex-wrap items-center gap-compact rounded-md border border-border-subtle p-2';

/** The extension in capitals for a file without a thumbnail ("PDF", "DOCX"), or nothing. */
export function extensionOf(fileName: string): string {
    const dot = fileName.lastIndexOf('.');
    return dot <= 0 ? '' : fileName.slice(dot + 1, dot + 6).toUpperCase();
}

export function AttachmentList({
    attachments,
    onRemove,
    onChanged,
    label,
}: {
    attachments: readonly AttachmentData[];
    onRemove: (attachment: AttachmentData) => void;
    /** A held file was allowed or is checked again: read the list again. */
    onChanged: () => void;
    /** The list's accessible name. */
    label: string;
}) {
    const tFiles = useTranslations('modules.pm.workItems');
    const locale = useLocale();
    const urls = useFileUrls();
    const [previewing, setPreviewing] = useState<AttachmentData | null>(null);
    if (attachments.length === 0) return null;
    return (
        <>
            <ul className="space-y-tight" aria-label={label}>
                {attachments.map((a) => (
                    <li key={a.id} className={ROW}>
                        <div className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded bg-bg-muted text-xs text-content-muted" aria-hidden="true">
                            {a.state === 'available' && a.thumbnail ? (
                                // eslint-disable-next-line @next/next/no-img-element -- a same-origin stream behind the session: next/image's optimiser would fetch it without one
                                <img src={urls.read(a.id, 'thumbnail')} alt="" className="size-10 object-cover" loading="lazy" />
                            ) : (
                                extensionOf(a.fileName)
                            )}
                        </div>
                        <div className="min-w-0 flex-1 basis-48">
                            <p className="truncate text-sm text-content-emphasis" title={a.fileName}>
                                {a.fileName}
                            </p>
                            <p className="text-xs text-content-muted">
                                {formatBytes(a.byteCount, locale)} · {a.generated ? tFiles('attachments.generated') : (a.createdBy.name ?? tFiles('detail.formerMember'))} · {formatDateTime(a.createdAt)}
                            </p>
                            {a.state === 'checking' && <p className="text-xs text-content-muted">{tFiles('attachments.checking')}</p>}
                            {a.state === 'quarantined' && <p className="text-xs text-content-error">{tFiles('attachments.heldQuarantined')}</p>}
                            {a.state === 'unchecked' && <p className="text-xs text-content-error">{tFiles('attachments.heldUnchecked')}</p>}
                            {a.allowed && <p className="text-xs text-content-muted">{tFiles('attachments.allowedNote')}</p>}
                        </div>
                        <div className="flex shrink-0 items-center gap-tight">
                            {a.state === 'available' && a.preview && (
                                <Button variant="ghost" size="sm" text={tFiles('attachments.preview')} aria-label={tFiles('attachments.previewNamed', { name: a.fileName })} onClick={() => setPreviewing(a)} />
                            )}
                            {a.state === 'available' && (
                                <a href={urls.read(a.id, 'download')} className={buttonVariants({ variant: 'ghost', size: 'sm' })} aria-label={tFiles('attachments.downloadNamed', { name: a.fileName })}>
                                    {tFiles('attachments.download')}
                                </a>
                            )}
                            {(a.recheckable || a.allowable) && <HeldFileActions attachment={a} onChanged={onChanged} />}
                            {a.removable && <Button variant="ghost" size="sm" text={tFiles('detail.remove')} aria-label={tFiles('attachments.removeNamed', { name: a.fileName })} onClick={() => onRemove(a)} />}
                        </div>
                    </li>
                ))}
            </ul>
            {previewing && <AttachmentPreview attachment={previewing} onClose={() => setPreviewing(null)} />}
        </>
    );
}

/** Uploads on their way, finished or refused, each with "Stop" or "Dismiss". */
export function UploadingRows({ files, onDismiss }: { files: readonly UploadingFile[]; onDismiss: (id: string) => void }) {
    const tUploads = useTranslations('modules.pm.workItems.attachments');
    const locale = useLocale();
    if (files.length === 0) return null;
    return (
        <ul className="space-y-tight" aria-label={tUploads('uploading')}>
            {files.map((f) => (
                <li key={f.id} className={ROW}>
                    <div className="min-w-0 flex-1 space-y-tight">
                        <p className="truncate text-sm text-content-emphasis" title={f.name}>
                            {f.name}
                        </p>
                        {f.status === 'uploading' && <ProgressBar size="sm" value={Math.round(f.progress * 100)} aria-label={tUploads('progressNamed', { name: f.name })} />}
                        {f.status === 'done' && <p className="text-xs text-content-muted">{tUploads('uploaded', { size: formatBytes(f.byteCount, locale) })}</p>}
                        {f.status === 'failed' && (
                            <p role="alert" className="text-xs text-content-error">
                                {f.error}
                            </p>
                        )}
                    </div>
                    <Button
                        variant="ghost"
                        size="sm"
                        text={f.status === 'uploading' ? tUploads('stop') : tUploads('dismiss')}
                        aria-label={f.status === 'uploading' ? tUploads('stopNamed', { name: f.name }) : tUploads('dismissNamed', { name: f.name })}
                        onClick={() => onDismiss(f.id)}
                    />
                </li>
            ))}
        </ul>
    );
}
