'use client';

/** What the invoice form and the note form share: where a missing part is said, and the days. */
import { useState, type ReactNode } from 'react';
import {
    dueDayOf, emptyLine, fieldOfMissing, issueDayOf, type Built, type DocumentDays, type InvoiceKind, type InvoiceLineDraft,
} from '@/lib/erp/invoices-ui';
import { useErpT } from '../_shared/use-erp-ui';
import { DayField } from '../tax/fields';

/** A field with the sentence that says what it still needs under it. */
export function WithProblem({ problem, children }: { problem?: string | null; children: ReactNode }) {
    return (
        <div className="space-y-tight">
            {children}
            {problem && (
                <p className="text-xs text-content-error" role="alert">
                    {problem}
                </p>
            )}
        </div>
    );
}

export interface FormProblem {
    readonly field: string;
    readonly line?: number;
    readonly text: string;
}

/**
 * The first part a form still needs, said beside its field, with the field
 * brought into view and focused.
 */
export function useFormProblem(id: string) {
    const t = useErpT();
    const [problem, setProblem] = useState<FormProblem | null>(null);
    const show = (built: Extract<Built<unknown>, { ok: false }>) => {
        const field = fieldOfMissing(built.missing);
        setProblem({ field, line: built.line, text: t(`erp.invoices.missing.${built.missing}`) });
        const target = document.getElementById(built.line === undefined ? `${id}-${field}` : `${id}-line-${built.line}-${field}`);
        target?.scrollIntoView?.({ block: 'center' });
        target?.focus();
    };
    const at = (field: string, line?: number) => (problem && problem.field === field && problem.line === line ? problem.text : null);
    return { at, show, clear: () => setProblem(null) };
}

/** The lines of a document while they are typed. */
export function useLineDrafts(first: () => InvoiceLineDraft[], unit: string) {
    const [lines, setLines] = useState(first);
    const [added, setAdded] = useState(0);
    return {
        lines,
        change: (key: string, patch: Partial<InvoiceLineDraft>) => setLines((now) => now.map((l) => (l.key === key ? { ...l, ...patch } : l))),
        remove: (key: string) => setLines((now) => now.filter((l) => l.key !== key)),
        add: () => {
            setAdded(added + 1);
            setLines((now) => [...now, emptyLine(`added-${added + 1}`, unit)]);
        },
    };
}

/** The tax point, the day of issue and, where money is owed, the day it is due. */
export function DaysFields({ id, days, kind, today, notBefore, problemAt, onChange }: {
    id: string;
    days: DocumentDays;
    kind: InvoiceKind;
    today: string;
    /** A note is about something that happened after its invoice. */
    notBefore?: string;
    problemAt: (field: string) => string | null;
    onChange: (patch: Partial<DocumentDays>) => void;
}) {
    const t = useErpT();
    const issueDay = issueDayOf(days, today, kind);
    return (
        <div className="grid grid-cols-1 gap-default md:grid-cols-3">
            <WithProblem problem={problemAt('taxPointDay')}>
                <DayField
                    id={`${id}-taxPointDay`}
                    label={t('erp.invoices.field.taxPointDay')}
                    description={t(kind === 'INVOICE' ? 'erp.invoices.form.taxPointDesc' : 'erp.invoices.note.taxPointDesc')}
                    value={days.taxPointDay}
                    onChange={(taxPointDay) => onChange({ taxPointDay })}
                    before={notBefore}
                />
            </WithProblem>
            <WithProblem problem={problemAt('issueDay')}>
                <DayField
                    id={`${id}-issueDay`}
                    label={t('erp.invoices.field.issueDay')}
                    description={t('erp.invoices.form.issueDayDesc')}
                    value={issueDay}
                    onChange={(day) => onChange({ issueDay: day })}
                    before={days.taxPointDay || undefined}
                />
            </WithProblem>
            {kind !== 'CREDIT_NOTE' && (
                <WithProblem problem={problemAt('dueDay')}>
                    <DayField
                        id={`${id}-dueDay`}
                        label={t('erp.invoices.field.dueDay')}
                        description={t('erp.invoices.form.dueDayDesc')}
                        value={dueDayOf(days, today, kind)}
                        onChange={(day) => onChange({ dueDay: day })}
                        before={issueDay || undefined}
                    />
                </WithProblem>
            )}
        </div>
    );
}

