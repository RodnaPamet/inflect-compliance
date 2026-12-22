'use client';

/**
 * Connect a bank account to a book (Inflect Business P20.3c): what the
 * workspace calls it, the number the bank knows it by, its currency and the
 * bank control account of the chart that carries it. The number is sent once
 * and comes back only as its last digits. Nothing is asked of the bank here.
 */
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

const KINDS = ['IBAN', 'LOCAL'] as const;
type IdentifierKind = (typeof KINDS)[number];

const BLANK = { label: '', identifierKind: 'IBAN' as IdentifierKind, identifier: '', currency: 'EUR', ledgerAccountCode: '' };

export function ConnectBankAccountModal({
    bookId,
    open,
    onClose,
    onDone,
}: {
    bookId: string;
    open: boolean;
    onClose: () => void;
    /** The account was connected: its id. */
    onDone: (bankAccountId: string) => void;
}) {
    const t = useTranslations('modules');
    const apiUrl = useTenantApiUrl();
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

    const accounts = useTenantSWR<{ items: Array<{ code: string; label: string }>; truncated: boolean }>(
        open ? `/erp/books/${bookId}/accounts?kind=POSTING&controlKind=BANK` : null,
    );
    const accountOptions: ComboboxOption[] = useMemo(
        () => (accounts.data?.items ?? []).map((a) => ({ value: a.code, label: `${a.code} · ${a.label}` })),
        [accounts.data],
    );
    const kindOptions: ComboboxOption[] = KINDS.map((k) => ({ value: k, label: t(`erp.bank.connect.kind_${k}`) }));
    const change = (patch: Partial<typeof BLANK>) => setForm((f) => ({ ...f, ...patch }));

    async function submit() {
        const body = {
            label: form.label.trim(),
            identifierKind: form.identifierKind,
            identifier: form.identifier.trim(),
            currency: form.currency.trim().toUpperCase(),
            ledgerAccountCode: form.ledgerAccountCode,
        };
        const missing = !body.label
            ? 'label'
            : body.identifier.length < 4
              ? 'identifier'
              : !/^[A-Z]{3}$/.test(body.currency)
                ? 'currency'
                : !body.ledgerAccountCode
                  ? 'ledgerAccount'
                  : null;
        if (missing) {
            setError(t(`erp.bank.connect.need.${missing}`));
            return;
        }
        setSaving(true);
        setError(null);
        const result = await erpSend<{ id: string }>(apiUrl(`/erp/books/${bookId}/bank-accounts`), body, t('erp.bank.connect.failed'));
        setSaving(false);
        if (result.ok) onDone(result.body.id);
        else setError(result.message);
    }

    const title = t('erp.bank.connect.title');
    const description = t('erp.bank.connect.description');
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
                    <FormField label={t('erp.bank.connect.label')} required>
                        <Input id="erp-bank-connect-label" value={form.label} maxLength={80} onChange={(e) => change({ label: e.target.value })} />
                    </FormField>
                    <div className="grid grid-cols-1 gap-compact md:grid-cols-2">
                        <FormField label={t('erp.bank.connect.kind')} required>
                            <Combobox
                                hideSearch
                                id="erp-bank-connect-kind"
                                options={kindOptions}
                                selected={kindOptions.find((o) => o.value === form.identifierKind) ?? null}
                                setSelected={(o) => change({ identifierKind: o?.value === 'LOCAL' ? 'LOCAL' : 'IBAN' })}
                                matchTriggerWidth
                                buttonProps={{ className: 'w-full' }}
                                caret
                            />
                        </FormField>
                        <FormField label={t('erp.bank.connect.currency')} required>
                            <Input
                                id="erp-bank-connect-currency"
                                value={form.currency}
                                maxLength={3}
                                autoComplete="off"
                                onChange={(e) => change({ currency: e.target.value.toUpperCase() })}
                            />
                        </FormField>
                    </div>
                    <FormField label={t(`erp.bank.connect.identifier_${form.identifierKind}`)} description={t('erp.bank.connect.identifierDesc')} required>
                        <Input
                            id="erp-bank-connect-identifier"
                            value={form.identifier}
                            maxLength={64}
                            autoComplete="off"
                            spellCheck={false}
                            onChange={(e) => change({ identifier: e.target.value })}
                        />
                    </FormField>
                    <FormField
                        label={t('erp.bank.connect.ledgerAccount')}
                        description={accounts.data && accounts.data.items.length === 0 ? t('erp.bank.connect.noLedgerAccounts') : t('erp.bank.connect.ledgerAccountDesc')}
                        required
                    >
                        <Combobox
                            id="erp-bank-connect-ledger"
                            options={accountOptions}
                            selected={accountOptions.find((o) => o.value === form.ledgerAccountCode) ?? null}
                            setSelected={(o) => change({ ledgerAccountCode: o?.value ?? '' })}
                            matchTriggerWidth
                            buttonProps={{ className: 'w-full' }}
                            caret
                        />
                    </FormField>
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="erp-bank-connect-error">
                            {error}
                        </p>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('erp.bank.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="erp-bank-connect-save">
                        {t('erp.bank.connect.confirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
