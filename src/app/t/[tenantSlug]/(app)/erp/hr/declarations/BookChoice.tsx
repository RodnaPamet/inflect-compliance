'use client';

/** Whose declarations these are, asked only where there is more than one employer (Inflect Business P24). */
import { Combobox } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import type { PayrollBook } from '@/app-layer/usecases/erp/hr/payroll/setup';
import { useHrT } from '../use-hr-ui';

/** Keeps the address in step with what is on screen, without a new visit. */
export function writeUrl(changes: Readonly<Record<string, string | null>>): void {
    const url = new URL(window.location.href);
    for (const [key, value] of Object.entries(changes)) {
        if (value === null) url.searchParams.delete(key);
        else url.searchParams.set(key, value);
    }
    window.history.replaceState(window.history.state, '', url.toString());
}

export function BookChoice({ books, bookId, onChange }: { books: readonly PayrollBook[]; bookId: string; onChange: (bookId: string) => void }) {
    const t = useHrT();
    const options = books.map((b) => ({ value: b.id, label: t('erp.payroll.book.option', { code: b.code, name: b.name }) }));
    if (books.length < 2) return null;
    return (
        <FormField label={t('erp.payroll.book.label')} className="max-w-md">
            <Combobox
                id="erp-declarations-book"
                hideSearch
                matchTriggerWidth
                buttonProps={{ className: 'w-full' }}
                options={options}
                selected={options.find((o) => o.value === bookId) ?? null}
                setSelected={(option) => {
                    if (!option) return;
                    writeUrl({ book: option.value });
                    onChange(option.value);
                }}
                caret
            />
        </FormField>
    );
}
