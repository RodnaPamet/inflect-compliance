'use client';

/**
 * Proposes a change to an asset in use (Inflect Business P18): who carries its
 * cost, a lower value, a new estimate, or that it was sold or scrapped. The
 * server works out the entry when it is proposed and another person approves
 * it. One command id is kept for the dialog, so a request that got no answer
 * is sent again as it was.
 */
import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { ASSET_CHANGE_KINDS, assetChangeBody, percentInput, type AssetChangeKind, type ChangeForm } from '@/lib/erp/assets/forms-ui';
import { assetMoney, assetPath, type AssetDetailWire } from '@/lib/erp/assets/register-ui';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import { AssetFormModal } from '../AssetFormModal';
import { ChoiceField, DayField, NumberField, TextField } from '../fields';
import { ShareFields } from '../ShareFields';
import { useAssetAccounts } from '../use-asset-pickers';
import { useAssetSend } from '../use-asset-send';

type FieldsProps = { asset: AssetDetailWire; form: ChangeForm; change: (patch: Partial<ChangeForm>) => void };

function DisposalFields({ asset, form, change }: FieldsProps) {
    const t = useTranslations('modules');
    const accounts = useAssetAccounts(asset.bookId);
    return (
        <>
            {accounts.failed && <InlineNotice variant="error">{t('erp.assetRegister.classes.accountsFailed')}</InlineNotice>}
            <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                <NumberField
                    id="erp-asset-change-proceeds"
                    label={t('erp.assetRegister.changes.proceeds')}
                    description={t('erp.assetRegister.changes.proceedsHint')}
                    value={form.proceeds}
                    onChange={(proceeds) => change({ proceeds })}
                    required={false}
                />
                <ChoiceField
                    id="erp-asset-change-proceeds-account"
                    label={t('erp.assetRegister.changes.proceedsAccount')}
                    description={t('erp.assetRegister.changes.proceedsAccountHint')}
                    options={accounts.options}
                    loading={accounts.loading}
                    value={form.proceedsAccount}
                    onChange={(proceedsAccount) => change({ proceedsAccount })}
                    required={false}
                    search
                />
            </div>
        </>
    );
}

function ComponentValueFields({ asset, form, change }: FieldsProps) {
    const t = useTranslations('modules');
    const locale = useLocale();
    return (
        <ol className="space-y-default" aria-label={t('erp.assetRegister.components.heading')}>
            {asset.components.map((c) => {
                const no = c.componentNo;
                const carrying = c.schedules.find((s) => s.purpose === 'BOOK')?.carryingMinor;
                return (
                    <ShadedRow as="li" key={c.id} padding="none" className="space-y-compact p-default">
                        <p className="text-sm font-medium text-content-emphasis">{t('erp.assetRegister.detail.componentTitle', { number: no, label: c.label })}</p>
                        {carrying !== undefined && (
                            <p className="text-sm text-content-muted">{t('erp.assetRegister.changes.carriedAt', { amount: assetMoney(carrying, asset.currency, locale) })}</p>
                        )}
                        {form.kind === 'IMPAIRMENT' ? (
                            <NumberField
                                id={`erp-asset-change-amount-${no}`}
                                label={t('erp.assetRegister.changes.impairment')}
                                value={form.amounts[no] ?? ''}
                                onChange={(text) => change({ amounts: { ...form.amounts, [no]: text } })}
                                required={false}
                            />
                        ) : (
                            <div className="grid grid-cols-1 gap-compact md:grid-cols-2">
                                <NumberField
                                    id={`erp-asset-change-life-${no}`}
                                    label={t('erp.assetRegister.changes.remainingLife')}
                                    value={form.lives[no] ?? ''}
                                    onChange={(text) => change({ lives: { ...form.lives, [no]: text } })}
                                    required={false}
                                    whole
                                />
                                <NumberField
                                    id={`erp-asset-change-residual-${no}`}
                                    label={t('erp.assetRegister.components.residual')}
                                    value={form.residuals[no] ?? ''}
                                    onChange={(text) => change({ residuals: { ...form.residuals, [no]: text } })}
                                    required={false}
                                />
                            </div>
                        )}
                    </ShadedRow>
                );
            })}
        </ol>
    );
}

export function ChangeModal({ asset, onClose, onStale, onDone }: { asset: AssetDetailWire; onClose: () => void; onStale: () => void; onDone: () => void }) {
    const t = useTranslations('modules');
    const [commandId] = useState(() => newErpCommandId('erp-asset-change'));
    const [form, setForm] = useState<ChangeForm>(() => {
        // A transfer starts from the shares in force, which are the last recorded.
        const now = [...asset.allocations].sort((a, b) => b.revision - a.revision)[0];
        const shares = (now?.shares ?? []).filter((s) => s.costCenter || s.department).map((s) => ({ costCenter: s.costCenter ?? '', department: s.department ?? '', percent: percentInput(s.shareBp) }));
        return { kind: 'TRANSFER', effectiveOn: '', reference: '', shares, amounts: {}, lives: {}, residuals: {}, proceeds: '', proceedsAccount: '' };
    });
    const { saving, error, setError, send } = useAssetSend(onStale);
    const change = (patch: Partial<ChangeForm>) => setForm((now) => ({ ...now, ...patch }));

    const submit = async () => {
        const built = assetChangeBody(form, asset.components.map((c) => c.componentNo), commandId);
        if (!built.ok) {
            const what = t(`erp.assetRegister.changes.need.${built.missing}`);
            setError(built.line === undefined ? what : t('erp.assetRegister.needOnLine', { line: built.line, text: what }));
            return;
        }
        const sent = await send(`${assetPath(asset.bookId, asset.id)}/events`, built.body);
        if (sent.ok) onDone();
    };

    return (
        <AssetFormModal
            id="erp-asset-change"
            size="lg"
            title={t('erp.assetRegister.changes.newTitle')}
            description={t('erp.assetRegister.changes.newDescription')}
            confirmLabel={t('erp.assetRegister.changes.newConfirm')}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            <FormField label={t('erp.assetRegister.changes.kind')} description={t(`erp.assetRegister.changeHint.${form.kind}`)}>
                <ToggleGroup
                    size="sm"
                    ariaLabel={t('erp.assetRegister.changes.kind')}
                    className="flex-wrap"
                    options={ASSET_CHANGE_KINDS.map((value) => ({ value, id: `erp-asset-change-kind-${value}`, label: t(`erp.assetRegister.changeKind.${value}`) }))}
                    selected={form.kind}
                    selectAction={(value) => change({ kind: value as AssetChangeKind })}
                />
            </FormField>
            <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                <DayField
                    id="erp-asset-change-day"
                    label={t('erp.assetRegister.changes.effectiveOn')}
                    description={t(form.kind === 'TRANSFER' ? 'erp.assetRegister.changes.effectiveTransfer' : 'erp.assetRegister.changes.effectiveOther')}
                    value={form.effectiveOn}
                    onChange={(effectiveOn) => change({ effectiveOn })}
                    before={asset.inServiceOn.slice(0, 10)}
                />
                <TextField
                    id="erp-asset-change-reference"
                    label={t('erp.assetRegister.reference')}
                    description={t('erp.assetRegister.changes.referenceHint')}
                    value={form.reference}
                    onChange={(reference) => change({ reference })}
                />
            </div>
            {form.kind === 'TRANSFER' && <ShareFields bookId={asset.bookId} shares={form.shares} onChange={(shares) => change({ shares })} />}
            {form.kind === 'DISPOSAL' && <DisposalFields asset={asset} form={form} change={change} />}
            {(form.kind === 'IMPAIRMENT' || form.kind === 'ESTIMATE') && <ComponentValueFields asset={asset} form={form} change={change} />}
        </AssetFormModal>
    );
}
