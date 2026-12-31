'use client';

/** Void a document that was issued by mistake and has gone nowhere yet: its number stays used, and the document reads as void. */
import { useCallback, useMemo, useState } from 'react';
import { INVOICES_PATH, invoiceRefusalKey, VOID_CODES, type InvoiceDocument } from '@/lib/erp/invoices-ui';
import { ActModal } from '../../_shared/ActModal';
import { useDocAct, type DocRefusal } from '../../_shared/use-doc-act';
import { useErpT } from '../../_shared/use-erp-ui';
import { ChoiceField } from '../../tax/fields';

const NO_REFUSALS: Readonly<Record<string, string>> = {};

export function VoidInvoiceModal({ document, onClose, onDone, onStale }: {
    document: Pick<InvoiceDocument, 'id' | 'version' | 'documentNumber'>;
    onClose: () => void;
    onDone: () => void;
    onStale: () => void;
}) {
    const t = useErpT();
    const [voidCode, setVoidCode] = useState('');
    const explain = useCallback(
        (refusal: DocRefusal) => {
            const key = invoiceRefusalKey(refusal.reason, refusal.details);
            return key ? t(key) : null;
        },
        [t],
    );
    const act = useDocAct('invoice-void', NO_REFUSALS, { explain, onStale });
    const codes = useMemo(() => VOID_CODES.map((c) => ({ value: c, label: t(`erp.invoices.voidCode.${c}`) })), [t]);
    return (
        <ActModal
            id="erp-invoice-void"
            title={t('erp.invoices.void.title', { number: document.documentNumber ?? '' })}
            description={t('erp.invoices.void.desc')}
            confirm={t('erp.invoices.void.confirm')}
            danger
            act={act}
            disabled={!voidCode}
            onConfirm={() => {
                void act.send(`${INVOICES_PATH}/${document.id}/void`, { expectedVersion: document.version, voidCode }).then((done) => {
                    if (done) onDone();
                });
            }}
            onClose={onClose}
        >
            <ChoiceField id="erp-invoice-void-code" label={t('erp.invoices.void.reason')} options={codes} value={voidCode} onChange={setVoidCode} />
        </ActModal>
    );
}
