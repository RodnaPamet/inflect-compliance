'use client';

/**
 * Write a reorder rule, or change one (Inflect Business P25.3d1). Only
 * suppliers whose terms for the item are in use are offered, because a
 * suggestion is priced from them. A change sends what changed and names the
 * version on screen.
 */
import { useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import type { ErpPurchasingDesk } from '@/app-layer/usecases/erp/purchasing-screens';
import type { ErpReorderRuleView } from '@/app-layer/usecases/erp/reorder-rules';
import type { ErpSupplierItemTermView } from '@/app-layer/usecases/erp/supplier-terms';
import type { Wire } from '@/lib/erp/ledger-ui';
import { PURCHASING_USE_VALUES, reorderRuleBody, reorderRuleChange, type ReorderRuleForm } from '@/lib/erp/purchasing-ui';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl, useTenantHref } from '@/lib/tenant-context-provider';
import { ItemPicker } from '../../_shared/ItemPicker';
import { codeOptions, Picker } from '../../_shared/Picker';
import type { ErpPage } from '../../_shared/use-erp-list';
import { READ_FRESH, usePurchasingT } from '../../_shared/use-purchasing-ui';

type RuleWire = Wire<ErpReorderRuleView>;

export function ReorderRuleModal({
    desk,
    rule,
    onClose,
    onDone,
    onStale,
}: {
    desk: Wire<ErpPurchasingDesk>;
    /** The rule being changed; null writes a new one. */
    rule: RuleWire | null;
    onClose: () => void;
    onDone: () => void;
    onStale: () => void;
}) {
    const t = usePurchasingT();
    const apiUrl = useTenantApiUrl();
    const tenantHref = useTenantHref();
    const [form, setForm] = useState<ReorderRuleForm>({
        itemId: rule?.itemId ?? null,
        warehouseId: rule?.warehouseId ?? (desk.warehouses.length === 1 ? desk.warehouses[0].id : null),
        supplierId: rule?.supplierId ?? null,
        reorderPoint: rule?.reorderPoint ?? '',
        reorderQuantity: rule?.reorderQuantity ?? '',
        active: rule?.active ?? true,
    });
    const [item, setItem] = useState<{ label: string; unitCode: string } | null>(
        rule ? { label: `${rule.item.sku} · ${rule.item.itemLabel}`, unitCode: rule.item.unit.unitCode } : null,
    );
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const terms = useTenantSWR<ErpPage<Wire<ErpSupplierItemTermView>>>(
        form.itemId ? `/erp/purchasing/supplier-terms?itemId=${encodeURIComponent(form.itemId)}&active=true&limit=100` : null, READ_FRESH,
    );
    const suppliers = (terms.data?.items ?? []).map((x) => ({ value: x.supplierId, label: `${x.supplier.supplierNumber} · ${x.supplier.legalName}` }));
    // A rule keeps its supplier on screen when that supplier's terms are no longer in use.
    if (rule && !suppliers.some((s) => s.value === rule.supplierId)) {
        suppliers.push({ value: rule.supplierId, label: `${rule.supplier.supplierNumber} · ${rule.supplier.legalName}` });
    }

    function change(patch: Partial<ReorderRuleForm>) {
        setForm((current) => ({ ...current, ...patch }));
    }

    async function submit() {
        const built = rule ? reorderRuleChange(rule, form) : reorderRuleBody(form);
        if (!built.ok) {
            setError(t(`rules.need.${built.missing}`));
            return;
        }
        setSaving(true);
        setError(null);
        const path = '/erp/purchasing/reorder-rules';
        const result = rule
            ? await erpSend(apiUrl(`${path}/${rule.id}`), built.body, t('common.actFailed'), 'PATCH')
            : await erpSend(apiUrl(path), built.body, t('common.actFailed'));
        setSaving(false);
        if (result.ok) return onDone();
        setError(result.reason === 'ERP_STALE_VERSION' ? t('common.staleReopen') : result.message);
        if (result.status === 409) onStale();
    }

    const title = rule ? t('rules.editTitle') : t('rules.newTitle');
    const description = t('rules.formDescription');
    const inUnit = (key: string) => (item ? t('common.inUnit', { label: t(key), unit: item.unitCode }) : t(key));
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
                    {rule ? (
                        <p className="text-sm text-content-default" id="erp-reorder-rule-subject">
                            {item?.label} · {rule.warehouse.warehouseLabel}
                        </p>
                    ) : (
                        <>
                            <FormField label={t('field.item')} required>
                                <ItemPicker
                                    id="erp-reorder-rule-item"
                                    selected={form.itemId && item ? { id: form.itemId, label: item.label } : null}
                                    onSelect={(picked) => {
                                        setItem({ label: `${picked.sku} · ${picked.itemLabel}`, unitCode: picked.unit.unitCode });
                                        change({ itemId: picked.id, supplierId: null });
                                    }}
                                />
                            </FormField>
                            <FormField label={t('field.warehouse')} required>
                                <Picker
                                    id="erp-reorder-rule-warehouse"
                                    search
                                    options={desk.warehouses.map((w) => ({ value: w.id, label: `${w.warehouseCode} · ${w.warehouseLabel}` }))}
                                    value={form.warehouseId}
                                    onChange={(warehouseId) => change({ warehouseId })}
                                />
                            </FormField>
                        </>
                    )}
                    <FormField label={t('field.supplier')} required description={t('rules.supplierHint')}>
                        <Picker id="erp-reorder-rule-supplier" search options={suppliers} value={form.supplierId} onChange={(supplierId) => change({ supplierId })} />
                    </FormField>
                    {terms.data && terms.data.items.length === 0 && (
                        <p className="text-sm text-content-warning" id="erp-reorder-rule-no-terms">
                            {t('rules.withoutTerms')}{' '}
                            <Link href={tenantHref('/erp/purchasing/supplier-terms')} className="text-content-info hover:underline">
                                {t('rules.openTerms')}
                            </Link>
                        </p>
                    )}
                    <div className="grid grid-cols-1 gap-compact md:grid-cols-2">
                        <FormField label={inUnit('proposals.reorderPoint')} required description={t('rules.pointHint')}>
                            <Input
                                id="erp-reorder-rule-point"
                                inputMode="decimal"
                                autoComplete="off"
                                maxLength={24}
                                value={form.reorderPoint}
                                onChange={(e) => change({ reorderPoint: e.target.value })}
                            />
                        </FormField>
                        <FormField label={inUnit('rules.reorderQuantity')} required description={t('rules.quantityHint')}>
                            <Input
                                id="erp-reorder-rule-quantity"
                                inputMode="decimal"
                                autoComplete="off"
                                maxLength={24}
                                value={form.reorderQuantity}
                                onChange={(e) => change({ reorderQuantity: e.target.value })}
                            />
                        </FormField>
                    </div>
                    {rule && (
                        <FormField label={t('field.status')}>
                            <Picker
                                id="erp-reorder-rule-use"
                                options={codeOptions(PURCHASING_USE_VALUES, (v) => t(`use.${v}`))}
                                value={form.active ? 'active' : 'retired'}
                                onChange={(use) => change({ active: use !== 'retired' })}
                            />
                        </FormField>
                    )}
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="erp-reorder-rule-error">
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
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="erp-reorder-rule-save">
                        {t('rules.save')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
