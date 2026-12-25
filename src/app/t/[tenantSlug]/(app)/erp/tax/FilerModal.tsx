'use client';

/**
 * Who files the returns of a book (Inflect Business P17), as the files name
 * them. The details are replaced as a whole. The personal number is never
 * shown again, so it is typed on every change.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import type { TaxFilerWire } from '@/lib/erp/tax-ui';
import { ChoiceField } from './fields';
import { TaxFormModal } from './TaxFormModal';
import { useTaxSend } from './use-tax-send';

const CAPACITIES = ['A', 'R'] as const;
/** The text fields in the order of the form, each with its longest length. */
const FIELDS = [
    { field: 'legalName', max: 150 },
    { field: 'address', max: 200 },
    { field: 'submitterName', max: 150 },
    { field: 'submitterId', max: 10 },
    { field: 'submitterCity', max: 50 },
    { field: 'submitterPostcode', max: 4 },
    { field: 'submitterAddress', max: 150 },
] as const;

export function FilerModal({
    bookId,
    filer,
    onClose,
    onDone,
    onStale,
}: {
    bookId: string;
    filer: TaxFilerWire['filer'];
    onClose: () => void;
    onDone: () => void;
    onStale: () => void;
}) {
    const t = useTranslations('modules');
    const { saving, error, setError, send } = useTaxSend(onStale);
    const [form, setForm] = useState({
        legalName: filer?.legalName ?? '',
        address: filer?.address ?? '',
        submitterName: filer?.submitterName ?? '',
        submitterId: '',
        submitterCity: filer?.submitterCity ?? '',
        submitterPostcode: filer?.submitterPostcode ?? '',
        submitterAddress: filer?.submitterAddress ?? '',
        submitterCapacity: filer?.submitterCapacity ?? '',
    });

    async function submit() {
        const typed = Object.fromEntries(Object.entries(form).map(([field, value]) => [field, value.trim()])) as typeof form;
        if (Object.values(typed).some((value) => !value)) {
            setError(t('erp.tax.need.filer'));
            return;
        }
        if (!/^\d{10}$/.test(typed.submitterId) || !/^\d{4}$/.test(typed.submitterPostcode)) {
            setError(t('erp.tax.need.filerNumbers'));
            return;
        }
        const done = await send('/erp/tax/filer-profile', { bookId, expectedRevision: filer?.revision ?? 0, filer: typed }, 'PUT');
        if (done) onDone();
    }

    return (
        <TaxFormModal
            id="erp-tax-filer-form"
            title={t('erp.tax.filer.title')}
            description={t('erp.tax.filer.description')}
            confirmLabel={t('erp.tax.filer.confirm')}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            <div className="grid grid-cols-1 gap-compact md:grid-cols-2">
                {FIELDS.map(({ field, max }) => (
                    <FormField
                        key={field}
                        label={t(`erp.tax.filer.${field}`)}
                        description={field === 'submitterId' ? t('erp.tax.filer.submitterIdHint') : undefined}
                        required
                    >
                        <Input
                            id={`erp-tax-filer-${field}`}
                            inputMode={field === 'submitterId' || field === 'submitterPostcode' ? 'numeric' : undefined}
                            value={form[field]}
                            onChange={(e) => setForm((current) => ({ ...current, [field]: e.target.value }))}
                            maxLength={max}
                            autoComplete="off"
                        />
                    </FormField>
                ))}
                <ChoiceField
                    id="erp-tax-filer-capacity"
                    label={t('erp.tax.filer.submitterCapacity')}
                    options={CAPACITIES.map((c) => ({ value: c, label: t(`erp.tax.filer.capacity.${c}`) }))}
                    value={form.submitterCapacity}
                    onChange={(submitterCapacity) => setForm((current) => ({ ...current, submitterCapacity }))}
                />
            </div>
        </TaxFormModal>
    );
}
