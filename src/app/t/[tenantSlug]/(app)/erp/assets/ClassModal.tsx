'use client';

/**
 * Adds an asset class or changes one (Inflect Business P18): its six accounts,
 * its life in months and its tax category. A change sends only what differs,
 * with the version on screen; assets already in the register keep what they
 * were approved with. The code is given once.
 */
import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import { assetClassBody, assetClassChangeBody, CLASS_ACCOUNT_FIELDS, taxRateRule, type ClassForm } from '@/lib/erp/assets/forms-ui';
import { TAX_ASSET_CATEGORIES } from '@/lib/erp/assets/tax-ruleset';
import { assetClassesPath, percentText, type AssetClassRow } from '@/lib/erp/assets/register-ui';
import { AssetFormModal } from './AssetFormModal';
import { ChoiceField, NumberField, TextField } from './fields';
import { useAssetAccounts } from './use-asset-pickers';
import { useAssetSend } from './use-asset-send';

const formOf = (c: AssetClassRow | null): ClassForm => ({
    code: c?.code ?? '', label: c?.label ?? '', usefulLifeMonths: c ? String(c.usefulLifeMonths) : '', taxCategory: c?.taxCategory ?? '', costAccount: c?.costAccount ?? '',
    accumulatedAccount: c?.accumulatedAccount ?? '', expenseAccount: c?.expenseAccount ?? '', impairmentAccount: c?.impairmentAccount ?? '', gainAccount: c?.gainAccount ?? '',
    lossAccount: c?.lossAccount ?? '',
});

export function ClassModal({
    bookId,
    current,
    onClose,
    onStale,
    onDone,
}: {
    bookId: string;
    /** The class being changed; null adds a new one. */
    current: AssetClassRow | null;
    onClose: () => void;
    onStale: () => void;
    onDone: () => void;
}) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const accounts = useAssetAccounts(bookId);
    const [form, setForm] = useState<ClassForm>(() => formOf(current));
    const { saving, error, setError, send } = useAssetSend(onStale);
    const change = (patch: Partial<ClassForm>) => setForm((now) => ({ ...now, ...patch }));
    const categories = useMemo(
        () => TAX_ASSET_CATEGORIES.map((value) => ({ value, label: t('erp.assetRegister.classes.categoryOption', { category: t(`erp.assetRegister.taxCategory.${value}`), rate: percentText(taxRateRule(value).capBp, locale) }) })),
        [t, locale],
    );
    // An account the class already uses stays in the list even when it is offered to nobody new.
    const options = useMemo(() => {
        const known = new Set(accounts.options.map((o) => o.value));
        const kept = current ? CLASS_ACCOUNT_FIELDS.map((f) => current[f]).filter((code, i, all) => !known.has(code) && all.indexOf(code) === i) : [];
        return [...accounts.options, ...kept.map((value) => ({ value, label: value }))];
    }, [accounts.options, current]);

    const submit = async () => {
        const built = current ? assetClassChangeBody(form, current) : assetClassBody(form);
        if (!built.ok) {
            setError(t(`erp.assetRegister.classes.need.${built.missing}`));
            return;
        }
        const path = assetClassesPath(bookId);
        const sent = current ? await send(`${path}/${current.id}`, built.body, 'PATCH') : await send(path, built.body);
        if (sent.ok) onDone();
    };

    return (
        <AssetFormModal
            id="erp-asset-class-form"
            size="lg"
            title={current ? t('erp.assetRegister.classes.editTitle', { code: current.code }) : t('erp.assetRegister.classes.newTitle')}
            description={t(current ? 'erp.assetRegister.classes.editDescription' : 'erp.assetRegister.classes.newDescription')}
            confirmLabel={t(current ? 'erp.assetRegister.classes.editConfirm' : 'erp.assetRegister.classes.newConfirm')}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            {accounts.failed && <InlineNotice variant="error">{t('erp.assetRegister.classes.accountsFailed')}</InlineNotice>}
            {accounts.truncated && <InlineNotice variant="warning">{t('erp.assetRegister.classes.accountsTruncated')}</InlineNotice>}
            <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                {!current && (
                    <TextField
                        id="erp-asset-class-code"
                        label={t('erp.assetRegister.classes.code')}
                        description={t('erp.assetRegister.classes.codeHint')}
                        value={form.code}
                        onChange={(code) => change({ code })}
                        maxLength={20}
                    />
                )}
                <TextField id="erp-asset-class-label" label={t('erp.assetRegister.classes.label')} value={form.label} onChange={(label) => change({ label })} maxLength={160} />
                <NumberField
                    id="erp-asset-class-life"
                    label={t('erp.assetRegister.classes.life')}
                    value={form.usefulLifeMonths}
                    onChange={(usefulLifeMonths) => change({ usefulLifeMonths })}
                    whole
                />
                <ChoiceField
                    id="erp-asset-class-category"
                    label={t('erp.assetRegister.classes.taxCategory')}
                    description={t('erp.assetRegister.classes.taxCategoryHint')}
                    options={categories}
                    value={form.taxCategory}
                    onChange={(taxCategory) => change({ taxCategory })}
                />
                {CLASS_ACCOUNT_FIELDS.map((field) => (
                    <ChoiceField
                        key={field}
                        id={`erp-asset-class-${field}`}
                        label={t(`erp.assetRegister.account.${field}`)}
                        options={options}
                        loading={accounts.loading}
                        value={form[field]}
                        onChange={(code) => change({ [field]: code })}
                        search
                    />
                ))}
            </div>
        </AssetFormModal>
    );
}
