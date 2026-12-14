'use client';

/**
 * Add or edit one catalogue product (Inflect Business P06.3d). A new product
 * starts in euros at the workspace's default tax rate. An edit sends only
 * what changed and the version on screen; retiring a product is switching
 * off "offered in new quotes", which keeps every quote that already priced
 * it unchanged (a revision copies the price it used). A change refused as
 * stale closes the dialog, and the list reloads and says so, so a colleague's
 * edit is never overwritten unseen.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Modal } from '@/components/ui/modal';
import { Switch } from '@/components/ui/switch';
import { crmSend } from '@/lib/crm/send';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { productBody, productDraftOf, type ProductDraft, type ProductRow } from './product-settings-ui';

/** The longest values the server takes (`usecases/crm/products.ts`). */
const PRODUCT_NAME_MAX = 200;
const UNIT_LABEL_MAX = 20;

export function ProductFormModal({
    product,
    defaultTaxRatePercent,
    onClose,
    onSaved,
    onStale,
}: {
    /** The product being edited, or null for a new one. */
    product: ProductRow | null;
    defaultTaxRatePercent: string;
    onClose: () => void;
    onSaved: (saved: ProductRow) => void;
    onStale: () => void;
}) {
    const t = useTranslations('modules');
    const apiUrl = useTenantApiUrl();
    const [draft, setDraft] = useState<ProductDraft>(() => productDraftOf(product, defaultTaxRatePercent));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const title = product ? t('crm.settings.products.form.editTitle') : t('crm.settings.products.form.addTitle');
    const description = t('crm.settings.products.form.description');

    function set<K extends keyof ProductDraft>(key: K, value: ProductDraft[K]) {
        setDraft((prev) => ({ ...prev, [key]: value }));
    }

    async function save() {
        const built = productBody(draft, product);
        if (!built.ok) {
            setError(t(`crm.settings.products.form.missing.${built.missing}` as Parameters<typeof t>[0]));
            return;
        }
        setSaving(true);
        setError(null);
        const result = product
            ? await crmSend<ProductRow>(apiUrl(`/admin/crm/products/${product.id}`), 'PATCH', built.body, t('crm.settings.saveFailed'))
            : await crmSend<ProductRow>(apiUrl('/admin/crm/products'), 'POST', built.body, t('crm.settings.saveFailed'));
        setSaving(false);
        if (result.ok) {
            onSaved(result.body);
            return;
        }
        if (result.reason === 'CRM_STALE_VERSION') {
            onStale();
            return;
        }
        setError(result.message);
    }

    return (
        <Modal
            showModal
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={title}
            description={description}
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <form
                    className="space-y-default"
                    onSubmit={(e) => {
                        e.preventDefault();
                        void save();
                    }}
                >
                    <FormField label={t('crm.settings.products.form.name')} required>
                        <Input
                            id="crm-product-name"
                            value={draft.productName}
                            maxLength={PRODUCT_NAME_MAX}
                            autoComplete="off"
                            onChange={(e) => set('productName', e.target.value)}
                        />
                    </FormField>
                    <div className="grid gap-default md:grid-cols-2">
                        <FormField label={t('crm.settings.products.form.unit')} hint={t('crm.settings.products.form.unitHint')} required>
                            <Input
                                id="crm-product-unit"
                                value={draft.unitLabel}
                                maxLength={UNIT_LABEL_MAX}
                                autoComplete="off"
                                onChange={(e) => set('unitLabel', e.target.value)}
                            />
                        </FormField>
                        <FormField label={t('crm.settings.products.form.currency')} required>
                            <Input
                                id="crm-product-currency"
                                value={draft.currency}
                                maxLength={3}
                                autoComplete="off"
                                onChange={(e) => set('currency', e.target.value.toUpperCase())}
                            />
                        </FormField>
                        <FormField label={t('crm.settings.products.form.price')} hint={t('crm.settings.products.form.priceHint')} required>
                            <Input
                                id="crm-product-price"
                                value={draft.unitPrice}
                                inputMode="decimal"
                                autoComplete="off"
                                onChange={(e) => set('unitPrice', e.target.value)}
                            />
                        </FormField>
                        <FormField label={t('crm.settings.products.form.tax')} required>
                            <Input
                                id="crm-product-tax"
                                value={draft.taxRatePercent}
                                inputMode="decimal"
                                autoComplete="off"
                                onChange={(e) => set('taxRatePercent', e.target.value)}
                            />
                        </FormField>
                    </div>
                    {product && (
                        <div className="space-y-tight">
                            <div className="flex items-center gap-compact">
                                <Switch
                                    id="crm-product-active"
                                    checked={draft.active}
                                    onCheckedChange={(on) => set('active', on)}
                                    aria-describedby="crm-product-active-help"
                                />
                                <Label htmlFor="crm-product-active">{t('crm.settings.products.form.active')}</Label>
                            </div>
                            <p id="crm-product-active-help" className="text-xs text-content-subtle">
                                {t('crm.settings.products.form.activeHelp')}
                            </p>
                        </div>
                    )}
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="crm-product-error">
                            {error}
                        </p>
                    )}
                </form>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('crm.common.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void save()} disabled={saving} loading={saving} id="crm-product-save">
                        {t('crm.settings.save')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
