'use client';

/**
 * The inspector's array layout (Islestone module A34e; Islestone's
 * `src/components/canvas/electrical/ArrayLayoutSection.tsx`, sub-phase 4.6e,
 * same licensor; its owner decision 414; its `docs/electrical.md`, "The array
 * layout and the underlay"), for the one selected layout:
 *
 *   - Its designation, its grid (rows, columns, portrait or landscape) and
 *     its typed values (the module's manufacturer, model and size, the gaps
 *     between modules, its tilt and azimuth), each within the spec's bounds
 *     (`ARRAY_LAYOUT_FIELDS`, `ARRAY_LAYOUT_LIMITS`); a change the layout
 *     cannot take (more modules than a layout holds) is said, never written.
 *   - Its module from the equipment library (`EquipmentSection.tsx`; decision
 *     579, #6913): a PV module's manufacturer, model, width and height copied
 *     onto the layout with the entry's id, the rest left as drawn.
 *   - String membership: a string chosen ("Put in"), then each module pressed
 *     puts it in that string, or takes it out with "No string"; "All modules"
 *     does every module at once. The grid is a `role=grid` with one module
 *     in the tab order and the arrow, Home and End keys between them, every
 *     module's string in its name. Only the drawing's PV strings and arrays
 *     are offered (by id), and a module whose string has left the drawing
 *     says so.
 *   - "Apply tilt and azimuth to its strings": the layout's facing copied
 *     onto the string symbols its modules belong to, the person's own edit,
 *     so the checks (which read the strings, never the layout) see it.
 *
 * No tldraw: every change goes out through the panel's callbacks, each one
 * undo.
 */
import { useTranslations } from 'next-intl';
import { useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';

import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import {
    ARRAY_LAYOUT_EQUIPMENT_KINDS,
    ARRAY_LAYOUT_FIELDS,
    ARRAY_LAYOUT_LIBRARY_FIELDS,
    ARRAY_LAYOUT_LIMITS,
    ARRAY_LAYOUT_ORIENTATIONS,
    type ArrayLayoutShapeProps,
} from '@/lib/pm/electrical/array-layout-spec';
import { moduleStrings, type ArrayLayoutChange } from '@/lib/pm/electrical/layout';
import { ELECTRICAL_TEXT_MAX, type ElectricalFieldSpec } from '@/lib/pm/electrical/spec';

import { EnumValue, NumberValue, TextValue } from './ElectricalFields';
import { stringFill } from './electrical-tldraw';
import { EquipmentSection } from './EquipmentSection';

/** A PV string or array an array layout's modules may belong to. */
export interface LayoutStringChoice {
    id: string;
    designation: string;
}

export interface ArrayLayoutSectionProps {
    id: string;
    props: ArrayLayoutShapeProps;
    editable: boolean;
    /** The drawing's PV strings and arrays, by id. */
    strings: readonly LayoutStringChoice[];
    /** A change to the layout's values; `false` when the layout cannot take it. */
    onChange: (change: ArrayLayoutChange) => boolean;
    /** Put modules in a string (`null`: in none); `false` when nothing was written. */
    onAssign: (indexes: number[], stringId: string | null) => boolean;
    /** Copy the layout's tilt and azimuth onto its strings; how many strings changed. */
    onApplyFacing: () => number;
}

const ROWS_SPEC = { kind: 'number', unit: 'count', min: 1, max: ARRAY_LAYOUT_LIMITS.rows, integer: true } as const;
const COLUMNS_SPEC = { kind: 'number', unit: 'count', min: 1, max: ARRAY_LAYOUT_LIMITS.columns, integer: true } as const;
const NONE = '';

export function ArrayLayoutSection({ id, props, editable, strings, onChange, onAssign, onApplyFacing }: ArrayLayoutSectionProps) {
    const t = useTranslations('modules.pm.electrical.layout');
    const tFields = useTranslations('modules.pm.electrical.fields');
    const [problem, setProblem] = useState<'tooMany' | null>(null);
    const [applied, setApplied] = useState<number | null>(null);
    const change = (c: ArrayLayoutChange) => {
        setApplied(null);
        setProblem(onChange(c) ? null : 'tooMany');
    };
    /** An entry's values are within a layout's bounds: a copy not written (the canvas closed meanwhile) is no layout too large. */
    const copy = (c: ArrayLayoutChange) => {
        setApplied(null);
        if (onChange(c)) setProblem(null);
    };
    const hasFacing = typeof props.tiltDeg === 'number' || typeof props.azimuthDeg === 'number';
    return (
        <div className="space-y-default" key={id} data-testid="electrical-layout-fields" data-shape-id={id}>
            <p className="text-xs text-content-muted">{t('hint')}</p>
            <TextValue
                id={`${id}-designation`}
                label={t('designation')}
                value={props.designation}
                max={ELECTRICAL_TEXT_MAX}
                editable={editable}
                onCommit={(value) => change({ designation: value ?? '' })}
            />
            <div className="grid grid-cols-2 gap-tight">
                <NumberValue id={`${id}-rows`} label={t('rows')} spec={ROWS_SPEC} value={props.rows} editable={editable} onCommit={(value) => value !== undefined && change({ rows: value })} />
                <NumberValue id={`${id}-columns`} label={t('columns')} spec={COLUMNS_SPEC} value={props.columns} editable={editable} onCommit={(value) => value !== undefined && change({ columns: value })} />
            </div>
            {problem === 'tooMany' && (
                <p role="alert" className="text-xs text-content-error" data-testid="electrical-layout-too-many">
                    {t('tooMany', { max: ARRAY_LAYOUT_LIMITS.modules })}
                </p>
            )}
            <EnumValue
                id={`${id}-orientation`}
                field="orientation"
                label={t('orientation')}
                options={ARRAY_LAYOUT_ORIENTATIONS}
                value={props.orientation}
                editable={editable}
                clearable={false}
                onCommit={(value) => value && change({ orientation: value })}
            />
            <ModuleGrid id={id} props={props} editable={editable} strings={strings} onAssign={onAssign} />
            {editable && (
                <div className="space-y-tight">
                    <Button
                        variant="secondary"
                        size="sm"
                        text={t('applyFacing')}
                        disabled={!hasFacing || props.strings.length === 0}
                        onClick={() => setApplied(onApplyFacing())}
                        data-testid="electrical-layout-apply-facing"
                    />
                    <p className="text-xs text-content-muted">{t('applyFacingHint')}</p>
                    {applied !== null && (
                        <p role="status" className="text-xs text-content-muted" data-testid="electrical-layout-applied">
                            {applied === 0 ? t('appliedNone') : t('applied', { count: applied })}
                        </p>
                    )}
                </div>
            )}
            <EquipmentSection
                shapeId={id}
                kinds={ARRAY_LAYOUT_EQUIPMENT_KINDS}
                fields={ARRAY_LAYOUT_LIBRARY_FIELDS}
                props={props}
                pickHint={t('libraryHint')}
                editable={editable}
                onChange={copy}
            />
            {Object.entries(ARRAY_LAYOUT_FIELDS).map(([name, spec]) => {
                const fieldSpec = spec as ElectricalFieldSpec;
                const value = (props as Record<string, unknown>)[name];
                if (fieldSpec.kind === 'number') {
                    return (
                        <NumberValue
                            key={name}
                            id={`${id}-${name}`}
                            label={tFields(name)}
                            spec={fieldSpec}
                            value={typeof value === 'number' ? value : undefined}
                            editable={editable}
                            onCommit={(next) => change({ [name]: next })}
                        />
                    );
                }
                if (fieldSpec.kind === 'text') {
                    return <TextValue key={name} id={`${id}-${name}`} label={tFields(name)} value={typeof value === 'string' ? value : ''} max={fieldSpec.max} editable={editable} onCommit={(next) => change({ [name]: next })} />;
                }
                return null;
            })}
        </div>
    );
}

/** The layout's modules as buttons, each putting itself in the chosen string. */
function ModuleGrid({ id, props, editable, strings, onAssign }: Pick<ArrayLayoutSectionProps, 'id' | 'props' | 'editable' | 'strings' | 'onAssign'>) {
    const tGrid = useTranslations('modules.pm.electrical.layout');
    const labelId = useId();
    const [brush, setBrush] = useState<string>(strings[0]?.id ?? NONE);
    const [focus, setFocus] = useState(0);
    const cells = useRef<Array<HTMLButtonElement | null>>([]);
    const names = useMemo(() => new Map(strings.map((s) => [s.id, s.designation || tGrid('unnamedString')])), [strings, tGrid]);
    const nameOf = (stringId: string | null) => (stringId === null ? tGrid('noString') : (names.get(stringId) ?? tGrid('removedString')));
    const options = useMemo<ComboboxOption[]>(() => [{ value: NONE, label: tGrid('noString') }, ...strings.map((s) => ({ value: s.id, label: s.designation || tGrid('unnamedString') }))], [strings, tGrid]);
    const members = moduleStrings(props);
    const counts = useMemo(() => {
        const out = new Map<string, number>();
        for (const s of members) if (s !== null) out.set(s, (out.get(s) ?? 0) + 1);
        return out;
    }, [members]);
    const total = props.rows * props.columns;
    const shown = Math.min(focus, total - 1);
    const brushId = brush === NONE || !names.has(brush) ? null : brush;

    const moveTo = (index: number) => {
        const next = Math.max(0, Math.min(total - 1, index));
        setFocus(next);
        cells.current[next]?.focus();
    };
    const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
        const row = Math.floor(index / props.columns);
        const keys: Record<string, number> = {
            ArrowRight: index + 1,
            ArrowLeft: index - 1,
            ArrowDown: index + props.columns,
            ArrowUp: index - props.columns,
            Home: row * props.columns,
            End: row * props.columns + props.columns - 1,
        };
        const target = keys[e.key];
        if (target === undefined) return;
        e.preventDefault();
        if (target < 0 || target >= total) return;
        moveTo(target);
    };

    return (
        <div className="space-y-tight" data-testid="electrical-layout-modules">
            <p id={labelId} className="text-xs font-medium text-content-muted">
                {tGrid('modules', { count: total })}
            </p>
            {editable && (
                <FormField label={tGrid('putIn')} description={strings.length === 0 ? tGrid('stringsFirst') : tGrid('putInHint')}>
                    <Combobox
                        id={`${id}-brush`}
                        selected={options.find((o) => o.value === (brushId ?? NONE)) ?? null}
                        setSelected={(o) => setBrush(o?.value ?? NONE)}
                        options={options}
                        placeholder={tGrid('noString')}
                        hideSearch={options.length <= 8}
                        matchTriggerWidth
                    />
                </FormField>
            )}
            <div role="grid" aria-labelledby={labelId} aria-readonly={!editable} className="flex max-h-64 flex-col gap-0.5 overflow-auto rounded-md border border-border-subtle p-1">
                {Array.from({ length: props.rows }, (_, row) => (
                    <div role="row" key={row} className="flex gap-0.5">
                        {Array.from({ length: props.columns }, (_, column) => {
                            const index = row * props.columns + column;
                            const stringId = members[index] ?? null;
                            const position = props.strings.indexOf(stringId ?? '');
                            return (
                                <div role="gridcell" key={column}>
                                    <button
                                        type="button"
                                        ref={(el) => {
                                            cells.current[index] = el;
                                        }}
                                        tabIndex={index === shown ? 0 : -1}
                                        aria-label={tGrid('module', { row: row + 1, column: column + 1, string: nameOf(stringId) })}
                                        aria-disabled={!editable}
                                        className="h-5 w-4 rounded-sm border border-border-strong focus-visible:outline focus-visible:outline-2"
                                        style={stringId === null ? undefined : { background: stringFill(position + 1) }}
                                        data-module={index}
                                        data-string={stringId ?? ''}
                                        onFocus={() => setFocus(index)}
                                        onKeyDown={(e) => onKeyDown(e, index)}
                                        onClick={() => {
                                            if (!editable) return;
                                            onAssign([index], brushId);
                                        }}
                                    />
                                </div>
                            );
                        })}
                    </div>
                ))}
            </div>
            {editable && (
                <Button
                    variant="secondary"
                    size="sm"
                    text={tGrid('allModules', { string: nameOf(brushId) })}
                    onClick={() => onAssign(Array.from({ length: total }, (_, i) => i), brushId)}
                    data-testid="electrical-layout-all-modules"
                />
            )}
            <ul className="space-y-1 text-xs text-content-default" data-testid="electrical-layout-membership">
                {props.strings.map((stringId) => (
                    <li key={stringId} data-string={stringId}>
                        {tGrid('inString', { string: nameOf(stringId), count: counts.get(stringId) ?? 0 })}
                    </li>
                ))}
                <li>{tGrid('inNoString', { count: members.filter((s) => s === null).length })}</li>
            </ul>
        </div>
    );
}
