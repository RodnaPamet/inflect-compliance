'use client';

/**
 * A canvas's version, drawn (Islestone module A30b; Islestone's
 * `components/canvas/CanvasVersionView.tsx`, sub-phase 4.2d, same licensor; its
 * owner decision 395):
 *
 *   - `CanvasVersionPreview`: the version's validated records in a document of
 *     this tab, drawn by the editor's read-only `preview` with no provider, so
 *     nothing is connected, sent or stored.
 *   - `CanvasVersionChanges`: the newer of two versions drawn with an outline
 *     round each shape it added, moved or changed (`computeCanvasDiff`), and
 *     beside it every change in words (`CanvasDiffList.tsx`), a removed shape's
 *     too.
 *
 * Both are loaded on demand by the Versions screen, the first by an electrical
 * design's print view too (A34g), and an item's card is what this reader may see
 * of it now, never what it was.
 */
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';
import * as Y from 'yjs';

import { useTheme } from '@/components/theme/ThemeProvider';
import { computeCanvasDiff, hasCanvasChanges, type DiffClass } from '@/lib/pm/canvas/diff';
import { canvasKindOf, type CanvasPageKind } from '@/lib/pm/canvas/kind';
import { CANVAS_RECORDS_MAP, type CanvasRecord } from '@/lib/pm/canvas/schema';
import { useTenantContext } from '@/lib/tenant-context-provider';

import { CanvasDiffList } from './CanvasDiffList';
import { CanvasFrame } from './CanvasFrame';

const ignoreStatus = () => undefined;

export function CanvasVersionPreview({
    pageId,
    canvasKind,
    records,
    label,
    overlay,
    theme,
    height = 'h-[55vh] min-h-[20rem]',
    exportable = false,
}: {
    pageId: string;
    canvasKind: CanvasPageKind | null;
    records: readonly CanvasRecord[];
    /** The region's name: which version this is. */
    label: string;
    overlay?: ReadonlyMap<string, DiffClass>;
    /** The product's theme unless given: paper is light (A34g). */
    theme?: 'light' | 'dark';
    /** The frame's height, as classes. */
    height?: string;
    /** "Export" above the drawing. */
    exportable?: boolean;
}) {
    const tPreview = useTranslations('modules.pm.pages.versions.canvas');
    const { theme: ofProduct } = useTheme();
    const { userId } = useTenantContext();
    // A document for each set of records, and an editor for each document: a version is never merged into the last.
    const doc = useMemo(() => {
        const version = new Y.Doc();
        const map = version.getMap<unknown>(CANVAS_RECORDS_MAP);
        version.transact(() => records.forEach((record) => map.set(record.id, record)));
        return version;
    }, [records]);
    return (
        <CanvasFrame
            key={doc.guid}
            label={label}
            height={height}
            fallback={<p className="text-sm text-content-muted">{tPreview('previewFailed')}</p>}
            pageId={pageId}
            kind={canvasKindOf(canvasKind)}
            theme={theme ?? ofProduct}
            doc={doc}
            provider={null}
            userId={userId}
            editable={false}
            variant="preview"
            overlay={overlay}
            exportable={exportable}
            onStatus={ignoreStatus}
        />
    );
}

export function CanvasVersionChanges({ pageId, canvasKind, base, next, toLabel, none }: { pageId: string; canvasKind: CanvasPageKind | null; base: readonly CanvasRecord[]; next: readonly CanvasRecord[]; toLabel: string; none: string }) {
    const t = useTranslations('modules.pm.pages.versions.canvas');
    const diff = useMemo(() => computeCanvasDiff(base, next), [base, next]);
    if (!hasCanvasChanges(diff)) return <p className="p-default text-sm text-content-muted">{none}</p>;
    return (
        <div className="grid gap-default p-default lg:grid-cols-[1fr_minmax(16rem,22rem)]">
            <CanvasVersionPreview pageId={pageId} canvasKind={canvasKind} records={next} label={t('compareDrawing', { version: toLabel })} overlay={diff.shapes} />
            <CanvasDiffList diff={diff} base={base} next={next} />
        </div>
    );
}
