'use client';

/**
 * Add a cash box to a book (Inflect Business P21): its name, its currency,
 * the ledger account its cash is kept in and the person who keeps it. Only
 * the accounts the server would take are offered, and each carries one box.
 */
import { useCallback, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { UserCombobox } from '@/components/ui/user-combobox';
import { cashBoxBody, fitsCashBox, type CashBoxForm, type CashBoxWire, type CashLedgerAccount } from '@/lib/erp/cash-ui';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantApiUrl, useTenantContext } from '@/lib/tenant-context-provider';
import { DialogError } from '../../bank/DialogError';
import { useCashAccounts } from '../cash-parts';

const BLANK: CashBoxForm = { label: '', currency: 'EUR', ledgerAccountId: '', custodianUserId: null };

export function OpenCashBoxModal({
    bookId,
    takenLedgerAccountIds,
    open,
    onClose,
    onDone,
}: {
    bookId: string;
    /** Ledger accounts a box in use is already kept in. */
    takenLedgerAccountIds: readonly string[];
    open: boolean;
    onClose: () => void;
    onDone: (cashBoxId: string) => void;
}) {
    const t = useTranslations('modules');
    const apiUrl = useTenantApiUrl();
    const { tenantSlug } = useTenantContext();
    const [form, setForm] = useState(BLANK);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [wasOpen, setWasOpen] = useState(false);
    if (open && !wasOpen) {
        setWasOpen(true);
        setForm(BLANK);
        setError(null);
    }
    if (!open && wasOpen) setWasOpen(false);

    const currency = form.currency.trim().toUpperCase();
    const taken = takenLedgerAccountIds.join(' ');
    const fits = useCallback((a: CashLedgerAccount) => fitsCashBox(a, currency) && !taken.split(' ').includes(a.id), [currency, taken]);
    const accounts = useCashAccounts(open ? bookId : null, fits);
    const change = (patch: Partial<CashBoxForm>) => {
        setForm((f) => ({ ...f, ...patch }));
        setError(null);
    };

    async function submit() {
        const chosen = accounts.options?.some((o) => o.value === form.ledgerAccountId) ? form.ledgerAccountId : '';
        const request = cashBoxBody({ ...form, ledgerAccountId: chosen });
        if (!request.ok) {
            setError(t(`erp.cash.boxes.need.${request.missing}`));
            return;
        }
        setSaving(true);
        setError(null);
        const result = await erpSend<CashBoxWire>(apiUrl(`/erp/books/${bookId}/cash-boxes`), request.body, t('erp.cash.boxes.addFailed'));
        setSaving(false);
        if (result.ok) onDone(result.body.id);
        else if (result.reason === 'ERP_CASH_BOX_CURRENCY' && typeof result.details?.currency === 'string') {
            setError(t('erp.cash.boxes.bookCurrency', { currency: result.details.currency }));
        } else setError(result.message);
    }

    const title = t('erp.cash.boxes.addTitle');
    const description = t('erp.cash.boxes.addDesc');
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
                    <FormField label={t('erp.cash.boxes.label')} required>
                        <Input id="erp-cash-box-label" value={form.label} maxLength={80} onChange={(e) => change({ label: e.target.value })} />
                    </FormField>
                    <FormField label={t('erp.cash.boxes.currency')} description={t('erp.cash.boxes.currencyDesc')} required>
                        <Input id="erp-cash-box-currency" value={form.currency} maxLength={3} autoComplete="off" onChange={(e) => change({ currency: e.target.value.toUpperCase() })} />
                    </FormField>
                    <FormField label={t('erp.cash.boxes.ledgerAccount')} description={t(`erp.cash.boxes.ledgerAccountDesc.${accounts.state}`)} required>
                        <Combobox
                            id="erp-cash-box-account"
                            options={accounts.options}
                            selected={accounts.options?.find((o) => o.value === form.ledgerAccountId) ?? null}
                            setSelected={(o) => change({ ledgerAccountId: o?.value ?? '' })}
                            placeholder={t('erp.cash.common.chooseAccount')}
                            matchTriggerWidth
                            buttonProps={{ className: 'w-full' }}
                            caret
                        />
                    </FormField>
                    <FormField label={t('erp.cash.boxes.custodian')} description={t('erp.cash.boxes.custodianDesc')} required>
                        <UserCombobox
                            tenantSlug={tenantSlug}
                            id="erp-cash-box-custodian"
                            selectedId={form.custodianUserId}
                            onChange={(userId) => change({ custodianUserId: userId })}
                            placeholder={t('erp.cash.common.choosePerson')}
                            matchTriggerWidth
                            forceDropdown
                        />
                    </FormField>
                </div>
            </Modal.Body>
            {error && <DialogError id="erp-cash-box-error">{error}</DialogError>}
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('erp.cash.common.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="erp-cash-box-save">
                        {t('erp.cash.boxes.addConfirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
