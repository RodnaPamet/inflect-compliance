'use client';

/**
 * CRM's quote settings, the editor (Inflect Business P06.3d): the seller's
 * legal details every new quote revision is written with, the offer's
 * default validity and tax rate, and the approval limits (a discount above
 * the threshold, and optionally any line of its own, needs a manager's
 * approval). A save sends only what changed and the version on screen; a
 * save refused as stale reloads the settings and asks for the change again.
 * A revision already written keeps the seller it was written with, and a
 * submission records the limits it was judged by: a changed limit applies
 * from the next submission, and nothing here moves a written revision.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { Heading } from '@/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { apiGet } from '@/lib/api-client';
import { crmSend } from '@/lib/crm/send';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import {
    SELLER_FIELD_MAX,
    SELLER_FIELDS,
    VALIDITY_DAYS_MAX,
    VALIDITY_DAYS_MIN,
    quoteSettingsBody,
    quoteSettingsDraftOf,
    quoteSettingsOf,
    type QuoteSettings,
    type QuoteSettingsDraft,
    type SellerField,
} from './quote-settings-ui';

type Notice = { variant: 'success' | 'warning' | 'error'; text: string };

export function QuoteSettingsClient({ initial }: { initial: QuoteSettings }) {
    const t = useTranslations('modules');
    const apiUrl = useTenantApiUrl();
    const [settings, setSettings] = useState<QuoteSettings>(initial);
    const [draft, setDraft] = useState<QuoteSettingsDraft>(() => quoteSettingsDraftOf(initial));
    const [saving, setSaving] = useState(false);
    const [notice, setNotice] = useState<Notice | null>(null);

    function setSeller(field: SellerField, value: string) {
        setDraft((prev) => ({ ...prev, seller: { ...prev.seller, [field]: value } }));
    }

    /** Show the settings as the server holds them now, dropping what was typed. */
    function show(next: QuoteSettings) {
        setSettings(next);
        setDraft(quoteSettingsDraftOf(next));
    }

    async function save() {
        const built = quoteSettingsBody(draft, settings);
        if (!built.ok) {
            setNotice({
                variant: built.missing === 'nothing' ? 'warning' : 'error',
                text: t(`crm.settings.quoteSettings.missing.${built.missing}` as Parameters<typeof t>[0]),
            });
            return;
        }
        setSaving(true);
        setNotice(null);
        const result = await crmSend<QuoteSettings>(apiUrl('/admin/crm/quote-settings'), 'PUT', built.body, t('crm.settings.saveFailed'));
        if (result.ok) {
            show(quoteSettingsOf(result.body));
            setNotice({ variant: 'success', text: t('crm.settings.quoteSettings.saved') });
        } else if (result.reason === 'CRM_STALE_VERSION') {
            try {
                show(quoteSettingsOf(await apiGet<QuoteSettings>(apiUrl('/crm/quote-settings'))));
                setNotice({ variant: 'warning', text: t('crm.settings.quoteSettings.stale') });
            } catch {
                setNotice({ variant: 'error', text: t('crm.common.loadFailed') });
            }
        } else {
            setNotice({ variant: 'error', text: result.message });
        }
        setSaving(false);
    }

    return (
        <form
            className="space-y-section"
            onSubmit={(e) => {
                e.preventDefault();
                void save();
            }}
        >
            {!settings.sellerComplete && (
                <InlineNotice variant="warning" id="crm-quote-settings-seller-missing">
                    {t('crm.settings.quoteSettings.sellerMissing')}
                </InlineNotice>
            )}
            <Card className="space-y-default">
                <div className="space-y-tight">
                    <Heading level={3} id="crm-quote-settings-seller-heading">
                        {t('crm.settings.quoteSettings.sellerHeading')}
                    </Heading>
                    <p className="text-sm text-content-muted">{t('crm.settings.quoteSettings.sellerBody')}</p>
                </div>
                <div className="grid gap-default md:grid-cols-2">
                    {SELLER_FIELDS.map((field) => (
                        <FormField
                            key={field}
                            label={t(`crm.settings.quoteSettings.seller.${field}` as Parameters<typeof t>[0])}
                            required={field === 'legalName'}
                            className={field === 'address' ? 'md:col-span-2' : undefined}
                        >
                            {field === 'address' ? (
                                <Textarea
                                    id="crm-quote-settings-address"
                                    value={draft.seller.address}
                                    maxLength={SELLER_FIELD_MAX.address}
                                    rows={3}
                                    onChange={(e) => setSeller('address', e.target.value)}
                                />
                            ) : (
                                <Input
                                    id={`crm-quote-settings-${field}`}
                                    value={draft.seller[field]}
                                    maxLength={SELLER_FIELD_MAX[field]}
                                    autoComplete="off"
                                    type={field === 'contactEmail' ? 'email' : field === 'contactPhone' ? 'tel' : 'text'}
                                    onChange={(e) => setSeller(field, e.target.value)}
                                />
                            )}
                        </FormField>
                    ))}
                </div>
            </Card>
            <Card className="space-y-default">
                <div className="space-y-tight">
                    <Heading level={3} id="crm-quote-settings-defaults-heading">
                        {t('crm.settings.quoteSettings.defaultsHeading')}
                    </Heading>
                    <p className="text-sm text-content-muted">{t('crm.settings.quoteSettings.defaultsBody')}</p>
                </div>
                <div className="grid gap-default md:grid-cols-2">
                    <FormField
                        label={t('crm.settings.quoteSettings.validityDays')}
                        hint={t('crm.settings.quoteSettings.validityDaysHint', { min: VALIDITY_DAYS_MIN, max: VALIDITY_DAYS_MAX })}
                        required
                    >
                        <Input
                            id="crm-quote-settings-validity"
                            value={draft.defaultValidityDays}
                            inputMode="numeric"
                            autoComplete="off"
                            onChange={(e) => setDraft((prev) => ({ ...prev, defaultValidityDays: e.target.value }))}
                        />
                    </FormField>
                    <FormField label={t('crm.settings.quoteSettings.taxRate')} required>
                        <Input
                            id="crm-quote-settings-tax"
                            value={draft.defaultTaxRatePercent}
                            inputMode="decimal"
                            autoComplete="off"
                            onChange={(e) => setDraft((prev) => ({ ...prev, defaultTaxRatePercent: e.target.value }))}
                        />
                    </FormField>
                </div>
            </Card>
            <Card className="space-y-default">
                <div className="space-y-tight">
                    <Heading level={3} id="crm-quote-settings-approval-heading">
                        {t('crm.settings.quoteSettings.approvalHeading')}
                    </Heading>
                    <p className="text-sm text-content-muted">{t('crm.settings.quoteSettings.approvalBody')}</p>
                </div>
                <FormField
                    label={t('crm.settings.quoteSettings.approvalDiscount')}
                    hint={t('crm.settings.quoteSettings.approvalDiscountHint')}
                    required
                >
                    <Input
                        id="crm-quote-settings-discount"
                        value={draft.approvalDiscountPercent}
                        inputMode="decimal"
                        autoComplete="off"
                        onChange={(e) => setDraft((prev) => ({ ...prev, approvalDiscountPercent: e.target.value }))}
                    />
                </FormField>
                <div className="space-y-tight">
                    <div className="flex items-center gap-compact">
                        <Switch
                            id="crm-quote-settings-custom-lines"
                            checked={draft.approvalForCustomLines}
                            onCheckedChange={(on) => setDraft((prev) => ({ ...prev, approvalForCustomLines: on }))}
                            aria-describedby="crm-quote-settings-custom-lines-help"
                        />
                        <Label htmlFor="crm-quote-settings-custom-lines">{t('crm.settings.quoteSettings.approvalCustomLines')}</Label>
                    </div>
                    <p id="crm-quote-settings-custom-lines-help" className="text-xs text-content-subtle">
                        {t('crm.settings.quoteSettings.approvalCustomLinesHelp')}
                    </p>
                </div>
            </Card>
            {notice && (
                <InlineNotice variant={notice.variant} id="crm-quote-settings-notice">
                    {notice.text}
                </InlineNotice>
            )}
            <div className="flex flex-wrap items-center gap-compact">
                <Button variant="primary" type="submit" disabled={saving} loading={saving} id="crm-quote-settings-save">
                    {t('crm.settings.save')}
                </Button>
                <span className="text-xs text-content-muted">
                    {t('crm.settings.quoteSettings.lastSaved', { when: formatDateTime(settings.updatedAt) })}
                </span>
            </div>
        </form>
    );
}
