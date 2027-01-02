'use client';

/**
 * Drafts an asset (Inflect Business P18) from a posted purchase or an opening
 * record: what it is, its class, its parts and who carries the cost. The
 * draft is submitted and approved on its own page; a draft is never edited,
 * so a wrong one is withdrawn and drafted again. One command id is kept for
 * the dialog, so a request that got no answer is sent again as it was.
 */
import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Heading } from '@/components/ui/typography';
import { assetDraftBody, blankComponent, taxRegimesFor, type AssetForm } from '@/lib/erp/assets/forms-ui';
import { isAssetTaxRegime, isTaxAssetCategory, taxAssetFromMinor } from '@/lib/erp/assets/tax-ruleset';
import { assetMoney, percentText } from '@/lib/erp/assets/register-ui';
import type { AssetClassRow, AssetDetailWire, AssetPeriod } from '@/lib/erp/assets/register-ui';
import { minorAsText } from '@/lib/erp/ledger';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import { AssetFormModal } from './AssetFormModal';
import { ComponentFields } from './ComponentFields';
import { ChoiceField, DayField, TextField } from './fields';
import { ShareFields } from './ShareFields';
import { SourceFields } from './SourceFields';
import { ASSET_MONEY, useAssetSend } from './use-asset-send';

const BLANK: AssetForm = {
    label: '', classId: '', sourceKind: 'SUPPLIER_BILL', billId: '', journalId: '', accountCode: '', openingPeriod: '', reference: '', acquiredOn: '', inServiceOn: '',
    components: [blankComponent()], shares: [],
};

export function NewAssetModal({
    bookId,
    classes,
    periods,
    onClose,
    onDone,
}: {
    bookId: string;
    /** The classes in use. */
    classes: readonly AssetClassRow[];
    periods: readonly AssetPeriod[];
    onClose: () => void;
    onDone: (assetId: string) => void;
}) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const [commandId] = useState(() => newErpCommandId('erp-asset'));
    const [form, setForm] = useState<AssetForm>(BLANK);
    const { saving, error, setError, send } = useAssetSend(onClose);
    const change = (patch: Partial<AssetForm>) => setForm((now) => ({ ...now, ...patch }));
    const classOptions = useMemo(() => classes.map((c) => ({ value: c.id, label: `${c.code} · ${c.label}` })), [classes]);
    const chosen = classes.find((c) => c.id === form.classId) ?? null;
    const category = chosen && isTaxAssetCategory(chosen.taxCategory) ? chosen.taxCategory : null;
    const regimes = taxRegimesFor(form, category);
    // A rule that the days or the class no longer allow falls back to the category's own.
    const regime = regimes.find((r) => r.regime === form.taxRegime) ?? regimes[0];

    const submit = async () => {
        const built = assetDraftBody({ ...form, taxRegime: regime?.regime }, category, commandId);
        if (!built.ok) {
            const what = t(`erp.assetRegister.need.${built.missing}`);
            setError(built.line === undefined ? what : t('erp.assetRegister.needOnLine', { line: built.line, text: what }));
            return;
        }
        const sent = await send<Pick<AssetDetailWire, 'id'>>(`/erp/books/${bookId}/assets`, built.body);
        if (sent.ok) onDone(sent.body.id);
    };

    return (
        <AssetFormModal
            id="erp-asset-new"
            size="xl"
            title={t('erp.assetRegister.new.title')}
            description={t('erp.assetRegister.new.description')}
            confirmLabel={t('erp.assetRegister.new.confirm')}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            <SourceFields
                bookId={bookId}
                periods={periods}
                form={form}
                onChange={(patch, netMinor) =>
                    setForm((now) => {
                        // The purchase's amount starts the first part's cost, unless one is already typed.
                        const [only, ...rest] = now.components;
                        const components = netMinor !== undefined && rest.length === 0 && only.cost.trim() === '' ? [{ ...only, cost: minorAsText(netMinor) }] : now.components;
                        return { ...now, ...patch, components };
                    })
                }
            />
            <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                <TextField id="erp-asset-label" label={t('erp.assetRegister.new.label')} value={form.label} onChange={(label) => change({ label })} maxLength={160} />
                <ChoiceField id="erp-asset-class" label={t('erp.assetRegister.register.colClass')} options={classOptions} value={form.classId} onChange={(classId) => change({ classId })} search />
                <DayField id="erp-asset-acquired" label={t('erp.assetRegister.acquiredOn')} value={form.acquiredOn} onChange={(acquiredOn) => change({ acquiredOn })} />
                <DayField
                    id="erp-asset-in-service"
                    label={t('erp.assetRegister.inServiceOn')}
                    description={t('erp.assetRegister.new.inServiceHint')}
                    value={form.inServiceOn}
                    onChange={(inServiceOn) => change({ inServiceOn })}
                    before={form.acquiredOn || undefined}
                />
                {regimes.length > 1 && (
                    <ChoiceField
                        id="erp-asset-tax-regime"
                        label={t('erp.assetRegister.taxRegime.label')}
                        description={t('erp.assetRegister.taxRegime.hint')}
                        options={regimes.map((r) => ({ value: r.regime, label: t('erp.assetRegister.taxRegime.option', { rule: t(`erp.assetRegister.taxRegime.kind.${r.regime}`), rate: percentText(r.capBp, locale) }) }))}
                        value={regime?.regime ?? ''}
                        onChange={(value) => change({ taxRegime: isAssetTaxRegime(value) ? value : undefined })}
                    />
                )}
            </div>
            {form.acquiredOn !== '' && (
                <p className="text-sm text-content-muted" id="erp-asset-tax-from">
                    {t('erp.assetRegister.taxAssetFrom', { amount: assetMoney(taxAssetFromMinor(form.acquiredOn), ASSET_MONEY, locale) })}
                </p>
            )}
            <TextField
                id="erp-asset-reference"
                label={t('erp.assetRegister.reference')}
                description={t('erp.assetRegister.referenceHint')}
                value={form.reference}
                onChange={(reference) => change({ reference })}
            />
            <section className="space-y-default" aria-label={t('erp.assetRegister.components.heading')}>
                <Heading level={3}>{t('erp.assetRegister.components.heading')}</Heading>
                <ComponentFields
                    components={form.components}
                    onChange={(components) => change({ components })}
                    opening={form.sourceKind === 'OPENING'}
                    classLife={chosen?.usefulLifeMonths ?? null}
                    category={category}
                    capBp={regime?.capBp}
                />
            </section>
            <section className="space-y-default" aria-label={t('erp.assetRegister.shares.heading')}>
                <Heading level={3}>{t('erp.assetRegister.shares.heading')}</Heading>
                <ShareFields bookId={bookId} shares={form.shares} onChange={(shares) => change({ shares })} />
            </section>
        </AssetFormModal>
    );
}
