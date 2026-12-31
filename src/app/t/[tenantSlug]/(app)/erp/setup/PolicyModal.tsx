'use client';

/**
 * VAT and numbering (Inflect Business): whether the company is registered, from
 * which day, and the numbers its invoices and its protocols continue from. The
 * change is a new version that another person approves. Any other numbering the
 * company already has goes along unchanged.
 */
import { useState } from 'react';
import {
    bookPath, numberPreview, policyBody, policyFormOf, takenDays,
    type PolicyField, type PolicyForm, type SetupBook, type SetupPolicy,
} from '@/lib/erp/setup-ui';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { ActModal } from '../_shared/ActModal';
import { useDocAct, type DocRefusal } from '../_shared/use-doc-act';
import { useErpT } from '../_shared/use-erp-ui';
import { DateField, PickField } from './fields';
import { useFieldRefusal } from './use-field-refusal';

const FIELDS: readonly PolicyField[] = ['effectiveFrom', 'effectiveTaken', 'invoice', 'protocol'];
const REFUSALS = {
    ERP_BOOK_ARCHIVED: 'erp.setup.refusal.ERP_BOOK_ARCHIVED',
    ERP_SERIES_DIGITS_ONLY: 'erp.setup.refusal.ERP_SERIES_DIGITS_ONLY',
} as const;

export function PolicyModal({ book, basis, onClose, onDone }: {
    book: SetupBook;
    /** The settings this version changes; null for the first ones. */
    basis: SetupPolicy | null;
    onClose: () => void;
    onDone: (message: string) => void;
}) {
    const t = useErpT();
    const [form, setForm] = useState<PolicyForm>(() => policyFormOf(book, basis));
    const field = useFieldRefusal('policy', FIELDS);
    const explain = (refusal: DocRefusal) =>
        refusal.reason === 'ERP_FIELD_INVALID' && refusal.details?.field === 'documentSeries' ? t('erp.setup.refusal.ERP_SERIES_DIGITS_ONLY') : field.explain(refusal);
    const act = useDocAct('erp-policy', REFUSALS, { explain });
    const change = (patch: Partial<PolicyForm>) => {
        field.clear();
        setForm((current) => ({ ...current, ...patch }));
    };

    async function save() {
        const built = policyBody(form, basis, takenDays(book));
        if (!built.ok) {
            act.setError(field.point(built.field));
            return;
        }
        if (await act.send(`${bookPath(book.id)}/policies`, built.body)) onDone(t('erp.setup.policy.done'));
    }

    const numberField = (key: 'invoice' | 'protocol', kind: 'INVOICE' | 'PROTOCOL') => {
        const preview = numberPreview(form[key], basis, kind);
        return (
            <FormField
                label={t(`erp.setup.policy.${key}`)}
                description={preview ? t('erp.setup.policy.preview', { number: preview }) : t(`erp.setup.policy.${key}Hint`)}
                error={field.errorOf(key)}
                required
            >
                <Input id={`erp-setup-policy-${key}`} value={form[key]} onChange={(e) => change({ [key]: e.target.value })} maxLength={14} inputMode="numeric" autoComplete="off" />
            </FormField>
        );
    };

    return (
        <ActModal
            id="erp-setup-policy-form"
            title={t('erp.setup.policy.title')}
            description={t('erp.setup.policy.description')}
            confirm={t('erp.setup.policy.confirm')}
            act={act}
            onConfirm={() => void save()}
            onClose={onClose}
        >
            <PickField
                id="erp-setup-policy-vat"
                label={t('erp.setup.policy.vatStatus')}
                options={(['REGISTERED', 'NOT_REGISTERED'] as const).map((value) => ({ value, label: t(`erp.setup.vatStatus.${value}`) }))}
                value={form.vatStatus}
                onChange={(value) => change({ vatStatus: value === 'NOT_REGISTERED' ? 'NOT_REGISTERED' : 'REGISTERED' })}
            />
            <DateField
                id="erp-setup-policy-from"
                label={t('erp.setup.policy.effectiveFrom')}
                description={t('erp.setup.policy.effectiveFromHint')}
                error={field.errorOf('effectiveFrom') ?? field.errorOf('effectiveTaken')}
                value={form.effectiveFrom}
                onChange={(effectiveFrom) => change({ effectiveFrom })}
            />
            <p className="text-sm text-content-muted">{t('erp.setup.policy.numbering')}</p>
            {numberField('invoice', 'INVOICE')}
            {numberField('protocol', 'PROTOCOL')}
        </ActModal>
    );
}
