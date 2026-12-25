'use client';

/**
 * A typed number field of the electrical side panel (Islestone module A34e;
 * Islestone's `src/components/canvas/electrical/ElectricalFields.tsx`, sub-phase
 * 4.6a, same licensor; moved here in 4.6c so the inspector and the checks'
 * design basis share it): the value with its unit and bounds, parsed with a
 * decimal point or comma, nothing committed until it parses within its bounds;
 * and (moved here in 4.6e, for the array layout's inspector) the text and choice
 * fields. No tldraw here.
 */
import { useTranslations } from 'next-intl';
import { useMemo, useState, type KeyboardEvent } from 'react';

import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { optionKey, parseFieldNumber } from '@/lib/pm/electrical/equipment';
import type { ElectricalFieldSpec } from '@/lib/pm/electrical/spec';

const commitOnEnter = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') e.currentTarget.blur();
};

export function NumberValue({
    id,
    label,
    description,
    spec,
    value,
    editable,
    onCommit,
}: {
    id: string;
    label: string;
    description?: string;
    spec: Extract<ElectricalFieldSpec, { kind: 'number' }>;
    value: number | undefined;
    editable: boolean;
    onCommit: (value: number | undefined) => void;
}) {
    const tNumber = useTranslations('modules.pm.electrical.inspector');
    const tUnits = useTranslations('modules.pm.electrical.units');
    const [draft, setDraft] = useState<string | null>(null);
    const [problem, setProblem] = useState<'number' | 'whole' | 'range' | null>(null);
    // A count or a ratio has no unit to show.
    const unit = spec.unit === 'count' || spec.unit === 'ratio' ? '' : tUnits(spec.unit);
    const shown = draft ?? (value === undefined ? '' : String(value));
    const error =
        problem === 'range'
            ? tNumber('outOfRange', { min: spec.min, max: spec.max, unit: unit && ` ${unit}` })
            : problem === 'whole'
              ? tNumber('wholeNumber')
              : problem === 'number'
                ? tNumber('notANumber')
                : undefined;
    return (
        <FormField label={unit ? `${label} (${unit})` : label} description={description} error={error}>
            <Input
                id={id}
                inputMode="decimal"
                value={shown}
                disabled={!editable}
                onChange={(e) => {
                    setDraft(e.target.value);
                    setProblem(null);
                }}
                onKeyDown={commitOnEnter}
                onBlur={() => {
                    if (draft === null) return;
                    const parsed = parseFieldNumber(draft, spec);
                    if (!parsed.ok) {
                        setProblem(parsed.problem);
                        return;
                    }
                    setDraft(null);
                    if (parsed.value !== value) onCommit(parsed.value);
                }}
            />
        </FormField>
    );
}

/** A typed text field: kept trimmed and within `max`; an emptied field commits `undefined`. */
export function TextValue({
    id,
    label,
    description,
    value,
    max,
    editable,
    onCommit,
}: {
    id: string;
    label: string;
    description?: string;
    value: string;
    max: number;
    editable: boolean;
    onCommit: (value: string | undefined) => void;
}) {
    const [draft, setDraft] = useState<string | null>(null);
    return (
        <FormField label={label} description={description}>
            <Input
                id={id}
                value={draft ?? value}
                maxLength={max}
                disabled={!editable}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={commitOnEnter}
                onBlur={() => {
                    if (draft === null) return;
                    const next = draft.trim().slice(0, max);
                    setDraft(null);
                    if (next !== value) onCommit(next === '' ? undefined : next);
                }}
            />
        </FormField>
    );
}

/** A choice among a field's options, each named by `electrical.options.<field>.<option>` where there is one. */
export function EnumValue({
    id,
    field,
    label,
    description,
    options,
    value,
    editable,
    clearable,
    onCommit,
}: {
    id: string;
    field: string;
    label: string;
    description?: string;
    options: readonly string[];
    value: string | null;
    editable: boolean;
    clearable: boolean;
    onCommit: (value: string | undefined) => void;
}) {
    const tOptions = useTranslations('modules.pm.electrical.options');
    const tEnum = useTranslations('modules.pm.electrical.inspector');
    const list = useMemo<ComboboxOption[]>(
        () =>
            options.map((option) => {
                const key = `${field}.${optionKey(option)}`;
                return { value: option, label: tOptions.has(key) ? tOptions(key) : option };
            }),
        [field, options, tOptions],
    );
    return (
        <FormField label={label} description={description}>
            <Combobox
                id={id}
                selected={list.find((o) => o.value === value) ?? null}
                setSelected={(o) => {
                    if (!o && !clearable) return;
                    if ((o?.value ?? null) !== value) onCommit(o?.value);
                }}
                options={list}
                disabled={!editable}
                placeholder={tEnum('notSet')}
                hideSearch={list.length <= 8}
                matchTriggerWidth
            />
        </FormField>
    );
}
