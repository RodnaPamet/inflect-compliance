'use client';

/**
 * An electrical design's drawing on its print view (Islestone module A34g;
 * Islestone's `ElectricalPrintDrawing.tsx` and `ElectricalPrintCanvas.tsx`,
 * sub-phase 4.6d, same licensor; its owner decision 408): the stored records
 * drawn read-only by the Versions screen's own preview, so nothing is connected,
 * sent or stored, and tldraw is loaded on demand through its one door.
 *
 * The frame has one size, on screen and on paper: the room the app's A4 landscape
 * page leaves between its margins (`globals.css`). tldraw fits the drawing to the
 * frame it finds when it is drawn, and a printed page is laid out without running
 * a script again, so a frame that changed its size for the printer would be cut
 * off. A narrower screen scrolls it sideways. Always in the light theme, as paper
 * is; tldraw's watermark stands on the drawing and is printed with it.
 */
import dynamic from 'next/dynamic';

import { Skeleton } from '@/components/ui/skeleton';
import type { CanvasRecord } from '@/lib/pm/canvas/schema';

const CanvasVersionPreview = dynamic(() => import('../CanvasVersionView').then((m) => m.CanvasVersionPreview), { ssr: false, loading: () => <Skeleton className="h-[160mm] w-full" /> });

export function ElectricalPrintDrawing({ pageId, records, label }: { pageId: string; records: readonly CanvasRecord[]; label: string }) {
    return (
        <div className="overflow-x-auto print:overflow-visible">
            <div className="w-[272mm] print:break-inside-avoid">
                <CanvasVersionPreview pageId={pageId} canvasKind="ELECTRICAL_DESIGN" records={records} label={label} theme="light" height="h-[160mm]" />
            </div>
        </div>
    );
}
