'use client';

/**
 * CRM's order policy, the editor (Inflect Business P10.1b). Direct: an
 * accepted quote goes to finance as it is. Order required: finance takes it
 * only once its sales order is confirmed. The person reviews the orders still
 * open before changing it, and the save names that count and the version on
 * screen, so a page that no longer shows the workspace as it is is refused
 * and read again. A change moves no order or finance entry already written.
 */
import { useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Heading } from '@/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { apiGet } from '@/lib/api-client';
import { crmSend } from '@/lib/crm/send';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { ORDER_POLICY_VALUES, orderSettingsBody, orderSettingsOf, type OrderPolicyValue, type OrderSettings } from './order-settings-ui';

type Notice = { variant: 'success' | 'warning' | 'error'; text: string };

export function OrderSettingsClient({ initial, ordersHref }: { initial: OrderSettings; ordersHref: string }) {
    const t = useTranslations('modules');
    const apiUrl = useTenantApiUrl();
    const [settings, setSettings] = useState<OrderSettings>(initial);
    const [orderPolicy, setOrderPolicy] = useState<OrderPolicyValue>(initial.orderPolicy);
    const [reviewed, setReviewed] = useState(false);
    const [saving, setSaving] = useState(false);
    const [notice, setNotice] = useState<Notice | null>(null);

    /** Show the settings as the server holds them now, dropping the choice and the review. */
    function show(next: OrderSettings) {
        setSettings(next);
        setOrderPolicy(next.orderPolicy);
        setReviewed(false);
    }

    async function reread(text: string) {
        try {
            show(orderSettingsOf(await apiGet<OrderSettings>(apiUrl('/admin/crm/order-settings'))));
            setNotice({ variant: 'warning', text });
        } catch {
            setNotice({ variant: 'error', text: t('crm.common.loadFailed') });
        }
    }

    async function save() {
        const built = orderSettingsBody({ orderPolicy, reviewed }, settings);
        if (!built.ok) {
            setNotice({
                variant: built.missing === 'nothing' ? 'warning' : 'error',
                text: t(`crm.settings.orderSettings.missing.${built.missing}`),
            });
            return;
        }
        setSaving(true);
        setNotice(null);
        const result = await crmSend<OrderSettings>(apiUrl('/admin/crm/order-settings'), 'PUT', built.body, t('crm.settings.saveFailed'));
        if (result.ok) {
            show(orderSettingsOf(result.body));
            setNotice({ variant: 'success', text: t('crm.settings.orderSettings.saved') });
        } else if (result.reason === 'CRM_STALE_VERSION') {
            await reread(t('crm.settings.orderSettings.stale'));
        } else if (result.reason === 'CRM_ORDER_POLICY_REVIEW_STALE') {
            await reread(t('crm.settings.orderSettings.reviewStale'));
        } else {
            setNotice({ variant: 'error', text: result.message });
        }
        setSaving(false);
    }

    const changing = orderPolicy !== settings.orderPolicy;
    return (
        <form
            className="space-y-section"
            onSubmit={(e) => {
                e.preventDefault();
                void save();
            }}
        >
            <Card className="space-y-default">
                <div className="space-y-tight">
                    <Heading level={3} id="crm-order-settings-policy-heading">
                        {t('crm.settings.orderSettings.policyHeading')}
                    </Heading>
                    <p className="text-sm text-content-muted">{t('crm.settings.orderSettings.policyBody')}</p>
                </div>
                <RadioGroup
                    value={orderPolicy}
                    onValueChange={(v) => setOrderPolicy(v as OrderPolicyValue)}
                    className="space-y-default"
                    aria-labelledby="crm-order-settings-policy-heading"
                    id="crm-order-settings-policy"
                >
                    {ORDER_POLICY_VALUES.map((policy) => (
                        <div key={policy} className="flex items-start gap-compact">
                            <RadioGroupItem value={policy} id={`crm-order-settings-policy-${policy}`} className="mt-1" />
                            <div className="space-y-tight">
                                <Label htmlFor={`crm-order-settings-policy-${policy}`}>{t(`crm.orders.policy.${policy}.label`)}</Label>
                                <p className="text-xs text-content-subtle">{t(`crm.orders.policy.${policy}.hint`)}</p>
                            </div>
                        </div>
                    ))}
                </RadioGroup>
            </Card>
            <Card className="space-y-default">
                <div className="space-y-tight">
                    <Heading level={3} id="crm-order-settings-review-heading">
                        {t('crm.settings.orderSettings.reviewHeading')}
                    </Heading>
                    <p className="text-sm text-content-muted" id="crm-order-settings-open-orders">
                        {t('crm.settings.orderSettings.openOrders', { count: settings.openOrders })}{' '}
                        <Link href={ordersHref} className="text-content-emphasis hover:underline" id="crm-order-settings-orders-link">
                            {t('crm.settings.orderSettings.reviewLink')}
                        </Link>
                    </p>
                    <p className="text-xs text-content-subtle">{t('crm.settings.orderSettings.reviewBody')}</p>
                </div>
                <div className="flex items-center gap-compact">
                    <Checkbox
                        id="crm-order-settings-reviewed"
                        checked={reviewed}
                        disabled={!changing}
                        onCheckedChange={(on) => setReviewed(on === true)}
                    />
                    <Label htmlFor="crm-order-settings-reviewed">{t('crm.settings.orderSettings.reviewed', { count: settings.openOrders })}</Label>
                </div>
            </Card>
            {notice && (
                <InlineNotice variant={notice.variant} id="crm-order-settings-notice">
                    {notice.text}
                </InlineNotice>
            )}
            <div className="flex flex-wrap items-center gap-compact">
                <Button variant="primary" type="submit" disabled={saving} loading={saving} id="crm-order-settings-save">
                    {t('crm.settings.save')}
                </Button>
                <span className="text-xs text-content-muted">
                    {t('crm.settings.orderSettings.lastSaved', { when: formatDateTime(settings.updatedAt) })}
                </span>
            </div>
        </form>
    );
}
