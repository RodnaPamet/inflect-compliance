'use client';

/**
 * The drawing's line style (Islestone module A34e; Islestone's
 * `src/components/canvas/electrical/LineStyleSection.tsx`, sub-phase 4.6h, same
 * licensor, decision 404; its `docs/electrical.md`, "The multi-line view
 * (4.6h)"), at the top of the side panel's Symbols view.
 *
 * Single-line draws every circuit as one line between whole terminals;
 * multi-line draws each terminal as its cores (+ and − on DC, L and N or
 * L1, L2, L3 and N on AC) and each conductor between two cores. The style
 * is the drawing's own (its document record's `lineStyle`), changeable only
 * while the drawing holds no conductor: a conductor names the terminal it
 * reaches, and the two styles name different terminals. A reader sees it
 * read-only.
 *
 * No tldraw: the panel's callback reaches the editor.
 */
import { useTranslations } from 'next-intl';
import { useId } from 'react';

import { ToggleGroup } from '@/components/ui/toggle-group';
import { LINE_STYLES, type LineStyle } from '@/lib/pm/electrical/spec';
import { Heading } from '@inflect/ui/components/ui/typography';

export interface LineStyleSectionProps {
    editable: boolean;
    value: LineStyle;
    /** May the style change now (the drawing holds no conductor)? */
    changeable: boolean;
    onChange: (lineStyle: LineStyle) => void;
}

export function LineStyleSection({ editable, value, changeable, onChange }: LineStyleSectionProps) {
    const t = useTranslations('modules.pm.electrical.lineStyle');
    const headingId = useId();
    const canChange = editable && changeable;
    return (
        <section aria-labelledby={headingId} className="space-y-tight border-b border-border-subtle p-3" data-testid="electrical-line-style" data-line-style={value}>
            <Heading level={3} id={headingId}>
                {t('heading')}
            </Heading>
            {canChange ? (
                <ToggleGroup
                    ariaLabel={t('heading')}
                    size="sm"
                    options={LINE_STYLES.map((style) => ({ value: style, label: t(style) }))}
                    selected={value}
                    selectAction={(v) => onChange(v as LineStyle)}
                />
            ) : (
                <p className="text-sm text-content-default" data-testid="electrical-line-style-value">
                    {t(value)}
                </p>
            )}
            {editable && !changeable && <p className="text-xs text-content-muted">{t('locked')}</p>}
        </section>
    );
}
