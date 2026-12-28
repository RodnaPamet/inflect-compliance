'use client';

/**
 * Record what a supplier sells an item for, or change it (Inflect Business
 * P25.3d1). The unit is one the item is counted in. A change sends what
 * changed, names the version on screen, and moves no order already written.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import type { ErpPurchasingDesk } from '@/app-layer/usecases/erp/purchasing-screens';
import type { ErpSupplierItemTermView } from '@/app-layer/usecases/erp/supplier-terms';
import type { Wire } from '@/lib/erp/ledger-ui';
import { PURCHASING_USE_VALUES, supplierTermBody, supplierTermChange, type SupplierTermForm } from '@/lib/erp/purchasing-ui';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { ItemPicker } from '../_shared/ItemPicker';
import { codeOptions, Picker, type PickerOption } from '../_shared/Picker';
import { READ_FRESH, usePurchasingT } from '../_shared/use-purchasing-ui';

type TermWire = Wire<ErpSupplierItemTermView>;

interface ItemUnits {
    item: { unit: { id: string; unitCode: string } };
    conversions: Array<{ active: boolean; unit: { id: string; unitCode: string } }>;
}

export function SupplierTermModal({
    desk,
    term,
    onClose,
    onDone,
    onStale,
}: {
    desk: Wire<ErpPurchasingDesk>;
    /** The terms being changed; null records new ones. */
    term: TermWire | null;
    onClose: () => void;
    onDone: () => void;
    onStale: () => void;
}) {
    const t = usePurchasingT();
    const apiUrl = useTenantApiUrl();
    const [form, setForm] = useState<SupplierTermForm>({
        supplierId: term?.supplierId ?? null,
        itemId: term?.itemId ?? null,
        supplierSku: term?.supplierSku ?? '',
        purchaseUnitId: term?.purchaseUnitId ?? null,
        minQuantity: term?.minQuantity ?? '1',
        leadTimeDays: String(term?.leadTimeDays ?? 0),
        unitPrice: term?.unitPrice ?? '',
        currency: term?.currency ?? '',
        active: term?.active ?? true,
    });
    const [itemLabel, setItemLabel] = useState('');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const units = useTenantSWR<ItemUnits>(form.itemId ? `/erp/inventory/items/${form.itemId}` : null, READ_FRESH);
    const unitOptions: PickerOption[] = units.data
        ? [units.data.item.unit, ...units.data.conversions.filter((c) => c.active).map((c) => c.unit)].map((u) => ({ value: u.id, label: u.unitCode }))
        : [];
    if (term && !unitOptions.some((u) => u.value === term.purchaseUnitId)) {
        unitOptions.push({ value: term.purchaseUnitId, label: term.purchaseUnit.unitCode });
    }

    function change(patch: Partial<SupplierTermForm>) {
        setForm((current) => ({ ...current, ...patch }));
    }

    async function submit() {
        const built = term ? supplierTermChange(term, form) : supplierTermBody(form);
        if (!built.ok) {
            setError(t(`terms.need.${built.missing}`));
            return;
        }
        setSaving(true);
        setError(null);
        const path = '/erp/purchasing/supplier-terms';
        const result = term
            ? await erpSend(apiUrl(`${path}/${term.id}`), built.body, t('common.actFailed'), 'PATCH')
            : await erpSend(apiUrl(path), built.body, t('common.actFailed'));
        setSaving(false);
        if (result.ok) return onDone();
        setError(result.reason === 'ERP_STALE_VERSION' ? t('common.staleReopen') : result.message);
        if (result.status === 409) onStale();
    }

    const title = term ? t('terms.editTitle') : t('terms.newTitle');
    const description = t('terms.formDescription');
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
                <div className="space-y-default">
                    {term ? (
                        <p className="text-sm text-content-default" id="erp-supplier-term-subject">
                            {term.item.sku} · {term.item.itemLabel} · {term.supplier.legalName}
                        </p>
                    ) : (
                        <>
                            <FormField label={t('field.supplier')} required>
                                <Picker
                                    id="erp-supplier-term-supplier"
                                    search
                                    options={desk.suppliers.map((s) => ({ value: s.id, label: `${s.supplierNumber} · ${s.legalName}` }))}
                                    value={form.supplierId}
                                    onChange={(supplierId) =>
                                        change({ supplierId, currency: desk.suppliers.find((s) => s.id === supplierId)?.currency ?? form.currency })
                                    }
                                />
                            </FormField>
                            {desk.moreSuppliers && <p className="text-xs text-content-muted">{t('common.moreSuppliers')}</p>}
                            <FormField label={t('field.item')} required>
                                <ItemPicker
                                    id="erp-supplier-term-item"
                                    selected={form.itemId ? { id: form.itemId, label: itemLabel } : null}
                                    onSelect={(picked) => {
                                        setItemLabel(`${picked.sku} · ${picked.itemLabel}`);
                                        change({ itemId: picked.id, purchaseUnitId: picked.unit.id });
                                    }}
                                />
                            </FormField>
                        </>
                    )}
                    <div className="grid grid-cols-1 gap-compact md:grid-cols-2">
                        <FormField label={t('field.unitPrice')} required>
                            <Input
                                id="erp-supplier-term-price"
                                inputMode="decimal"
                                autoComplete="off"
                                maxLength={24}
                                value={form.unitPrice}
                                onChange={(e) => change({ unitPrice: e.target.value })}
                            />
                        </FormField>
                        <FormField label={t('field.currency')} required>
                            <Input
                                id="erp-supplier-term-currency"
                                autoComplete="off"
                                autoCapitalize="characters"
                                maxLength={3}
                                value={form.currency}
                                onChange={(e) => change({ currency: e.target.value.toUpperCase() })}
                            />
                        </FormField>
                        <FormField label={t('terms.unit')} required>
                            <Picker
                                id="erp-supplier-term-unit"
                                options={unitOptions}
                                value={form.purchaseUnitId}
                                onChange={(purchaseUnitId) => change({ purchaseUnitId })}
                            />
                        </FormField>
                        <FormField label={t('terms.minimum')} required>
                            <Input
                                id="erp-supplier-term-minimum"
                                inputMode="decimal"
                                autoComplete="off"
                                maxLength={24}
                                value={form.minQuantity}
                                onChange={(e) => change({ minQuantity: e.target.value })}
                            />
                        </FormField>
                        <FormField label={t('terms.leadTimeDays')} required>
                            <Input
                                id="erp-supplier-term-lead"
                                inputMode="numeric"
                                autoComplete="off"
                                maxLength={3}
                                value={form.leadTimeDays}
                                onChange={(e) => change({ leadTimeDays: e.target.value })}
                            />
                        </FormField>
                        <FormField label={t('terms.supplierSku')}>
                            <Input
                                id="erp-supplier-term-sku"
                                autoComplete="off"
                                maxLength={60}
                                value={form.supplierSku}
                                onChange={(e) => change({ supplierSku: e.target.value })}
                            />
                        </FormField>
                    </div>
                    {term && (
                        <FormField label={t('field.status')}>
                            <Picker
                                id="erp-supplier-term-use"
                                options={codeOptions(PURCHASING_USE_VALUES, (v) => t(`use.${v}`))}
                                value={form.active ? 'active' : 'retired'}
                                onChange={(use) => change({ active: use !== 'retired' })}
                            />
                        </FormField>
                    )}
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="erp-supplier-term-error">
                            {error}
                        </p>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('common.back')}
                    </Button>
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="erp-supplier-term-save">
                        {t('terms.save')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
