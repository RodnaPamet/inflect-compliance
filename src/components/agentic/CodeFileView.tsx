'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { useTenantApiUrl, useTenantHref } from '@/lib/tenant-context-provider';

/**
 * One file a code run left in `/work/out` (agent code execution, Step 5), as
 * the run page and the proposal review show it: an image inline when its name
 * claims a PNG, JPEG, GIF or WebP, and always a download link. The bytes come
 * from the file route, which serves an image inline only after checking its
 * signature and serves anything else as an attachment; an image whose bytes
 * disagree with its name fails to load, and the link is what is left.
 *
 * The file name is shown as React text, never as markup.
 */
export function CodeFileView({
    runId,
    artefactId,
    fileName,
    display,
    sizeLabel,
    showRunLink = false,
    action,
}: {
    runId: string;
    artefactId: string;
    fileName: string;
    display: 'IMAGE' | 'DOWNLOAD';
    /** The size, already worded by the caller; omitted when it does not know it. */
    sizeLabel?: string;
    /** Link to the run the file came from (the proposal review). */
    showRunLink?: boolean;
    /** An action beside the link, e.g. "Attach as evidence". */
    action?: React.ReactNode;
}) {
    const t = useTranslations('agents');
    const apiUrl = useTenantApiUrl();
    const href = useTenantHref();
    const [imageFailed, setImageFailed] = useState(false);
    const src = apiUrl(`/agent-runs/${encodeURIComponent(runId)}/code-files/${encodeURIComponent(artefactId)}`);

    return (
        <figure data-testid={`code-file-${artefactId}`} className="space-y-compact">
            {display === 'IMAGE' && !imageFailed ? (
                // A plain <img>: the bytes are a run's own file behind an
                // authenticated route, which the image optimiser cannot fetch.
                // eslint-disable-next-line @next/next/no-img-element
                <img
                    data-testid={`code-file-image-${artefactId}`}
                    src={src}
                    alt={t('runs.detail.code.imageAlt', { name: fileName })}
                    loading="lazy"
                    onError={() => setImageFailed(true)}
                    className="max-h-96 max-w-full rounded border border-border-subtle bg-bg-default"
                />
            ) : null}
            <figcaption className="flex flex-wrap items-center gap-tight text-sm">
                <a
                    data-testid={`code-file-download-${artefactId}`}
                    href={src}
                    download={fileName}
                    className="font-mono text-content-emphasis underline underline-offset-2"
                >
                    {fileName}
                </a>
                {sizeLabel ? <span className="text-content-muted">{sizeLabel}</span> : null}
                {showRunLink ? (
                    <Link
                        href={href(`/agents/runs/${encodeURIComponent(runId)}`)}
                        className="text-content-muted underline underline-offset-2"
                    >
                        {t('runs.detail.code.openRun')}
                    </Link>
                ) : null}
                {action}
            </figcaption>
        </figure>
    );
}
