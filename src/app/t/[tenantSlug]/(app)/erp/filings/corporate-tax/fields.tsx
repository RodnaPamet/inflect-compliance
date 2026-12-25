'use client';

/**
 * The form fields and page parts of the corporate tax screen (Inflect
 * Business P19): a picker, an amount, a day, a yes-or-no line, a titled
 * section and a labelled fact.
 */
import { useMemo, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Card } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Heading } from '@/components/ui/typography';
import { isCitAmount, isCitFigure } from '@/lib/erp/cit/cit-ui';

export function ChoiceField({
    id,
    label,
    description,
    options,
    value,
    onChange,
    search = false,
    required = true,
}: {
    id: string;
    label: string;
    description?: string;
    options: ReadonlyArray<{ value: string; label: string }>;
    value: string;
    onChange: (value: string) => void;
    search?: boolean;
    required?: boolean;
}) {
    const list = useMemo<ComboboxOption[]>(() => options.map((o) => ({ value: o.value, label: o.label })), [options]);
    return (
        <FormField label={label} description={description} required={required}>
            <Combobox
                id={id}
                hideSearch={!search}
                options={list}
                selected={list.find((o) => o.value === value) ?? null}
                // Choosing the chosen one again keeps it: a field is never emptied by a click.
                setSelected={(o) => {
                    if (o) onChange(o.value);
                }}
                matchTriggerWidth
                buttonProps={{ className: 'w-full' }}
                caret
            />
        </FormField>
    );
}

/** `kind` says what the server takes: an entry above zero, one that may be zero, a figure that may be zero, or one that may be below it. */
export function AmountField({
    id,
    label,
    description,
    currency,
    value,
    onChange,
    kind = 'figure',
    required = true,
    problem,
}: {
    id: string;
    label: string;
    description?: string;
    currency: string;
    value: string;
    onChange: (value: string) => void;
    kind?: 'entry' | 'entryOrZero' | 'figure' | 'signed';
    required?: boolean;
    /** A rule of the form itself, such as "at most the loss". */
    problem?: string;
}) {
    const t = useTranslations('modules.erp.corporateTax');
    const typed = value.trim() !== '';
    const valid = kind === 'entry' || kind === 'entryOrZero' ? isCitAmount(value, kind === 'entryOrZero') : isCitFigure(value, kind === 'signed');
    return (
        <FormField label={t('amountIn', { label, currency })} description={description} error={typed && !valid ? t(`badAmount.${kind}`) : problem} required={required}>
            <Input id={id} inputMode={kind === 'signed' ? 'text' : 'decimal'} value={value} maxLength={24} onChange={(e) => onChange(e.target.value)} />
        </FormField>
    );
}

export function DayField({ id, label, description, value, onChange, from, to }: { id: string; label: string; description?: string; value: string; onChange: (value: string) => void; from: string; to: string }) {
    const [before, after] = [parseYMD(from), parseYMD(to)];
    return (
        <FormField label={label} description={description} required>
            <DatePicker
                id={id}
                className="w-full"
                align="start"
                value={parseYMD(value)}
                onChange={(next) => onChange(toYMD(next) ?? '')}
                disabledDays={[...(before ? [{ before }] : []), ...(after ? [{ after }] : [])]}
            />
        </FormField>
    );
}

export function CheckLine({ id, label, hint, checked, onChange }: { id: string; label: string; hint?: string; checked: boolean; onChange: (checked: boolean) => void }) {
    return (
        <label className="flex items-start gap-compact text-sm">
            <Checkbox id={id} size="sm" className="mt-0.5" checked={checked} onCheckedChange={(v) => onChange(v === true)} />
            <span className="min-w-0">
                <span className="block text-content-default">{label}</span>
                {hint && <span className="block text-content-muted">{hint}</span>}
            </span>
        </label>
    );
}

export function Section({ id, title, description, action, children }: { id: string; title: string; description?: string; action?: ReactNode; children: ReactNode }) {
    return (
        <Card data-testid={id}>
            <section className="space-y-default" id={id} aria-labelledby={`${id}-title`}>
                <div className="flex flex-wrap items-start justify-between gap-compact">
                    <div className="min-w-0 space-y-tight">
                        <Heading level={2} id={`${id}-title`}>
                            {title}
                        </Heading>
                        {description && <p className="text-sm text-content-muted">{description}</p>}
                    </div>
                    {action}
                </div>
                {children}
            </section>
        </Card>
    );
}

export function Fact({ label, value }: { label: string; value: ReactNode }) {
    return (
        <div className="min-w-0">
            <dt className="text-xs text-content-muted">{label}</dt>
            <dd className="break-words text-sm text-content-emphasis">{value}</dd>
        </div>
    );
}
