'use client';

/**
 * The fields of a monthly token budget, for the three that exist: the
 * workspace's (#3777, the register page), an agent's own (its page) and a
 * project's (Islestone module 6.3f). One form, so all three say the same two
 * things the same way.
 *
 * `null` is NO BUDGET and `0` refuses every run: "no budget" is a named choice,
 * never an empty box. A budget above 0 and below one run's ceiling would refuse
 * every run while reading as a budget; the server refuses it, and these fields
 * refuse it first with the same reason, so nobody saves one.
 */
import { useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';

import { InlineNotice } from '@/components/ui/inline-notice';
import { NumberStepper } from '@/components/ui/number-stepper';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import {
    BUDGET_RUN_TOKEN_CEILING,
    MAX_MONTHLY_TOKEN_BUDGET,
    monthlyBudgetSettingRefusal,
    type MonthlyBudgetSettingRefusal,
} from '@/lib/agentic/monthly-budget';

type Mode = 'none' | 'set';

export interface MonthlyBudgetDraft {
    mode: Mode;
    setMode: (mode: Mode) => void;
    value: number;
    setValue: (value: number) => void;
    /** What a save would store. */
    next: number | null;
    refusal: MonthlyBudgetSettingRefusal | null;
    /** One run's ceiling: the least a budget above 0 may be. */
    ceiling: number;
    /** There is something to save, and the server would take it. */
    savable: boolean;
}

/**
 * What the person has chosen, over what is stored. Until they choose, the
 * fields follow `budget`, so one that is read after the form opens shows; a
 * first budget is offered at a value that admits runs.
 */
export function useMonthlyBudgetDraft(budget: number | null): MonthlyBudgetDraft {
    const [chosenMode, setMode] = useState<Mode | null>(null);
    const [chosenValue, setValue] = useState<number | null>(null);
    const mode = chosenMode ?? (budget === null ? 'none' : 'set');
    const value = chosenValue ?? budget ?? BUDGET_RUN_TOKEN_CEILING * 50;
    const next = mode === 'none' ? null : value;
    const refusal = monthlyBudgetSettingRefusal(next);
    return { mode, setMode, value, setValue, next, refusal, ceiling: BUDGET_RUN_TOKEN_CEILING, savable: refusal === null && next !== budget };
}

export function MonthlyBudgetFields({
    draft,
    idPrefix,
    modeLabel,
    hint,
    zero,
    children,
}: {
    draft: MonthlyBudgetDraft;
    /** Prefix of the ids and test ids: two of these forms never share a page's ids. */
    idPrefix: string;
    /** Names the choice for assistive technology: whose budget it is. */
    modeLabel: string;
    hint: ReactNode;
    /** What a budget of 0 does here. */
    zero: ReactNode;
    /** Beside the fields: the Save of a form that has no footer. */
    children?: ReactNode;
}) {
    const t = useTranslations('agents');
    return (
        <>
            <div className="flex flex-wrap items-center gap-tight">
                <RadioGroup
                    value={draft.mode}
                    onValueChange={(v) => draft.setMode(v as Mode)}
                    aria-label={modeLabel}
                    className="flex flex-wrap items-center gap-compact"
                >
                    {(['none', 'set'] as const).map((m) => (
                        <label key={m} htmlFor={`${idPrefix}-mode-${m}`} className="flex items-center gap-tight cursor-pointer">
                            <RadioGroupItem id={`${idPrefix}-mode-${m}`} value={m} size="sm" data-testid={`${idPrefix}-mode-${m}`} />
                            {m === 'none' ? t('register.budget.useNone') : t('register.budget.useSet')}
                        </label>
                    ))}
                </RadioGroup>
                {draft.mode === 'set' && (
                    <NumberStepper
                        id={`${idPrefix}-value`}
                        value={draft.value}
                        onChange={draft.setValue}
                        min={0}
                        max={MAX_MONTHLY_TOKEN_BUDGET}
                        step={BUDGET_RUN_TOKEN_CEILING}
                        ariaLabel={t('register.budget.inputLabel')}
                        decrementAriaLabel={t('register.budget.decrease')}
                        incrementAriaLabel={t('register.budget.increase')}
                        className="max-w-xs"
                        data-testid={`${idPrefix}-input`}
                    />
                )}
                {children}
            </div>
            <p className="text-xs text-content-muted">{hint}</p>
            {draft.refusal === 'BELOW_ONE_RUN' && (
                <InlineNotice variant="warning" data-testid={`${idPrefix}-below-one-run`}>
                    {t('register.budget.belowOneRun', { ceiling: draft.ceiling })}
                </InlineNotice>
            )}
            {draft.mode === 'set' && draft.value === 0 && (
                <p className="text-xs text-content-muted" data-testid={`${idPrefix}-zero`}>
                    {zero}
                </p>
            )}
        </>
    );
}
