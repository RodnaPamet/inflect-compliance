'use client';

/**
 * What changed between two versions of a canvas, in words (Islestone module
 * A30b; Islestone's `components/canvas/CanvasDiffOverlay.tsx`, sub-phase 4.2d,
 * same licensor, itself adapted from this repository's
 * `components/processes/CanvasDiffOverlay.tsx`; its owner decision 395): how
 * many shapes and connector ends of each class, in the colours of the outlines
 * drawn on the newer version, and one line for each. A removed shape is not
 * drawn, so this list is where it is told. The list is the record; the drawing
 * is a picture of it.
 */
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';

import { useWorkItemRefs } from '@/components/pm/pages/editor/use-page-references';
import { canvasDiffRows, type CanvasDiff, type CanvasDiffRow } from '@/lib/pm/canvas/diff';
import type { CanvasRecord } from '@/lib/pm/canvas/schema';
import { Heading } from '@inflect/ui/components/ui/typography';

const TONE: Record<CanvasDiffRow['cls'], string> = {
    added: 'text-content-success',
    removed: 'text-content-error',
    moved: 'text-content-info',
    modified: 'text-content-warning',
};

export function CanvasDiffList({ diff, base, next }: { diff: CanvasDiff; base: readonly CanvasRecord[]; next: readonly CanvasRecord[] }) {
    const t = useTranslations('modules.pm.pages.versions.canvas');
    const tRefs = useTranslations('modules.pm.pages.editor.refs');
    const rows = useMemo(() => canvasDiffRows(diff, base, next), [diff, base, next]);
    const refs = useWorkItemRefs(useMemo(() => [...new Set(rows.flatMap((r) => r.workItemId ?? []))], [rows]));
    const { shapesAdded, shapesRemoved, shapesMoved, shapesModified, bindingsAdded, bindingsRemoved, bindingsModified } = diff.summary;
    const counts = [
        ['added', shapesAdded + bindingsAdded],
        ['removed', shapesRemoved + bindingsRemoved],
        ['moved', shapesMoved],
        ['modified', shapesModified + bindingsModified],
    ] as const;
    /** An item's shape says the item as this reader may see it. */
    const words = ({ workItemId, text }: CanvasDiffRow) => {
        if (workItemId === null) return text;
        const ref = refs.get(workItemId);
        return ref?.access === 'read' ? `${ref.key} ${ref.title}` : ref ? tRefs('noAccess') : '';
    };
    return (
        <div className="space-y-default" data-testid="pm-canvas-diff">
            <ul aria-label={t('legend')} className="flex flex-wrap gap-tight text-xs">
                {counts.map(([cls, count]) => (
                    <li key={cls} className={`inline-flex items-center gap-tight rounded-md border border-border-subtle px-2 py-1 ${TONE[cls]}`}>
                        <span aria-hidden="true" className="h-2 w-2 rounded-full bg-current" />
                        {t(`count.${cls}`, { count })}
                    </li>
                ))}
            </ul>
            <Heading level={3}>{t('changes')}</Heading>
            <ul className="max-h-80 space-y-tight overflow-auto text-sm" tabIndex={0} aria-label={t('changes')}>
                {rows.map((row) => (
                    <li key={row.id} className="flex flex-wrap gap-tight" data-diff={row.cls}>
                        <span className={`font-medium ${TONE[row.cls]}`}>{t(`change.${row.cls}`)}</span>
                        <span className="text-content-muted">{t(`kind.${row.kind}`)}</span>
                        <span className="min-w-0 break-words text-content-default">{words(row)}</span>
                    </li>
                ))}
            </ul>
        </div>
    );
}
