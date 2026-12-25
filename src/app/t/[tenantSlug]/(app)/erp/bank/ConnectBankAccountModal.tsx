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
import { DialogError } from './DialogError';

const KINDS = ['IBAN', 'LOCAL'] as const;
type IdentifierKind = (typeof KINDS)[number];

const BLANK = { label: '', identifierKind: 'IBAN' as IdentifierKind, identifier: '', currency: 'EUR', ledgerAccountCode: '' };

export function ConnectBankAccountModal({
    bookId,
    connectedLedgerAccountIds,
    open,
    onClose,
    onDone,
}: {
    bookId: string;
    /** Ledger accounts that already carry a bank account; each one takes one. */
    connectedLedgerAccountIds: readonly string[];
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

    const accounts = useTenantSWR<{ items: Array<{ id: string; code: string; label: string; currency: string | null }>; truncated: boolean }>(
        open ? `/erp/books/${bookId}/accounts?kind=POSTING&controlKind=BANK` : null,
    );
    // Only the ledger accounts the server would take: free, and kept in this currency or in none.
    const currency = form.currency.trim().toUpperCase();
    const accountOptions: ComboboxOption[] | undefined = useMemo(
        () =>
            accounts.isLoading
                ? undefined
                : (accounts.data?.items ?? [])
                      .filter((a) => !connectedLedgerAccountIds.includes(a.id) && (a.currency === null || a.currency === currency))
                      .map((a) => ({ value: a.code, label: `${a.code} · ${a.label}` })),
        [accounts.data, accounts.isLoading, connectedLedgerAccountIds, currency],
    );
    const ledgerDesc = accounts.error
        ? 'ledgerAccountsFailed'
        : !accounts.data || (accountOptions?.length ?? 0) > 0
          ? 'ledgerAccountDesc'
          : accounts.data.items.length === 0
            ? 'ledgerAccountsMissingHint'
            : 'ledgerAccountsTakenHint';
    const kindOptions: ComboboxOption[] = KINDS.map((k) => ({ value: k, label: t(`erp.bank.connect.kind_${k}`) }));
    const change = (patch: Partial<typeof BLANK>) => {
        setForm((f) => ({ ...f, ...patch }));
        setError(null);
    };

    async function submit() {
        const body = {
            label: form.label.trim(),
            identifierKind: form.identifierKind,
            identifier: form.identifier.trim(),
            currency,
            ledgerAccountCode: accountOptions?.some((o) => o.value === form.ledgerAccountCode) ? form.ledgerAccountCode : '',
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
                        description={t(`erp.bank.connect.${ledgerDesc}`)}
                        required
                    >
                        <Combobox
                            id="erp-bank-connect-ledger"
                            options={accountOptions}
                            selected={accountOptions?.find((o) => o.value === form.ledgerAccountCode) ?? null}
                            setSelected={(o) => change({ ledgerAccountCode: o?.value ?? '' })}
                            matchTriggerWidth
                            buttonProps={{ className: 'w-full' }}
                            caret
                        />
                    </FormField>
                </div>
            </Modal.Body>
            {error && <DialogError id="erp-bank-connect-error">{error}</DialogError>}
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
