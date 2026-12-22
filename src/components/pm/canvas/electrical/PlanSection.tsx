'use client';

/**
 * The plan of an electrical design canvas (Islestone module A34e; Islestone's
 * `src/components/canvas/electrical/PlanSection.tsx`, sub-phase 4.6e, same
 * licensor; its owner decision 414; its `docs/electrical.md`, "The array layout
 * and the underlay"), in the side panel's Symbols view:
 *
 *   - "Array layout": a new layout at the middle of the view.
 *   - The scale: "Set scale" turns on the measuring tool; the person draws
 *     one line across something whose length they know, types that length
 *     in metres and sets it. The scale itself (canvas units per metre) can
 *     also be typed or taken off. Every array layout is drawn again at it.
 *
 * The underlay (a roof or site photo under the layouts) waits for images on
 * canvases. No tldraw: the panel's callbacks reach the editor.
 */
import { useTranslations } from 'next-intl';
import { useId, useState } from 'react';

import { Button } from '@/components/ui/button';
import { MEASURED_LENGTH_FIELD } from '@/lib/pm/electrical/array-layout-spec';
import { SCALE_FIELDS } from '@/lib/pm/electrical/spec';
import { Heading } from '@inflect/ui/components/ui/typography';

import { NumberValue } from './ElectricalFields';

export interface PlanSectionProps {
    editable: boolean;
    /** The drawing's scale: canvas units per metre, or none. */
    scale: number | undefined;
    onScaleChange: (unitsPerMetre: number | undefined) => void;
    measureToolActive: boolean;
    onMeasureTool: () => void;
    /** The measured line's length in canvas units once it is drawn, else `null`. */
    measuredUnits: number | null;
    /** Set the scale from the measured line's length in metres; `false` when it gives no scale within bounds. */
    onSetScaleFromLine: (metres: number) => boolean;
    onCancelMeasure: () => void;
    onPlaceArrayLayout: () => void;
}

export function PlanSection(props: PlanSectionProps) {
    const t = useTranslations('modules.pm.electrical.plan');
    const headingId = useId();
    const [metres, setMetres] = useState<number | undefined>(undefined);
    const [refused, setRefused] = useState(false);
    return (
        <section aria-labelledby={headingId} className="space-y-tight border-b border-border-subtle p-3" data-testid="electrical-plan">
            <Heading level={3} id={headingId}>
                {t('heading')}
            </Heading>
            {props.editable && (
                <Button variant="secondary" size="sm" text={t('arrayLayout')} onClick={props.onPlaceArrayLayout} data-testid="electrical-place-array-layout" />
            )}
            <p className="text-xs text-content-muted" data-testid="electrical-scale-status">
                {props.scale === undefined ? t('unscaled') : t('scaleIs', { value: props.scale })}
            </p>
            {props.editable && (
                <>
                    <Button
                        variant={props.measureToolActive ? 'secondary' : 'ghost'}
                        size="sm"
                        text={t('setScale')}
                        aria-pressed={props.measureToolActive}
                        onClick={props.onMeasureTool}
                        data-testid="electrical-measure-tool"
                    />
                    <p className="text-xs text-content-muted">{t('setScaleHint')}</p>
                    {props.measuredUnits !== null && (
                        <div className="space-y-tight" data-testid="electrical-measured">
                            <p role="status" className="text-xs text-content-default">
                                {t('measured', { units: Math.round(props.measuredUnits * 10) / 10 })}
                            </p>
                            <NumberValue
                                id="electrical-measured-length"
                                label={t('length')}
                                spec={MEASURED_LENGTH_FIELD}
                                value={metres}
                                editable
                                onCommit={(value) => {
                                    setMetres(value);
                                    setRefused(false);
                                }}
                            />
                            {refused && (
                                <p role="alert" className="text-xs text-content-error">
                                    {t('lengthRefused')}
                                </p>
                            )}
                            <div className="flex gap-tight">
                                <Button
                                    variant="secondary"
                                    size="sm"
                                    text={t('applyScale')}
                                    disabled={metres === undefined}
                                    onClick={() => {
                                        if (metres === undefined) return;
                                        if (props.onSetScaleFromLine(metres)) {
                                            setMetres(undefined);
                                            setRefused(false);
                                        } else {
                                            setRefused(true);
                                        }
                                    }}
                                    data-testid="electrical-apply-scale"
                                />
                                <Button variant="secondary" size="sm" text={t('cancelMeasure')} onClick={props.onCancelMeasure} />
                            </div>
                        </div>
                    )}
                </>
            )}
            <NumberValue
                id="electrical-scale"
                label={t('scale')}
                description={t('scaleHint')}
                spec={SCALE_FIELDS.unitsPerMetre}
                value={props.scale}
                editable={props.editable}
                onCommit={props.onScaleChange}
            />
        </section>
    );
}
