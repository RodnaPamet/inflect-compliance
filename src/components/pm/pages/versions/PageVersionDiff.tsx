'use client';

/**
 * What changed between two of a PM page's versions (Islestone module A27b;
 * Islestone's `PageVersionDiff.tsx`, sub-phase 4.1e, same licensor, itself
 * written from this repository's `VersionDiff`; its owner decision 350): a line
 * diff of the Markdown the server wrote for this reader. Each side is read on
 * demand, and "Current" is a side like any version. The policies' `VersionDiff`
 * takes every version's text at once, so only its chunk is shared. A canvas's
 * two versions are compared by their shapes instead (A30b, `CanvasVersionView.tsx`).
 *
 * Loaded on demand by the versions page (`next/dynamic`), so jsdiff is in no
 * first load.
 */
import { diffLines } from 'diff';
import { useTranslations } from 'next-intl';
import dynamic from 'next/dynamic';
import { useMemo } from 'react';

import { Card } from '@/components/ui/card';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { Skeleton } from '@/components/ui/skeleton';
import { DiffChunk } from '@/components/ui/VersionDiff';
import type { CanvasPageKind } from '@/lib/pm/canvas/kind';

import { pageRefusal } from '../use-pages';
import { usePageVersionContent } from './use-page-versions';

const CanvasVersionChanges = dynamic(() => import('../../canvas/CanvasVersionView').then((m) => m.CanvasVersionChanges), { ssr: false, loading: () => <Skeleton className="m-default h-64" /> });

export interface ComparedVersions {
    fromId: string;
    toId: string;
}

export default function PageVersionDiff({
    pageId,
    canvasKind,
    options,
    fromId,
    toId,
    onChange,
}: ComparedVersions & {
    pageId: string;
    canvasKind: CanvasPageKind | null;
    /** Newest first; "Current" leads when the page has stored content. */
    options: ComboboxOption[];
    onChange: (next: ComparedVersions) => void;
}) {
    const t = useTranslations('modules.pm.pages.versions.compare');
    const from = usePageVersionContent(pageId, fromId);
    const to = usePageVersionContent(pageId, toId);
    const labelOf = (id: string) => String(options.find((o) => o.value === id)?.label ?? '');
    const failed = from.error ?? to.error;
    const canvases = from.data?.canvas && to.data?.canvas ? { base: from.data.canvas.records, next: to.data.canvas.records } : null;
    const chunks = useMemo(() => (from.data && to.data && !to.data.canvas ? diffLines(from.data.markdown, to.data.markdown) : null), [from.data, to.data]);

    const side = (id: string, label: string, value: string, pick: (id: string) => void) => (
        <div className="flex min-w-48 items-center gap-tight">
            <span className="text-xs text-content-muted">{label}</span>
            <Combobox
                id={id}
                buttonProps={{ 'aria-label': `${label}: ${labelOf(value)}` }}
                selected={options.find((o) => o.value === value) ?? null}
                setSelected={(o) => o && pick(o.value)}
                options={options}
                caret
            />
        </div>
    );

    return (
        <Card elevation="inset" density="none" data-testid="version-diff">
            <div className="flex flex-wrap items-center gap-compact border-b border-border-subtle px-default py-tight">
                {side('pm-version-diff-from', t('from'), fromId, (id) => onChange({ fromId: id, toId }))}
                {side('pm-version-diff-to', t('to'), toId, (id) => onChange({ fromId, toId: id }))}
            </div>
            {fromId === toId ? (
                <p className="p-default text-sm text-content-muted">{t('pickTwo')}</p>
            ) : failed ? (
                <p role="alert" className="p-default text-sm text-content-error">
                    {pageRefusal(failed, t('failed'))}
                </p>
            ) : canvases ? (
                <CanvasVersionChanges pageId={pageId} canvasKind={canvasKind} {...canvases} toLabel={labelOf(toId)} none={t('noChanges', { from: labelOf(fromId), to: labelOf(toId) })} />
            ) : chunks === null ? (
                <div className="p-default" aria-busy="true">
                    <Skeleton className="h-16 w-full" />
                </div>
            ) : chunks.every((c) => !c.added && !c.removed) ? (
                <p className="p-default text-sm text-content-muted">{t('noChanges', { from: labelOf(fromId), to: labelOf(toId) })}</p>
            ) : (
                <pre
                    role="region"
                    tabIndex={0}
                    aria-label={t('bodyLabel', { from: labelOf(fromId), to: labelOf(toId) })}
                    className="m-0 overflow-x-auto whitespace-pre-wrap p-default font-mono text-xs leading-relaxed"
                    data-testid="version-diff-body"
                >
                    {chunks.map((chunk, i) => (
                        <DiffChunk key={i} chunk={chunk} />
                    ))}
                </pre>
            )}
        </Card>
    );
}
