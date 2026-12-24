'use client';

/**
 * The form fields and page parts the financial-statement screens share
 * (Inflect Business P18.3): a picker, a day, a reference with its file
 * checksum, a titled section and a labelled fact.
 */
import { useMemo, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Card } from '@/components/ui/card';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Heading } from '@/components/ui/typography';
import { isStatementRef, isStatementSha } from '@/lib/erp/statements/statements-ui';

export function ChoiceField({
    id,
    label,
    description,
    options,
    value,
    onChange,
    search = false,
}: {
    id: string;
    label: string;
    description?: string;
    options: ReadonlyArray<{ value: string; label: string }>;
    value: string;
    onChange: (value: string) => void;
    search?: boolean;
}) {
    const list = useMemo<ComboboxOption[]>(() => options.map((o) => ({ value: o.value, label: o.label })), [options]);
    return (
        <FormField label={label} description={description} required>
            <Combobox
                id={id}
                hideSearch={!search}
                options={list}
                selected={list.find((o) => o.value === value) ?? null}
                // Choosing the chosen one again keeps it: a required field is never emptied by a click.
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

export function DayField({
    id,
    label,
    description,
    value,
    onChange,
    from,
    to,
}: {
    id: string;
    label: string;
    description?: string;
    value: string;
    onChange: (value: string) => void;
    /** The first and last day the server would take. */
    from?: string;
    to?: string;
}) {
    const before = from ? parseYMD(from) : null;
    const after = to ? parseYMD(to) : null;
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

export interface Paper {
    ref: string;
    sha: string;
}
export const NO_PAPER: Paper = { ref: '', sha: '' };
export const isPaper = (paper: Paper) => isStatementRef(paper.ref) && isStatementSha(paper.sha);

/** Where a paper is kept: one line, no free text. */
export function ReferenceField({ id, label, description, value, onChange }: { id: string; label: string; description?: string; value: string; onChange: (value: string) => void }) {
    const t = useTranslations('modules.erp.financialStatements');
    return (
        <FormField label={label} description={description} error={value.trim() !== '' && !isStatementRef(value) ? t('paper.badRef') : undefined} required>
            <Input id={id} value={value} maxLength={120} onChange={(e) => onChange(e.target.value)} />
        </FormField>
    );
}

/** A paper kept outside Inflect: where it is, and the checksum of its file. */
export function PaperFields({ id, title, value, onChange }: { id: string; title: string; value: Paper; onChange: (value: Paper) => void }) {
    const t = useTranslations('modules.erp.financialStatements');
    return (
        <div role="group" aria-labelledby={`${id}-title`} className="space-y-compact">
            <p id={`${id}-title`} className="text-sm font-medium text-content-emphasis">{title}</p>
            <ReferenceField id={`${id}-ref`} label={t('paper.ref')} value={value.ref} onChange={(ref) => onChange({ ...value, ref })} />
            <FormField
                label={t('paper.sha')}
                description={t('paper.shaDesc')}
                error={value.sha.trim() !== '' && !isStatementSha(value.sha) ? t('paper.badSha') : undefined}
                required
            >
                <Input id={`${id}-sha`} className="font-mono" value={value.sha} maxLength={70} onChange={(e) => onChange({ ...value, sha: e.target.value })} />
            </FormField>
        </div>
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
