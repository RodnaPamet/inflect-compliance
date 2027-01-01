'use client';

/**
 * Upload a supplier's bill: the file and whose it is. What the file says is
 * checked by another person on the bill's own page. The same file again
 * answers with the bill that exists, and nothing is entered twice.
 */
import { useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { FileDropzone, type FileDropzoneHandle } from '@/components/ui/FileDropzone';
import { FormField } from '@/components/ui/form-field';
import { BILL_FILE_ACCEPT, BILL_FILE_MAX_MB, BILLS_PATH, supplierPickerPath } from '@/lib/erp/bills-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { PartyFormModal } from '../_parties/PartyFormModal';
import { ActModal } from '../_shared/ActModal';
import { useDocAct } from '../_shared/use-doc-act';
import { useErpT } from '../_shared/use-erp-ui';
import { RecordPicker } from '../sales-orders/RecordPicker';
import type { Picked } from '../sales-orders/sales-orders-ui';
import { CAPTURE_REFUSALS } from './refusals';

interface SupplierOption { id: string; legalName: string; supplierNumber?: number }
const supplierOption = (s: SupplierOption): Picked => ({ value: s.id, label: s.legalName });

/** The dropzone only holds the file here: the form sends it with the supplier. */
const heldByTheForm = () => Promise.resolve();

export function CaptureBillModal({ bookId, today, onClose, onDone }: {
    bookId: string;
    today: string;
    onClose: () => void;
    onDone: (billId: string, sameFile: boolean) => void;
}) {
    const t = useErpT();
    const zone = useRef<FileDropzoneHandle>(null);
    const act = useDocAct('bill', CAPTURE_REFUSALS);
    const [supplier, setSupplier] = useState<Picked | null>(null);
    const [adding, setAdding] = useState(false);
    // A new supplier's numbers may count from the day the books begin.
    const book = useTenantSWR<{ periods: Array<{ startsOn: string }> }>(`/erp/books/${bookId}`);
    const bookFirstDay = book.data?.periods[0]?.startsOn.slice(0, 10) ?? `${today.slice(0, 4)}-01-01`;

    const submit = async () => {
        const file = zone.current?.getEntries().find((e) => e.status === 'queued')?.file;
        if (!file) return act.setError(t('erp.bills.capture.chooseFile'));
        if (!supplier) return act.setError(t('erp.bills.capture.chooseSupplier'));
        const form = new FormData();
        form.set('file', file);
        form.set('bookId', bookId);
        form.set('supplierId', supplier.value);
        form.set('commandId', act.commandId);
        const answer = await act.send<{ bill: { id: string }; sameFile: boolean }>(BILLS_PATH, form);
        if (answer) onDone(answer.bill.id, answer.sameFile);
    };

    return (
        <>
            <ActModal
                id="erp-bill-capture"
                title={t('erp.bills.capture.title')}
                description={t('erp.bills.capture.description')}
                confirm={t('erp.bills.capture.confirm')}
                act={act}
                onConfirm={() => void submit()}
                onClose={onClose}
            >
                <FormField label={t('erp.bills.capture.file')} required>
                    <FileDropzone
                        ref={zone}
                        inputId="erp-bill-capture-file"
                        accept={BILL_FILE_ACCEPT}
                        maxFileSizeMB={BILL_FILE_MAX_MB}
                        multiple={false}
                        autoStart={false}
                        compact
                        disabled={act.saving}
                        hint={t('erp.bills.capture.fileHint')}
                        onPick={() => act.setError(null)}
                        onUpload={heldByTheForm}
                    />
                </FormField>
                <FormField label={t('erp.bills.capture.supplier')} required>
                    <RecordPicker<SupplierOption>
                        id="erp-bill-capture-supplier"
                        pathFor={supplierPickerPath}
                        optionOf={supplierOption}
                        selected={supplier}
                        onSelect={(next) => {
                            act.setError(null);
                            setSupplier(next);
                        }}
                        placeholder={t('erp.bills.capture.supplierPlaceholder')}
                        searchPlaceholder={t('erp.bills.capture.supplierSearch')}
                    />
                </FormField>
                <Button variant="secondary" size="sm" icon={<Plus />} onClick={() => setAdding(true)} disabled={act.saving} id="erp-bill-capture-new-supplier">
                    {t('erp.bills.capture.newSupplier')}
                </Button>
            </ActModal>
            {adding && (
                <PartyFormModal
                    partyKind="SUPPLIER"
                    bookId={bookId}
                    bookFirstDay={bookFirstDay}
                    onClose={() => setAdding(false)}
                    onDone={(party) => {
                        setAdding(false);
                        act.setError(null);
                        setSupplier({ value: party.id, label: party.legalName });
                    }}
                />
            )}
        </>
    );
}
