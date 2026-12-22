'use client';

/**
 * A PDF's first pages, drawn in the browser (Islestone module A31c; Islestone's
 * `PdfPages.tsx`, sub-phase 4.4b, same licensor; its owner decision 461). The
 * only importer of `pdfjs-dist`, itself in its own chunk
 * (`tests/guards/pm-attachments-client-seam.test.ts`).
 *
 *   - The document comes from the read route's `?as=preview` and the worker from
 *     this app's own origin, so the page's policy admits nothing new.
 *   - This version has no eval path, and no annotation layer is drawn: no
 *     script, no form, no link to click.
 *   - No standard fonts, character maps or wasm decoders are served: a PDF that
 *     needs them is drawn with the browser's own or fails, and a failure offers
 *     the download.
 *   - At most {@link PDF_PREVIEW_PAGES} pages, each at most 1,600 CSS pixels wide.
 */
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';

import { PDF_WORKER_SRC } from '@/lib/pm/files/pdf-assets';

/** The pages a preview draws; the rest are the download's. */
export const PDF_PREVIEW_PAGES = 5;

const MAX_WIDTH_PX = 1_600;

export function PdfPages({ url, name, onFail }: { url: string; name: string; onFail: () => void }) {
    const tPdf = useTranslations('modules.pm.workItems.attachments');
    const host = useRef<HTMLDivElement>(null);
    const [total, setTotal] = useState<number | null>(null);
    // What the drawing calls: the latest render's, so a new translator or handler does not draw it again.
    const latest = useRef({ tPdf, onFail });
    useEffect(() => {
        latest.current = { tPdf, onFail };
    });

    useEffect(() => {
        let cancelled = false;
        let destroy: (() => Promise<void>) | undefined;
        const draw = async () => {
            const pdfjs = await import('pdfjs-dist');
            pdfjs.GlobalWorkerOptions.workerSrc = PDF_WORKER_SRC;
            if (cancelled) return;
            const task = pdfjs.getDocument({ url, enableXfa: false, disableAutoFetch: true });
            destroy = () => task.destroy();
            const doc = await task.promise;
            const box = host.current;
            if (cancelled || !box) return;
            box.replaceChildren();
            for (let n = 1; n <= Math.min(doc.numPages, PDF_PREVIEW_PAGES); n++) {
                const page = await doc.getPage(n);
                if (cancelled) return;
                const width = Math.min(box.clientWidth || 800, MAX_WIDTH_PX);
                const viewport = page.getViewport({ scale: Math.max(0.1, width / page.getViewport({ scale: 1 }).width) * (window.devicePixelRatio || 1) });
                const canvas = document.createElement('canvas');
                canvas.width = Math.floor(viewport.width);
                canvas.height = Math.floor(viewport.height);
                canvas.className = 'mb-2 w-full border border-border-subtle';
                canvas.setAttribute('role', 'img');
                canvas.setAttribute('aria-label', latest.current.tPdf('pdfPage', { page: n, total: doc.numPages, name }));
                box.appendChild(canvas);
                await page.render({ canvas, viewport }).promise;
            }
            if (!cancelled) setTotal(doc.numPages);
        };
        draw().catch(() => {
            if (!cancelled) latest.current.onFail();
        });
        return () => {
            cancelled = true;
            void destroy?.();
        };
    }, [url, name]);

    return (
        <div>
            {total === null && <p className="text-sm text-content-muted">{tPdf('previewLoading')}</p>}
            {/* Focusable, so the pages scroll from the keyboard. */}
            <div ref={host} role="region" aria-label={name} tabIndex={0} className="max-h-[70vh] overflow-auto" />
            {total !== null && total > PDF_PREVIEW_PAGES && <p className="mt-2 text-xs text-content-muted">{tPdf('pdfMorePages', { shown: PDF_PREVIEW_PAGES, total })}</p>}
        </div>
    );
}
