'use client';

/**
 * Where a new asset's cost comes from (Inflect Business P18): a posted
 * supplier bill, an account a posted journal debits, or an opening record
 * carried over from earlier books. Purchases are read newest first, a page
 * at a time.
 */
import { useMemo } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ToggleGroup } from '@/components/ui/toggle-group';
import type { AssetForm } from '@/lib/erp/assets/forms-ui';
import { ASSET_SOURCES, assetMoney, type AssetPeriod, type AssetSourceKind } from '@/lib/erp/assets/register-ui';
import { ChoiceField } from './fields';
import { useAssetBills, useAssetJournals } from './use-asset-pickers';
import { ASSET_MONEY } from './use-asset-send';

type SourceForm = Pick<AssetForm, 'sourceKind' | 'billId' | 'journalId' | 'accountCode' | 'openingPeriod'>;

function More({ list }: { list: { hasMore: boolean; loadingMore: boolean; failed: boolean; showMore: () => Promise<void> } }) {
    const t = useTranslations('modules');
    if (list.failed) return <InlineNotice variant="error">{t('erp.assetRegister.source.loadFailed')}</InlineNotice>;
    if (!list.hasMore) return null;
    return (
        <Button variant="ghost" size="sm" onClick={() => void list.showMore()} loading={list.loadingMore} disabled={list.loadingMore} id="erp-asset-source-older">
            {t('erp.assetRegister.source.older')}
        </Button>
    );
}

export function SourceFields({
    bookId,
    periods,
    form,
    onChange,
}: {
    bookId: string;
    periods: readonly AssetPeriod[];
    form: SourceForm;
    /** `netMinor` is what the chosen purchase stands at, to start the cost from. */
    onChange: (patch: Partial<AssetForm>, netMinor?: number) => void;
}) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const { bills, options: billOptions, list: billList } = useAssetBills(bookId, form.sourceKind === 'SUPPLIER_BILL');
    const journals = useAssetJournals(bookId, form.sourceKind === 'JOURNAL', form.journalId);
    const kinds = useMemo(() => ASSET_SOURCES.map((value) => ({ value, id: `erp-asset-source-${value}`, label: t(`erp.assetRegister.source.kind.${value}`) })), [t]);
    const months = useMemo(() => periods.map((p) => ({ value: p.periodCode, label: p.periodCode })), [periods]);
    const bill = bills.find((b) => b.id === form.billId);
    const account = journals.accounts.find((a) => a.value === form.accountCode);
    const net = form.sourceKind === 'SUPPLIER_BILL' ? bill?.netMinor : form.sourceKind === 'JOURNAL' ? account?.netMinor : undefined;
    return (
        <div className="space-y-default">
            <FormField label={t('erp.assetRegister.source.label')} description={t(`erp.assetRegister.source.hint.${form.sourceKind}`)}>
                <ToggleGroup
                    size="sm"
                    ariaLabel={t('erp.assetRegister.source.label')}
                    options={kinds}
                    selected={form.sourceKind}
                    selectAction={(value) => onChange({ sourceKind: value as AssetSourceKind, billId: '', journalId: '', accountCode: '' })}
                />
            </FormField>
            {form.sourceKind === 'SUPPLIER_BILL' && (
                <>
                    <ChoiceField
                        id="erp-asset-bill"
                        label={t('erp.assetRegister.source.bill')}
                        options={billOptions}
                        loading={billList.loading}
                        value={form.billId}
                        onChange={(billId) => {
                            const chosen = bills.find((b) => b.id === billId);
                            onChange({ billId, ...(chosen ? { reference: chosen.billNumber, acquiredOn: chosen.documentDay.slice(0, 10) } : {}) }, chosen?.netMinor);
                        }}
                        search
                    />
                    <More list={billList} />
                </>
            )}
            {form.sourceKind === 'JOURNAL' && (
                <>
                    <ChoiceField
                        id="erp-asset-journal"
                        label={t('erp.assetRegister.source.journal')}
                        options={journals.options}
                        loading={journals.list.loading}
                        value={form.journalId}
                        onChange={(journalId) => onChange({ journalId, accountCode: '' })}
                        search
                    />
                    <More list={journals.list} />
                    {form.journalId && (
                        <ChoiceField
                            id="erp-asset-journal-account"
                            label={t('erp.assetRegister.source.account')}
                            description={t('erp.assetRegister.source.accountHint')}
                            options={journals.accounts}
                            loading={journals.readingLines}
                            value={form.accountCode}
                            onChange={(accountCode) => onChange({ accountCode }, journals.accounts.find((a) => a.value === accountCode)?.netMinor)}
                        />
                    )}
                    {journals.linesFailed && <InlineNotice variant="error">{t('erp.assetRegister.source.loadFailed')}</InlineNotice>}
                </>
            )}
            {form.sourceKind === 'OPENING' && (
                <ChoiceField
                    id="erp-asset-opening-period"
                    label={t('erp.assetRegister.source.openingPeriod')}
                    description={t('erp.assetRegister.source.openingPeriodHint')}
                    options={months}
                    value={form.openingPeriod}
                    onChange={(openingPeriod) => onChange({ openingPeriod })}
                />
            )}
            {net !== undefined && (
                <p className="text-sm text-content-muted" id="erp-asset-source-net">
                    {t('erp.assetRegister.source.net', { amount: assetMoney(net, ASSET_MONEY, locale) })}
                </p>
            )}
        </div>
    );
}
