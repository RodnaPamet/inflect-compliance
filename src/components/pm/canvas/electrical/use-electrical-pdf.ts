'use client';

/**
 * An electrical design's documentation pack PDF in the browser (Islestone module
 * A34j; Islestone's file of the same name, sub-phase 4.6g, same licensor; its owner
 * decisions 408 and 417): the canvas's live PDF, whether it is stale and whether the
 * reader may ask for one, asked on the server, and the request.
 *
 * Read again on the page's `attachments` change notice (a PDF filed or checked),
 * every few seconds while its malware check runs, and every few seconds after a
 * request until another PDF has come, at most {@link PDF_WAIT_MS}; after that the
 * panel says that none was made.
 */
import { useCallback, useEffect, useState } from 'react';

import { useLiveRevalidate } from '@/components/pm/live/live-updates';
import { CHECKING_POLL_MS } from '@/components/pm/work-items/data/use-attachments';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { pmSend } from '@/lib/pm/data/api-client';
import type { ElectricalPackPdfData } from '@/lib/pm/electrical/types';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

const PAGE_KINDS = ['page'] as const;
/** How long the panel waits for a PDF it asked for. */
export const PDF_WAIT_MS = 3 * 60_000;

export const electricalPdfPath = (pageId: string): string => `/pm/pages/${encodeURIComponent(pageId)}/electrical-pdf`;

/** `preparing`: asked for and not here yet; `notMade`: asked for, and none came. */
export type ElectricalPdfPhase = 'idle' | 'preparing' | 'notMade';

export function useElectricalPdf(pageId: string) {
    const path = electricalPdfPath(pageId);
    const apiUrl = useTenantApiUrl();
    useLiveRevalidate(PAGE_KINDS, (notice) => (notice.kind === 'page' && notice.op === 'attachments' && notice.pageId === pageId ? [`${path}$`] : null));
    const { data, error, mutate } = useTenantSWR<ElectricalPackPdfData>(path, { shouldRetryOnError: false });
    // What was asked for: when, and the PDF that was there then. A new one is another file.
    const [asked, setAsked] = useState<{ at: number; before: string | null } | null>(null);
    const [now, setNow] = useState(0);
    const current = data?.pdf?.id ?? null;
    const phase: ElectricalPdfPhase = asked === null || current !== asked.before ? 'idle' : now - asked.at < PDF_WAIT_MS ? 'preparing' : 'notMade';
    const waiting = phase === 'preparing' || data?.pdf?.state === 'checking';
    useEffect(() => {
        if (!waiting) return;
        const timer = setInterval(() => {
            setNow(Date.now());
            void mutate();
        }, CHECKING_POLL_MS);
        return () => clearInterval(timer);
    }, [waiting, mutate]);

    const request = useCallback(async () => {
        await pmSend('POST', apiUrl(path));
        const at = Date.now();
        setNow(at);
        setAsked({ at, before: current });
        void mutate();
    }, [apiUrl, path, current, mutate]);

    return { data, error, phase, request, reread: mutate };
}
