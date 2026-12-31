'use client';

/**
 * A new company's books (Inflect Business): the name, the ЕИК, the VAT number
 * and the first month. The short code is made for the person and shown only
 * when they ask for it or when another company already has it.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { useLocale } from 'next-intl';
import { bookBody, BOOKS_PATH, firstMonthChoice, freeBookCode, monthText, vatNumberShown, type BookField, type BookForm } from '@/lib/erp/setup-ui';
import { ActModal } from '../_shared/ActModal';
import { useDocAct, type DocRefusal } from '../_shared/use-doc-act';
import { useErpT } from '../_shared/use-erp-ui';
import { PickField } from './fields';
import { useFieldRefusal } from './use-field-refusal';

const FIELDS: readonly BookField[] = ['entityLabel', 'taxpayerId', 'vatNumber', 'openingPeriod', 'code'];
const REFUSALS = {};

export function BookModal({ today, takenCodes, onClose, onDone }: {
    today: string;
    takenCodes: readonly string[];
    onClose: () => void;
    onDone: (book: { id: string; entityLabel: string }) => void;
}) {
    const t = useErpT();
    const locale = useLocale();
    const months = firstMonthChoice(today);
    const [form, setForm] = useState<BookForm>({
        entityLabel: '', taxpayerId: '', registered: true, vatNumber: null, openingPeriod: months.usual, code: freeBookCode(takenCodes),
    });
    const [more, setMore] = useState(false);
    const field = useFieldRefusal('book', FIELDS);
    const explain = (refusal: DocRefusal) => {
        if (refusal.reason === 'ERP_BOOK_CODE_TAKEN') {
            setMore(true);
            return t('erp.setup.refusal.ERP_BOOK_CODE_TAKEN');
        }
        if (refusal.reason === 'ERP_FIELD_INVALID' && refusal.details?.field === 'code') setMore(true);
        return field.explain(refusal);
    };
    const act = useDocAct('erp-book', REFUSALS, { explain });
    const change = (patch: Partial<BookForm>) => {
        field.clear();
        setForm((current) => ({ ...current, ...patch }));
    };

    async function save() {
        const built = bookBody(form);
        if (!built.ok) {
            if (built.field === 'code') setMore(true);
            act.setError(field.point(built.field));
            return;
        }
        const book = await act.send<{ id: string; entityLabel: string }>(BOOKS_PATH, built.body);
        if (book) onDone(book);
    }

    return (
        <ActModal
            id="erp-setup-book"
            title={t('erp.setup.book.title')}
            description={t('erp.setup.book.description')}
            confirm={t('erp.setup.book.confirm')}
            act={act}
            onConfirm={() => void save()}
            onClose={onClose}
        >
            <FormField label={t('erp.setup.book.entityLabel')} description={t('erp.setup.book.entityLabelHint')} error={field.errorOf('entityLabel')} required>
                <Input id="erp-setup-book-name" value={form.entityLabel} onChange={(e) => change({ entityLabel: e.target.value })} maxLength={200} autoComplete="organization" />
            </FormField>
            <FormField label={t('erp.setup.book.taxpayerId')} error={field.errorOf('taxpayerId')} required>
                <Input id="erp-setup-book-eik" value={form.taxpayerId} onChange={(e) => change({ taxpayerId: e.target.value })} maxLength={20} inputMode="numeric" autoComplete="off" />
            </FormField>
            <PickField
                id="erp-setup-book-registered"
                label={t('erp.setup.book.registered')}
                options={[{ value: 'yes', label: t('erp.setup.book.yes') }, { value: 'no', label: t('erp.setup.book.no') }]}
                value={form.registered ? 'yes' : 'no'}
                onChange={(value) => change({ registered: value === 'yes' })}
            />
            {form.registered && (
                <FormField label={t('erp.setup.book.vatNumber')} description={t('erp.setup.book.vatNumberHint')} error={field.errorOf('vatNumber')} required>
                    <Input id="erp-setup-book-vat" value={vatNumberShown(form)} onChange={(e) => change({ vatNumber: e.target.value })} maxLength={20} autoComplete="off" />
                </FormField>
            )}
            <PickField
                id="erp-setup-book-month"
                label={t('erp.setup.book.openingPeriod')}
                description={t('erp.setup.book.openingPeriodHint')}
                error={field.errorOf('openingPeriod')}
                options={months.months.map((m) => ({
                    value: m,
                    label: m === months.trial ? t('erp.setup.book.trialMonth', { month: monthText(m, locale) }) : monthText(m, locale),
                }))}
                value={form.openingPeriod}
                onChange={(openingPeriod) => change({ openingPeriod })}
            />
            {more ? (
                <FormField label={t('erp.setup.book.code')} description={t('erp.setup.book.codeHint')} error={field.errorOf('code')} required>
                    <Input id="erp-setup-book-code" value={form.code} onChange={(e) => change({ code: e.target.value })} maxLength={12} autoComplete="off" />
                </FormField>
            ) : (
                <Button variant="ghost" size="sm" onClick={() => setMore(true)} aria-expanded={false} id="erp-setup-book-more">
                    {t('erp.setup.book.more')}
                </Button>
            )}
        </ActModal>
    );
}
