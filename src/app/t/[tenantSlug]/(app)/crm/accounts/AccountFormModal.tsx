'use client';

/**
 * Add an account by hand, or change one (Inflect Business P03.2b).
 *
 * Adding takes a name, where the relationship stands, who may see it, and
 * the company number if known. A company number is recorded as a CLAIM; a
 * person verifies it on the account's profile, and only a verified number
 * counts as the company's identity when leads are matched.
 *
 * Changing takes the name, status and visibility, sent with the version the
 * page read, so a change made meanwhile is refused with the server's
 * sentence rather than overwritten. One form for both, so the page carries
 * one save action, not two.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { CRM_ACCOUNT_STATUSES, crmSend, type CrmAccountRow, type CrmAccountStatusValue, type CrmVisibilityLockValue, type CrmVisibilityValue } from '../_shared/crm-ui';
import { useCrmT } from '../_shared/use-crm-ui';

type EditedAccount = Pick<CrmAccountRow, 'id' | 'name' | 'status' | 'visibility' | 'version'>;

/** The PATCH body for what changed, always carrying the version read. */
export function accountChanges(
    account: EditedAccount,
    next: { name: string; status: CrmAccountStatusValue; visibility: CrmVisibilityValue },
): Record<string, unknown> {
    const name = next.name.trim();
    return {
        version: account.version,
        ...(name !== account.name ? { name } : {}),
        ...(next.status !== account.status ? { status: next.status } : {}),
        ...(next.visibility !== account.visibility ? { visibility: next.visibility } : {}),
    };
}

export function AccountFormModal({
    account,
    visibilityLock,
    open,
    onClose,
    onDone,
}: {
    /** The account to change; absent to add one. */
    account?: EditedAccount;
    /** Why who sees it cannot be changed here, as the server decides it. */
    visibilityLock?: CrmVisibilityLockValue | null;
    open: boolean;
    onClose: () => void;
    /** Called with the account's id once it is saved. */
    onDone: (accountId: string) => void;
}) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const editing = account !== undefined;
    const lock = visibilityLock ?? null;
    const prefix = editing ? 'crm-account-edit' : 'crm-account-new';
    const [name, setName] = useState('');
    const [status, setStatus] = useState<CrmAccountStatusValue>('PROSPECT');
    const [visibility, setVisibility] = useState<CrmVisibilityValue>('TEAM');
    const [jurisdiction, setJurisdiction] = useState('BG');
    const [companyNumber, setCompanyNumber] = useState('');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [wasOpen, setWasOpen] = useState(false);

    // Each opening starts afresh: from the account as the page last read it,
    // or from an empty form.
    if (open && !wasOpen) {
        setWasOpen(true);
        setName(account?.name ?? '');
        setStatus(account?.status ?? 'PROSPECT');
        setVisibility(account?.visibility ?? 'TEAM');
        setJurisdiction('BG');
        setCompanyNumber('');
        setError(null);
    }
    if (!open && wasOpen) setWasOpen(false);

    const statusOptions: ComboboxOption[] = CRM_ACCOUNT_STATUSES.map((s) => ({ value: s, label: t(`crm.accounts.status.${s}`) }));
    const visibilityOptions: ComboboxOption[] = (['TEAM', 'PRIVATE'] as const).map((v) => ({
        value: v,
        label: t(`crm.common.visibility.${v}`),
    }));

    async function save() {
        if (!name.trim()) {
            setError(t('crm.accounts.new.needName'));
            return;
        }
        setSaving(true);
        setError(null);
        const result = account
            ? await crmSend<{ id: string }>(
                  apiUrl(`/crm/accounts/${account.id}`),
                  'PATCH',
                  accountChanges(account, { name, status, visibility }),
                  t('crm.accounts.edit.failed'),
              )
            : await crmSend<{ id: string }>(
                  apiUrl('/crm/accounts'),
                  'POST',
                  {
                      name: name.trim(),
                      status,
                      visibility,
                      ...(companyNumber.trim()
                          ? { identifiers: [{ kind: 'COMPANY_NUMBER', jurisdiction: jurisdiction.trim(), value: companyNumber.trim() }] }
                          : {}),
                  },
                  t('crm.accounts.new.failed'),
              );
        setSaving(false);
        if (!result.ok) {
            setError(result.message);
            return;
        }
        onDone(account?.id ?? result.body.id);
    }

    const title = editing ? t('crm.accounts.edit.title') : t('crm.accounts.new.title');
    const description = editing ? undefined : t('crm.accounts.new.description');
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
                <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                    <div className="md:col-span-2">
                        <FormField label={t('crm.accounts.field.name')} required>
                            <Input id={`${prefix}-name`} value={name} onChange={(e) => setName(e.target.value)} maxLength={300} />
                        </FormField>
                    </div>
                    <FormField label={t('crm.accounts.colStatus')}>
                        <Combobox
                            hideSearch
                            id={`${prefix}-status`}
                            options={statusOptions}
                            selected={statusOptions.find((o) => o.value === status) ?? null}
                            setSelected={(o) => o && setStatus(o.value as CrmAccountStatusValue)}
                            matchTriggerWidth
                            buttonProps={{ className: 'w-full' }}
                            caret
                        />
                    </FormField>
                    <FormField label={t('crm.common.visibilityLabel')} description={lock ? t(`crm.common.visibilityLock.${lock}`) : t('crm.common.visibilityHint')}>
                        <Combobox
                            hideSearch
                            id={`${prefix}-visibility`}
                            options={visibilityOptions}
                            selected={visibilityOptions.find((o) => o.value === visibility) ?? null}
                            setSelected={(o) => o && setVisibility(o.value as CrmVisibilityValue)}
                            matchTriggerWidth
                            buttonProps={{ className: 'w-full', disabled: lock !== null }}
                            caret
                        />
                    </FormField>
                    {!editing && (
                        <>
                            <FormField label={t('crm.accounts.field.jurisdiction')}>
                                <Input id={`${prefix}-jurisdiction`} value={jurisdiction} onChange={(e) => setJurisdiction(e.target.value)} maxLength={8} />
                            </FormField>
                            <FormField label={t('crm.accounts.field.companyNumber')} description={t('crm.accounts.field.companyNumberHint')}>
                                <Input id={`${prefix}-company-number`} value={companyNumber} onChange={(e) => setCompanyNumber(e.target.value)} maxLength={64} />
                            </FormField>
                        </>
                    )}
                </div>
                {error && (
                    <p className="mt-default text-sm text-content-error" role="alert">
                        {error}
                    </p>
                )}
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('crm.common.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void save()} disabled={saving} loading={saving} id={`${prefix}-save`}>
                        {editing ? t('crm.accounts.edit.save') : t('crm.accounts.new.save')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
