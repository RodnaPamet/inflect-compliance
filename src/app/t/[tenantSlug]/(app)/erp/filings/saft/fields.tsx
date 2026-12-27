'use client';

/** The form fields and page parts the SAF-T screens share (Inflect Business P19). */
import { useMemo, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Heading } from '@/components/ui/typography';

export function ChoiceField({
    id,
    label,
    description,
    options,
    value,
    onChange,
    error,
    optional = false,
    search = false,
}: {
    id: string;
    label: string;
    description?: string;
    /** Undefined while the list is loading. */
    options: ReadonlyArray<{ value: string; label: string }> | undefined;
    value: string;
    onChange: (value: string) => void;
    error?: string;
    optional?: boolean;
    search?: boolean;
}) {
    const list = useMemo<ComboboxOption[] | undefined>(() => options?.map((o) => ({ value: o.value, label: o.label })), [options]);
    return (
        <FormField label={label} description={description} error={error} required={!optional}>
            <Combobox
                id={id}
                hideSearch={!search}
                options={list}
                selected={list?.find((o) => o.value === value) ?? null}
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

export function TextField({
    id,
    label,
    description,
    value,
    onChange,
    error,
    max,
    optional = false,
    type = 'text',
}: {
    id: string;
    label: string;
    description?: string;
    value: string;
    onChange: (value: string) => void;
    error?: string;
    max: number;
    optional?: boolean;
    type?: 'text' | 'email' | 'tel';
}) {
    return (
        <FormField label={label} description={description} error={error} required={!optional}>
            <Input id={id} type={type} value={value} maxLength={max} onChange={(e) => onChange(e.target.value)} />
        </FormField>
    );
}

/** Fields that belong together inside a form, under one small title. */
export function FieldGroup({ id, title, children }: { id: string; title: string; children: ReactNode }) {
    return (
        <div role="group" aria-labelledby={`${id}-title`} className="space-y-default">
            <p id={`${id}-title`} className="text-sm font-medium text-content-emphasis">
                {title}
            </p>
            {children}
        </div>
    );
}

export function Section({ id, title, description, children }: { id: string; title: string; description?: string; children: ReactNode }) {
    return (
        <Card data-testid={id}>
            <section className="space-y-default" id={id} aria-labelledby={`${id}-title`}>
                <div className="space-y-tight">
                    <Heading level={2} id={`${id}-title`}>
                        {title}
                    </Heading>
                    {description && <p className="text-sm text-content-muted">{description}</p>}
                </div>
                {children}
            </section>
        </Card>
    );
}

/** A view that is not one table: the shell clips what is taller than the screen, so it scrolls itself. */
export function PageBody({ children }: { children: ReactNode }) {
    return <div className="space-y-section md:min-h-0 md:flex-1 md:overflow-y-auto">{children}</div>;
}

export function Fact({ label, value }: { label: string; value: ReactNode }) {
    return (
        <div className="min-w-0">
            <dt className="text-xs text-content-muted">{label}</dt>
            <dd className="break-words text-sm text-content-emphasis">{value}</dd>
        </div>
    );
}

/** What stands under a list read a page at a time: the search and the filter know only the rows read so far. */
export function MoreRows({ id, shown, loading, onMore }: { id: string; shown: number; loading: boolean; onMore: () => void }) {
    const t = useTranslations('modules.erp.saft');
    return (
        <div className="flex flex-col items-center gap-compact pt-default">
            <p className="text-center text-sm text-content-muted">{t('loadedOnly', { count: shown })}</p>
            <Button variant="secondary" onClick={onMore} loading={loading} disabled={loading} id={id}>
                {t('showMore')}
            </Button>
        </div>
    );
}
