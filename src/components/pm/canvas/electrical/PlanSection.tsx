'use client';

/**
 * The plan of an electrical design canvas (Islestone module A34e; Islestone's
 * `src/components/canvas/electrical/PlanSection.tsx`, sub-phase 4.6e, same
 * licensor; its owner decision 414; its `docs/electrical.md`, "The array layout
 * and the underlay"), in the side panel's Symbols view:
 *
 *   - "Array layout": a new layout at the middle of the view.
 *   - "Add underlay" (A34i): a roof or site photo or plan, uploaded as one of
 *     the canvas's embedded files (A32h) and placed under everything, locked;
 *     "Unlock" and "Lock" for moving or resizing every one of them.
 *   - The scale: "Set scale" turns on the measuring tool; the person draws
 *     one line across something whose length they know, types that length
 *     in metres and sets it. The scale itself (canvas units per metre) can
 *     also be typed or taken off. Every array layout is drawn again at it.
 *
 * It is folded to its heading until the drawing has a plan (a scale, an
 * underlay, an array layout, a line being measured), so that the symbols the
 * view is named for start in view (#6737). A person's own choice wins.
 *
 * No tldraw: the panel's callbacks reach the editor.
 */
import { useTranslations } from 'next-intl';
import { useId, useRef, useState } from 'react';

import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { Button } from '@/components/ui/button';
import { MEASURED_LENGTH_FIELD } from '@/lib/pm/electrical/array-layout-spec';
import { SCALE_FIELDS } from '@/lib/pm/electrical/spec';
import { IMAGE_CONTENT_TYPES } from '@/lib/pm/files/attachments';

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
    /** How many underlays the drawing has, and whether every one is locked. */
    underlays: number;
    underlaysLocked: boolean;
    onLockUnderlays: (locked: boolean) => void;
    /** Upload images as underlays; `null` when the canvas takes no images. */
    onAddUnderlay: ((files: File[]) => void) | null;
    /** How many array layouts the drawing has. */
    arrayLayouts: number;
    onPlaceArrayLayout: () => void;
}

export function PlanSection(props: PlanSectionProps) {
    const t = useTranslations('modules.pm.electrical.plan');
    const headingId = useId();
    const fileRef = useRef<HTMLInputElement>(null);
    const [metres, setMetres] = useState<number | undefined>(undefined);
    const [refused, setRefused] = useState(false);
    const [chosen, setChosen] = useState<boolean | null>(null);
    const planned = props.scale !== undefined || props.underlays > 0 || props.arrayLayouts > 0 || props.measureToolActive || props.measuredUnits !== null;
    return (
        <section aria-labelledby={headingId} className="border-b border-border-subtle p-3" data-testid="electrical-plan">
            <Accordion type="single" collapsible value={(chosen ?? planned) ? 'plan' : ''} onValueChange={(v) => setChosen(v === 'plan')}>
                <AccordionItem value="plan" density="flush">
                    <AccordionTrigger id={headingId} size="sm" className="font-semibold text-content-emphasis">
                        {t('heading')}
                    </AccordionTrigger>
                    <AccordionContent size="sm" className="space-y-tight pt-2">
                        {props.editable && (
                            <div className="relative flex flex-wrap gap-tight">
                                <Button variant="secondary" size="sm" text={t('arrayLayout')} onClick={props.onPlaceArrayLayout} data-testid="electrical-place-array-layout" />
                                {props.onAddUnderlay && (
                                    <>
                                        <Button variant="secondary" size="sm" text={t('addUnderlay')} onClick={() => fileRef.current?.click()} data-testid="electrical-add-underlay" />
                                        <input
                                            ref={fileRef}
                                            type="file"
                                            multiple
                                            accept={IMAGE_CONTENT_TYPES.join(',')}
                                            className="sr-only"
                                            tabIndex={-1}
                                            aria-hidden="true"
                                            data-testid="electrical-underlay-input"
                                            onChange={(e) => {
                                                const files = Array.from(e.target.files ?? []);
                                                e.target.value = '';
                                                if (files.length > 0) props.onAddUnderlay?.(files);
                                            }}
                                        />
                                    </>
                                )}
                                {props.underlays > 0 && (
                                    <Button
                                        variant="secondary"
                                        size="sm"
                                        text={t(props.underlaysLocked ? 'unlockUnderlay' : 'lockUnderlay', { count: props.underlays })}
                                        onClick={() => props.onLockUnderlays(!props.underlaysLocked)}
                                        data-testid="electrical-underlay-lock"
                                    />
                                )}
                            </div>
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
                    </AccordionContent>
                </AccordionItem>
            </Accordion>
        </section>
    );
}
