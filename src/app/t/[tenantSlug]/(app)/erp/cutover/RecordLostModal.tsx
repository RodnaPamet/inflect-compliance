'use client';

/** Something the restored copy lost that the operator's list does not name (Inflect Business P27). */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { isEffectRef } from '@/lib/erp/cutover/cutover-ui';
import { ERP_LOST_DOCUMENT_KINDS, ERP_LOST_DOCUMENT_VOIDS, ERP_LOST_EFFECT_KINDS, ERP_NUMBER_MAX, type ErpLostEffectKind } from '@/lib/erp/restore-hold';
import { ActModal } from '../_shared/ActModal';
import { ChoiceField, DayField } from '../close/fields';
import type { CutoverBookOption } from './filter-defs';
import { useCutoverSend } from './use-cutover-send';

export function RecordLostModal({ books, lostBooks, onClose, onDone, onStale, onRefused }: {
    books: readonly CutoverBookOption[];
    /** Books made after the restore point: only the operator's list still names them. */
    lostBooks: readonly { id: string; label: string }[];
    onClose: () => void;
    onDone: () => void;
    onStale: () => void;
    onRefused: () => void;
}) {
    const t = useTranslations('modules');
    const act = useCutoverSend(onStale, onRefused);
    const [kind, setKind] = useState<ErpLostEffectKind>('SALES_DOCUMENT');
    const bookOptions = [...books.map((b) => ({ value: b.id, label: `${b.code} · ${b.entityLabel}` })), ...lostBooks.map((b) => ({ value: b.id, label: b.label }))];
    const [bookId, setBookId] = useState(bookOptions.length === 1 ? bookOptions[0].value : '');
    const [reference, setReference] = useState('');
    const [source, setSource] = useState('');
    const [day, setDay] = useState('');
    const [number, setNumber] = useState('');
    const [documentKind, setDocumentKind] = useState('');
    const [voidCode, setVoidCode] = useState('');

    const isDocument = kind === 'SALES_DOCUMENT';
    const documentNumber = /^\d{1,10}$/.test(number.trim()) ? Number(number.trim()) : 0;
    const ready = bookId !== '' && day !== '' && isEffectRef(reference) && isEffectRef(source) && (!isDocument || (documentNumber > 0 && documentNumber <= ERP_NUMBER_MAX && documentKind !== ''));

    async function submit() {
        const done = await act.send('/erp/lost-effects', {
            kind,
            bookId,
            reference: reference.trim(),
            sourceReference: source.trim(),
            day,
            ...(isDocument ? { documentNumber, documentKind, ...(voidCode ? { voidCode } : {}) } : {}),
        });
        if (done) onDone();
    }

    return (
        <ActModal
            id="erp-restore-record"
            title={t('erp.cutover.lost.newTitle')}
            description={t('erp.cutover.lost.newDescription')}
            confirm={t('erp.cutover.lost.newConfirm')}
            act={act}
            disabled={!ready}
            onConfirm={() => void submit()}
            onClose={onClose}
        >
            <ChoiceField
                id="erp-restore-record-kind"
                label={t('erp.cutover.lost.colKind')}
                options={ERP_LOST_EFFECT_KINDS.map((value) => ({ value, label: t(`erp.cutover.lostKind.${value}`) }))}
                value={kind}
                onChange={(value) => setKind(value as ErpLostEffectKind)}
            />
            <ChoiceField id="erp-restore-record-book" label={t('erp.cutover.lost.colBook')} options={bookOptions} value={bookId} onChange={setBookId} />
            <DayField id="erp-restore-record-day" label={t('erp.cutover.lost.colDay')} value={day} onChange={setDay} />
            {isDocument && (
                <>
                    <ChoiceField
                        id="erp-restore-record-document"
                        label={t('erp.cutover.lost.documentKind')}
                        options={ERP_LOST_DOCUMENT_KINDS.map((value) => ({ value, label: t(`erp.cutover.documentKind.${value}`) }))}
                        value={documentKind}
                        onChange={setDocumentKind}
                    />
                    <FormField label={t('erp.cutover.lost.documentNumber')} required>
                        <Input id="erp-restore-record-number" inputMode="numeric" value={number} maxLength={10} onChange={(e) => setNumber(e.target.value)} />
                    </FormField>
                </>
            )}
            <FormField label={t('erp.cutover.lost.reference')} description={t(`erp.cutover.referenceHint.${kind}`)} required>
                <Input id="erp-restore-record-reference" value={reference} maxLength={80} onChange={(e) => setReference(e.target.value)} />
            </FormField>
            <FormField label={t('erp.cutover.lost.source')} description={t(`erp.cutover.sourceHint.${kind}`)} required>
                <Input id="erp-restore-record-source" value={source} maxLength={80} onChange={(e) => setSource(e.target.value)} />
            </FormField>
            {isDocument && (
                <ChoiceField
                    id="erp-restore-record-void"
                    label={t('erp.cutover.lost.voided')}
                    description={t('erp.cutover.lost.voidedHint')}
                    options={ERP_LOST_DOCUMENT_VOIDS.map((value) => ({ value, label: t(`erp.cutover.voidCode.${value}`) }))}
                    value={voidCode}
                    onChange={setVoidCode}
                    required={false}
                />
            )}
        </ActModal>
    );
}
