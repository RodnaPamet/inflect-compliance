'use client';

/** Draw up the cancellation protocol of a voided document, naming the one issued in its place, if there is one. */
import { useCallback, useMemo, useState } from 'react';
import { formatDate } from '@inflect/ui/lib/format-date';
import { protocolOptional } from '@/lib/erp/cancellation';
import { cancellationPath, invoiceRefusalKey, type InvoiceCancellation, type InvoiceDocument } from '@/lib/erp/invoices-ui';
import { ActModal } from '../../_shared/ActModal';
import { useDocAct, type DocRefusal } from '../../_shared/use-doc-act';
import { useErpT } from '../../_shared/use-erp-ui';
import { ChoiceField } from '../../tax/fields';

const NO_REFUSALS: Readonly<Record<string, string>> = {};
const NONE = 'none';

export function CancellationModal({ document, cancellation, onClose, onDone, onStale }: {
    document: Pick<InvoiceDocument, 'id' | 'version' | 'documentNumber' | 'issueDay' | 'cancelProtocolDay'>;
    cancellation: InvoiceCancellation;
    onClose: () => void;
    onDone: () => void;
    onStale: () => void;
}) {
    const t = useErpT();
    const [chosen, setChosen] = useState(cancellation.replacement?.id ?? (document.cancelProtocolDay ? NONE : ''));
    const explain = useCallback(
        (refusal: DocRefusal) => {
            const key = invoiceRefusalKey(refusal.reason, refusal.details);
            return key ? t(key) : null;
        },
        [t],
    );
    const act = useDocAct('invoice-cancellation', NO_REFUSALS, { explain, onStale });
    const offered = useMemo(() => {
        const { replacement, candidates } = cancellation;
        return replacement && !candidates.some((c) => c.id === replacement.id) ? [replacement, ...candidates] : candidates;
    }, [cancellation]);
    const options = useMemo(
        () => [
            { value: NONE, label: t('erp.invoices.cancellation.none') },
            ...offered.map((c) => ({
                value: c.id, label: t('erp.invoices.cancellation.option', { number: c.documentNumber ?? '', day: formatDate(c.issueDay), customer: c.buyerName }),
            })),
        ],
        [offered, t],
    );
    const sameDay = protocolOptional(document.issueDay, offered.find((c) => c.id === chosen)?.issueDay ?? null);
    return (
        <ActModal
            id="erp-invoice-cancellation"
            title={t('erp.invoices.cancellation.title', { number: document.documentNumber ?? '' })}
            description={t('erp.invoices.cancellation.desc')}
            confirm={t('erp.invoices.cancellation.confirm')}
            act={act}
            disabled={!chosen}
            onConfirm={() => {
                void act
                    .send(cancellationPath(document.id), { expectedVersion: document.version, replacedByDocumentId: chosen === NONE ? null : chosen })
                    .then((done) => {
                        if (done) onDone();
                    });
            }}
            onClose={onClose}
        >
            <div className="space-y-default">
                <ChoiceField
                    id="erp-invoice-cancellation-replacement"
                    label={t('erp.invoices.cancellation.replacement')}
                    description={cancellation.candidatesTruncated ? t('erp.invoices.cancellation.more', { count: cancellation.candidates.length }) : undefined}
                    options={options}
                    value={chosen}
                    onChange={setChosen}
                    search
                />
                {sameDay && <p className="text-sm text-content-muted" id="erp-invoice-cancellation-same-day">{t('erp.invoices.cancellation.sameDay')}</p>}
            </div>
        </ActModal>
    );
}
