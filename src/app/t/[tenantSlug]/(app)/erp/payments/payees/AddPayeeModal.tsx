'use client';

/**
 * Add a payee (Inflect Business P21): who holds the account, its number and
 * the bank's code. Nothing is paid to it until somebody else has verified it.
 * The same input sent again keeps its command id, so a lost answer finds the
 * payee rather than entering a second one.
 */
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { commandFor, EMPTY_PAYEE_FORM, payeeBody, payeeKindOf, type PayeeForm, type PayeeWire, type SentCommand } from '@/lib/erp/payment-master-ui';
import { ERP_PAYEE_KINDS } from '@/lib/erp/payments';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { DialogError } from '../../bank/DialogError';
import { useWholeList } from './use-whole-list';

export function AddPayeeModal({
    bookId,
    payroll,
    open,
    onClose,
    onDone,
}: {
    bookId: string;
    /** An employee is payroll data: offered only to a reader who may name one. */
    payroll: boolean;
    open: boolean;
    onClose: () => void;
    /** The payee was added: its id. */
    onDone: (payeeId: string) => void;
}) {
    const t = useTranslations('modules');
    const apiUrl = useTenantApiUrl();
    const [form, setForm] = useState<PayeeForm>(EMPTY_PAYEE_FORM);
    const [sent, setSent] = useState<SentCommand | null>(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [wasOpen, setWasOpen] = useState(false);

    if (open !== wasOpen) {
        setWasOpen(open);
        if (open) {
            setForm(EMPTY_PAYEE_FORM);
            setSent(null);
            setError(null);
        }
    }

    const supplier = form.payeeKind === 'SUPPLIER';
    const suppliers = useWholeList<{ id: string; legalName: string }>(open && supplier ? '/erp/suppliers?limit=100' : null);
    const supplierOptions: ComboboxOption[] | undefined = useMemo(() => suppliers.items?.map((s) => ({ value: s.id, label: s.legalName })), [suppliers.items]);
    const kindOptions: ComboboxOption[] = ERP_PAYEE_KINDS.filter((k) => payroll || k !== 'EMPLOYEE').map((k) => ({ value: k, label: t(`erp.paymentMaster.payees.kind.${k}`) }));
    const change = (patch: Partial<PayeeForm>) => {
        setForm((f) => ({ ...f, ...patch }));
        setError(null);
    };

    async function submit() {
        const { missing, body } = payeeBody(form);
        if (missing) {
            setError(t(`erp.paymentMaster.payees.need.${missing}`));
            return;
        }
        const command = commandFor(sent, body, 'erp-payee');
        setSent(command);
        setSaving(true);
        setError(null);
        const result = await erpSend<{ payee: PayeeWire }>(apiUrl(`/erp/books/${bookId}/payees`), { ...body, commandId: command.commandId }, t('erp.paymentMaster.payees.addFailed'));
        setSaving(false);
        if (result.ok) onDone(result.body.payee.id);
        else setError(result.message);
    }

    const title = t('erp.paymentMaster.payees.addTitle');
    const description = t('erp.paymentMaster.payees.addDesc');
    return (
        <Modal
            showModal={open}
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={title}
            description={description}
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="space-y-default">
                    <FormField label={t('erp.paymentMaster.payees.kindLabel')} required>
                        <Combobox
                            hideSearch
                            id="erp-payee-kind"
                            options={kindOptions}
                            selected={kindOptions.find((o) => o.value === form.payeeKind) ?? null}
                            setSelected={(o) => change({ payeeKind: payeeKindOf(o?.value) ?? form.payeeKind, supplierId: '' })}
                            matchTriggerWidth
                            buttonProps={{ className: 'w-full' }}
                            caret
                        />
                    </FormField>
                    {supplier && (
                        <FormField label={t('erp.paymentMaster.payees.supplier')} description={suppliers.failed ? t('erp.paymentMaster.payees.suppliersFailed') : undefined} required>
                            <Combobox
                                id="erp-payee-supplier"
                                options={supplierOptions}
                                selected={supplierOptions?.find((o) => o.value === form.supplierId) ?? null}
                                setSelected={(o) => change({ supplierId: o?.value ?? '', ...(o && !form.legalName.trim() ? { legalName: String(o.label) } : {}) })}
                                placeholder={t('erp.paymentMaster.payees.supplierPlaceholder')}
                                matchTriggerWidth
                                buttonProps={{ className: 'w-full' }}
                                caret
                            />
                        </FormField>
                    )}
                    <FormField label={t('erp.paymentMaster.payees.legalName')} description={t('erp.paymentMaster.payees.legalNameDesc')} required>
                        <Input id="erp-payee-name" value={form.legalName} maxLength={200} onChange={(e) => change({ legalName: e.target.value })} />
                    </FormField>
                    <FormField label={t('erp.paymentMaster.payees.iban')} description={t('erp.paymentMaster.payees.ibanDesc')} required>
                        <Input id="erp-payee-new-iban" value={form.iban} maxLength={64} autoComplete="off" spellCheck={false} onChange={(e) => change({ iban: e.target.value })} />
                    </FormField>
                    <FormField label={t('erp.paymentMaster.payees.bic')} description={t('erp.paymentMaster.payees.bicDesc')} required>
                        <Input id="erp-payee-bic" value={form.bic} maxLength={20} autoComplete="off" spellCheck={false} onChange={(e) => change({ bic: e.target.value })} />
                    </FormField>
                    <p className="text-sm text-content-muted">{t('erp.paymentMaster.payees.changedAccount')}</p>
                </div>
            </Modal.Body>
            {error && <DialogError id="erp-payee-add-error">{error}</DialogError>}
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('erp.paymentMaster.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="erp-payee-save">
                        {title}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
