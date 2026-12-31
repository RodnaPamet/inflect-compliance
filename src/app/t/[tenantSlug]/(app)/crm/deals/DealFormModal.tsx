'use client';

/**
 * Add a deal, or change one (Inflect Business P04.3).
 *
 * Adding names the account, a title, the amount as the person typed it (sent
 * as decimal text, never a float), its currency (EUR unless another is
 * named), the expected close date and, for a sales manager, the owner. Each
 * opening of the dialog carries one create key, kept across retries, so a
 * save that is sent twice still makes one deal.
 *
 * Changing sends only what changed with the version the screen read, so a
 * change made meanwhile is refused with the server's sentence rather than
 * overwritten. A deal changes stage only by a move.
 */
import { useCallback, useState } from 'react';
import { Button } from '@/components/ui/button';
import { AsyncCombobox, type AsyncOption } from '@/components/ui/async-combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { UserCombobox } from '@/components/ui/user-combobox';
import { apiGet } from '@/lib/api-client';
import { useTenantApiUrl, useTenantContext } from '@/lib/tenant-context-provider';
import { crmSend } from '@/lib/crm/send';
import { useCrmT } from '../_shared/use-crm-ui';
import { newCommandId, type CrmDealRow } from './deal-ui';

type EditedDeal = Pick<CrmDealRow, 'id' | 'title' | 'amount' | 'currency' | 'expectedCloseDate' | 'ownerUserId' | 'version'>;

interface Draft {
    accountId: string | null;
    title: string;
    amount: string;
    currency: string;
    expectedCloseDate: string;
    ownerUserId: string | null;
}

/** Decimal text with two fraction digits, so `1250`, `1250.0` and `1250.00` read as one amount. */
function amountText(text: string): string {
    const [whole = '', fraction = ''] = text.trim().replace(',', '.').split('.');
    return `${whole.replace(/^0+(?=\d)/, '')}.${(fraction + '00').slice(0, 2)}`;
}

/** The PATCH body for what changed, always carrying the version read. */
export function dealChanges(deal: EditedDeal, next: Draft, mayAssign: boolean): Record<string, unknown> {
    const title = next.title.trim();
    const amount = next.amount.trim().replace(',', '.');
    const currency = next.currency.trim().toUpperCase();
    const close = next.expectedCloseDate || null;
    return {
        expectedVersion: deal.version,
        ...(title !== deal.title ? { title } : {}),
        ...(amountText(amount) !== amountText(deal.amount) ? { amount } : {}),
        ...(currency !== deal.currency ? { currency } : {}),
        ...(close !== deal.expectedCloseDate ? { expectedCloseDate: close } : {}),
        ...(mayAssign && next.ownerUserId !== deal.ownerUserId ? { ownerUserId: next.ownerUserId } : {}),
    };
}

const AMOUNT = /^\d{1,13}([.,]\d{1,2})?$/;

export function DealFormModal({
    deal,
    account,
    pipelineId,
    mayAssign,
    open,
    onClose,
    onDone,
}: {
    /** The deal to change; absent to add one. */
    deal?: EditedDeal;
    /** The account a new deal is for, when the screen already names it. */
    account?: { id: string; name: string };
    /** The pipeline a new deal starts in; absent for the default. */
    pipelineId?: string;
    /** Holds `crm.team_manage`: may choose the owner. */
    mayAssign: boolean;
    open: boolean;
    onClose: () => void;
    /** Called with the deal as the server returned it. */
    onDone: (deal: { id: string; pipelineId: string }) => void;
}) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const { tenantSlug } = useTenantContext();
    const editing = deal !== undefined;
    const prefix = editing ? 'crm-deal-edit' : 'crm-deal-new';
    const [draft, setDraft] = useState<Draft>({ accountId: null, title: '', amount: '', currency: 'EUR', expectedCloseDate: '', ownerUserId: null });
    const [createKey, setCreateKey] = useState<string>(newCommandId);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [wasOpen, setWasOpen] = useState(false);

    // Each opening starts afresh: from the deal as the screen last read it, or
    // from an empty form with a new create key.
    if (open && !wasOpen) {
        setWasOpen(true);
        setDraft({
            accountId: account?.id ?? null,
            title: deal?.title ?? '',
            amount: deal?.amount.replace(/\.00$/, '') ?? '',
            currency: deal?.currency ?? 'EUR',
            expectedCloseDate: deal?.expectedCloseDate ?? '',
            ownerUserId: deal?.ownerUserId ?? null,
        });
        setCreateKey(newCommandId());
        setError(null);
    }
    if (!open && wasOpen) setWasOpen(false);

    const searchAccounts = useCallback(
        async (query: string, signal: AbortSignal): Promise<AsyncOption[]> => {
            const params = new URLSearchParams({ limit: '20' });
            if (query.trim()) params.set('q', query.trim());
            try {
                const page = await apiGet<{ items: Array<{ id: string; name: string }> }>(apiUrl(`/crm/accounts?${params.toString()}`), undefined, { signal });
                return page.items.map((a) => ({ value: a.id, label: a.name }));
            } catch {
                return [];
            }
        },
        [apiUrl],
    );

    const set = (field: 'title' | 'amount' | 'currency') => (e: { target: { value: string } }) =>
        setDraft((d) => ({ ...d, [field]: e.target.value }));

    async function save() {
        if (!editing && !draft.accountId) {
            setError(t('crm.deals.form.needAccount'));
            return;
        }
        if (!draft.title.trim()) {
            setError(t('crm.deals.form.needTitle'));
            return;
        }
        const amount = draft.amount.trim().replace(',', '.');
        if (!AMOUNT.test(amount)) {
            setError(t('crm.deals.form.needAmount'));
            return;
        }
        if (!/^[A-Za-z]{3}$/.test(draft.currency.trim())) {
            setError(t('crm.deals.form.needCurrency'));
            return;
        }
        setSaving(true);
        setError(null);
        const next = { ...draft, amount };
        const result = deal
            ? await crmSend<{ id: string; pipelineId: string }>(
                  apiUrl(`/crm/deals/${deal.id}`),
                  'PATCH',
                  dealChanges(deal, next, mayAssign),
                  t('crm.deals.form.editFailed'),
              )
            : await crmSend<{ deal: { id: string; pipelineId: string } }>(
                  apiUrl('/crm/deals'),
                  'POST',
                  {
                      accountId: draft.accountId,
                      title: draft.title.trim(),
                      amount,
                      currency: draft.currency.trim().toUpperCase(),
                      expectedCloseDate: draft.expectedCloseDate || null,
                      ...(mayAssign && draft.ownerUserId ? { ownerUserId: draft.ownerUserId } : {}),
                      ...(pipelineId ? { pipelineId } : {}),
                      createKey,
                  },
                  t('crm.deals.form.createFailed'),
              );
        setSaving(false);
        if (!result.ok) {
            setError(result.message);
            return;
        }
        const saved = 'deal' in result.body ? result.body.deal : result.body;
        onDone({ id: saved.id, pipelineId: saved.pipelineId });
    }

    const title = editing ? t('crm.deals.form.editTitle') : t('crm.deals.form.newTitle');
    const description = editing ? undefined : t('crm.deals.form.newDescription');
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
                    {!editing && (
                        <div className="md:col-span-2">
                            <FormField label={t('crm.deals.field.account')} required>
                                {account ? (
                                    <p className="text-sm font-medium text-content-default" id={`${prefix}-account-fixed`}>
                                        {account.name}
                                    </p>
                                ) : (
                                    <AsyncCombobox
                                        id={`${prefix}-account`}
                                        value={draft.accountId}
                                        onChange={(o) => setDraft((d) => ({ ...d, accountId: o?.value ?? null }))}
                                        onSearch={searchAccounts}
                                        placeholder={t('crm.deals.form.accountPlaceholder')}
                                        searchPlaceholder={t('crm.deals.form.accountSearch')}
                                        matchTriggerWidth
                                    />
                                )}
                            </FormField>
                        </div>
                    )}
                    <div className="md:col-span-2">
                        <FormField label={t('crm.deals.field.title')} required>
                            <Input id={`${prefix}-title`} value={draft.title} onChange={set('title')} maxLength={300} />
                        </FormField>
                    </div>
                    <FormField label={t('crm.deals.field.amount')} description={t('crm.deals.form.amountHint')} required>
                        <Input id={`${prefix}-amount`} inputMode="decimal" value={draft.amount} onChange={set('amount')} maxLength={20} />
                    </FormField>
                    <FormField label={t('crm.deals.field.currency')} required>
                        <Input id={`${prefix}-currency`} value={draft.currency} onChange={set('currency')} maxLength={3} />
                    </FormField>
                    <FormField label={t('crm.deals.field.expectedClose')}>
                        <DatePicker
                            id={`${prefix}-close`}
                            className="w-full"
                            clearable
                            align="start"
                            value={parseYMD(draft.expectedCloseDate)}
                            onChange={(next) => setDraft((d) => ({ ...d, expectedCloseDate: toYMD(next) ?? '' }))}
                        />
                    </FormField>
                    {mayAssign && (
                        <FormField label={t('crm.deals.field.owner')} description={editing ? undefined : t('crm.deals.form.ownerHint')}>
                            <UserCombobox
                                tenantSlug={tenantSlug}
                                seatsOf="CRM"
                                id={`${prefix}-owner`}
                                selectedId={draft.ownerUserId}
                                placeholder={t('crm.deals.form.ownerPlaceholder')}
                                onChange={(userId) => setDraft((d) => ({ ...d, ownerUserId: userId }))}
                            />
                        </FormField>
                    )}
                    {error && (
                        <p className="text-sm text-content-error md:col-span-2" role="alert" id={`${prefix}-error`}>
                            {error}
                        </p>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('crm.common.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void save()} disabled={saving} loading={saving} id={`${prefix}-save`}>
                        {t('crm.deals.form.save')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
