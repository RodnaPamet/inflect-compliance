'use client';

/**
 * "Tidy up" and "Export" above a canvas (Islestone module A30c; Islestone's
 * `components/canvas/CanvasTools.tsx`, sub-phase 4.2d, same licensor; its owner
 * decisions 381 and 384):
 *
 *   - "Tidy up", left to right or top to bottom: the selection when it holds two
 *     shapes or more, else the whole canvas. Offered where the server said so,
 *     and only while the canvas takes this person's edits.
 *   - "Export", PNG or SVG, light or dark: the selection when there is one, else
 *     the whole canvas. Every reader's.
 *
 * Each is a menu that says first what it acts on. The editor does the work
 * (`src/lib/pm/canvas/tidy-up.ts`, `export.ts`, loaded when asked).
 */
import { useTranslations } from 'next-intl';
import { useId, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Popover } from '@/components/ui/popover';
import type { CanvasDrawingExport } from '@/lib/pm/canvas/export-record';
import type { TidyDirection } from '@/lib/pm/canvas/tidy-up';
import type { CanvasAffordances } from '@/lib/pm/canvas/work-items';

/** A button and the choices under it, the first line naming what they act on. */
function ToolMenu({ label, actsOn, disabled, choices }: { label: string; actsOn: string; disabled?: boolean; choices: ReadonlyArray<{ label: string; onChoose: () => void }> }) {
    const [open, setOpen] = useState(false);
    const actsOnId = useId();
    return (
        <Popover
            openPopover={open}
            setOpenPopover={setOpen}
            align="start"
            content={
                <>
                    <p id={actsOnId} className="px-3.5 pt-2.5 text-xs text-content-muted">
                        {actsOn}
                    </p>
                    <Popover.Menu aria-label={label} aria-describedby={actsOnId}>
                        {choices.map((choice) => (
                            <Popover.Item
                                key={choice.label}
                                onClick={() => {
                                    setOpen(false);
                                    choice.onChoose();
                                }}
                            >
                                {choice.label}
                            </Popover.Item>
                        ))}
                    </Popover.Menu>
                </>
            }
        >
            <Button variant="secondary" size="sm" text={label} disabled={disabled} aria-haspopup="menu" aria-expanded={open} />
        </Popover>
    );
}

export function CanvasTools({
    affordances,
    editable,
    selected,
    onTidyUp,
    onExport,
}: {
    affordances: Pick<CanvasAffordances, 'tidyUp' | 'export'>;
    /** The canvas takes this person's edits now. */
    editable: boolean;
    /** How many shapes are selected, and how many of them are no connector. */
    selected: { all: number; movable: number };
    onTidyUp: (direction: TidyDirection) => void;
    onExport: (format: CanvasDrawingExport['format'], theme: 'light' | 'dark') => void;
}) {
    const tTools = useTranslations('modules.pm.pages.canvas.tools');
    if (!affordances.tidyUp && !affordances.export) return null;
    return (
        <div role="group" aria-label={tTools('label')} className="flex flex-wrap items-center gap-tight" data-testid="pm-canvas-tools">
            {affordances.tidyUp && (
                <ToolMenu
                    label={tTools('tidyUp')}
                    disabled={!editable}
                    actsOn={selected.movable >= 2 ? tTools('tidySelection', { count: selected.movable }) : tTools('tidyCanvas')}
                    choices={[
                        { label: tTools('leftToRight'), onChoose: () => onTidyUp('LR') },
                        { label: tTools('topToBottom'), onChoose: () => onTidyUp('TB') },
                    ]}
                />
            )}
            {affordances.export && (
                <ToolMenu
                    label={tTools('export')}
                    actsOn={selected.all >= 1 ? tTools('exportSelection', { count: selected.all }) : tTools('exportCanvas')}
                    choices={[
                        { label: tTools('pngLight'), onChoose: () => onExport('png', 'light') },
                        { label: tTools('pngDark'), onChoose: () => onExport('png', 'dark') },
                        { label: tTools('svgLight'), onChoose: () => onExport('svg', 'light') },
                        { label: tTools('svgDark'), onChoose: () => onExport('svg', 'dark') },
                    ]}
                />
            )}
        </div>
    );
}
