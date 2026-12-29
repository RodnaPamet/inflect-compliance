'use client';

/**
 * A PM estimate's editor (Islestone module A19b; Islestone's
 * `fields/EstimateInput.tsx`, same licensor, its owner decision 257): a text
 * input in the item's team's unit that saves on blur or Enter. Points take a
 * whole number from 0 to 100; hours take "2h 30m", "2.5h", "45m" or a bare
 * number of hours, stored as minutes, with the Bulgarian units read too. Both
 * are parsed by the one parser in `src/lib/pm/work-items/estimate.ts`; a
 * value it refuses is not sent and the field says why. Clearing the text
 * clears the estimate.
 *
 * `EstimateText` is how an estimate reads elsewhere (the list column, the
 * board card): "5 pts", "2h 30m", nothing for none. `useDurationText` words
 * minutes in the reader's language.
 */
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useId, useRef, useState } from 'react';

import { Input } from '@/components/ui/input';
import { parseEstimate, type EstimateUnitValue } from '@/lib/pm/work-items/estimate';

/** Minutes in the reader's words: "2h 30m", "45m", "3h", "0m". */
export function useDurationText(): (minutes: number) => string {
    const tDuration = useTranslations('modules.pm.workItems.estimate.duration');
    return useCallback(
        (total) => {
            const hours = Math.floor(total / 60);
            const minutes = total % 60;
            if (hours === 0) return tDuration('minutes', { minutes });
            return minutes === 0 ? tDuration('hours', { hours }) : tDuration('hoursMinutes', { hours, minutes });
        },
        [tDuration],
    );
}

export interface EstimateInputProps {
    id: string;
    unit: EstimateUnitValue;
    value: number | null;
    disabled?: boolean;
    /** Saved on blur or Enter (the detail); with `live`, every valid change is reported at once (a form). */
    onChange: (value: number | null) => void;
    live?: boolean;
    /** Both put here by a `FormField`. */
    'aria-describedby'?: string;
    'aria-required'?: boolean;
}

export function EstimateInput({ id, unit, value, disabled, onChange, live, ...aria }: EstimateInputProps) {
    const t = useTranslations('modules.pm.workItems.estimate');
    const duration = useDurationText();
    const textOf = (v: number | null) => (v === null ? '' : unit === 'POINTS' ? String(v) : duration(v));
    const current = textOf(value);
    const [draft, setDraft] = useState(current);
    const [invalid, setInvalid] = useState(false);
    const hintId = useId();
    // In a form the value comes back from what the person types: the text
    // they typed stays ("1.5" is not rewritten to "1h 30m" under them).
    const emitted = useRef<number | null | undefined>(undefined);
    useEffect(() => {
        if (live && emitted.current === value) return;
        setDraft(current);
        setInvalid(false);
    }, [current, live, value]);
    /** `null` for no estimate, `undefined` for text that is none. */
    const parsed = (text: string): number | null | undefined => (text.trim() === '' ? null : (parseEstimate(unit, text) ?? undefined));
    const save = () => {
        const next = parsed(draft);
        setInvalid(next === undefined);
        if (next === undefined) return;
        if (next === value) setDraft(textOf(next));
        else onChange(next);
    };
    return (
        <div className="space-y-1">
            <Input
                id={id}
                value={draft}
                disabled={disabled}
                inputMode={unit === 'POINTS' ? 'numeric' : 'text'}
                placeholder={unit === 'POINTS' ? t('pointsPlaceholder') : t('hoursPlaceholder')}
                aria-invalid={invalid || undefined}
                aria-describedby={[aria['aria-describedby'], hintId].filter(Boolean).join(' ')}
                aria-required={aria['aria-required']}
                onChange={(e) => {
                    setDraft(e.target.value);
                    if (!live) return;
                    const next = parsed(e.target.value);
                    setInvalid(next === undefined);
                    if (next === undefined) return;
                    emitted.current = next;
                    onChange(next);
                }}
                onBlur={live ? undefined : save}
                onKeyDown={(e) => {
                    if (!live && e.key === 'Enter') {
                        e.preventDefault();
                        save();
                    }
                }}
            />
            <p id={hintId} className={`text-xs ${invalid ? 'text-content-error' : 'text-content-muted'}`}>
                {invalid ? (unit === 'POINTS' ? t('pointsInvalid') : t('hoursInvalid')) : unit === 'POINTS' ? t('pointsHint') : t('hoursHint')}
            </p>
        </div>
    );
}

/** An estimate as a short label: "5 pts", "2h 30m"; nothing for none. */
export function EstimateText({ unit, value }: { unit: EstimateUnitValue | null | undefined; value: number | null | undefined }) {
    const tText = useTranslations('modules.pm.workItems.estimate');
    const duration = useDurationText();
    if (!unit || value === null || value === undefined) return null;
    return <>{unit === 'POINTS' ? tText('points', { count: value }) : duration(value)}</>;
}
