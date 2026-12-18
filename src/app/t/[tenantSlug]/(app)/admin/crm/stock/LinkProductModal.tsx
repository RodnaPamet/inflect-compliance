'use client';

/**
 * Links a CRM product to one item of the stock system (Inflect Business
 * P10.2b). The item is fixed: it was chosen from the stock system's own list.
 * The product is chosen by name, and once chosen its current link on this
 * connection is read, shown, and named in the request, so a change made
 * meanwhile is refused rather than overwritten. The server asks the stock
 * system first, and records the item's unit with the link: an item it does
 * not hold, or one another product holds, is refused.
 *
 * One command id per change: the same product, item and replaced link sent
 * again after a lost answer replays the first result; anything else is a new
 * command.
 */
import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { AsyncCombobox, type AsyncOption } from '@/components/ui/async-combobox';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Modal } from '@/components/ui/modal';
import { apiGet } from '@/lib/api-client';
import { crmSend } from '@/lib/crm/send';
import { stockCommandFor, stockConnectionPath, stockLinkBody, stockProductLinkPath } from '@/lib/crm/stock/screens';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import type { StockItemWire, StockLinkPageWire, StockLinkResultWire, StockLinkWire } from './stock-settings-ui';

/** The product's link as last read: still reading, or the link (null when it has none). */
type Current = { state: 'idle' } | { state: 'reading' } | { state: 'read'; link: StockLinkWire | null } | { state: 'failed' };

export function LinkProductModal({
    connectionId,
    item,
    onClose,
    onDone,
}: {
    connectionId: string;
    item: Pick<StockItemWire, 'externalItemId' | 'itemLabel' | 'unitCode'>;
    onClose: () => void;
    onDone: (result: StockLinkResultWire) => void;
}) {
    const t = useTranslations('modules');
    const apiUrl = useTenantApiUrl();
    const [productId, setProductId] = useState<string | null>(null);
    // The read is kept with the product it answers for, so a change of
    // product reads as "reading" until its own answer arrives, with no state
    // set in the effect itself.
    const [currentRead, setCurrentRead] = useState<{ forId: string; result: Current } | null>(null);
    const current: Current = !productId
        ? { state: 'idle' }
        : currentRead && currentRead.forId === productId
          ? currentRead.result
          : { state: 'reading' };
    const [command, setCommand] = useState<{ key: string; id: string } | null>(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [warning, setWarning] = useState<string | null>(null);

    useEffect(() => {
        if (!productId) return;
        let live = true;
        apiGet<StockLinkPageWire>(apiUrl(stockProductLinkPath(connectionId, productId))).then(
            (page) => {
                if (live) setCurrentRead({ forId: productId, result: { state: 'read', link: page.links[0] ?? null } });
            },
            () => {
                if (live) setCurrentRead({ forId: productId, result: { state: 'failed' } });
            },
        );
        return () => {
            live = false;
        };
    }, [apiUrl, connectionId, productId]);

    const search = useCallback(
        async (query: string, signal: AbortSignal): Promise<AsyncOption[]> => {
            const params = new URLSearchParams({ limit: '20' });
            if (query.trim()) params.set('q', query.trim());
            try {
                const page = await apiGet<{ products: Array<{ id: string; productName: string }> }>(apiUrl(`/crm/products?${params.toString()}`), undefined, {
                    signal,
                });
                return page.products.map((p) => ({ value: p.id, label: p.productName }));
            } catch {
                return [];
            }
        },
        [apiUrl],
    );

    async function save() {
        if (current.state === 'reading') return;
        if (current.state === 'failed') {
            setError(t('crm.settings.stock.link.currentUnread'));
            return;
        }
        const draft = {
            productId,
            externalItemId: item.externalItemId,
            expectedLinkId: current.state === 'read' ? (current.link?.id ?? null) : null,
        };
        const next = stockCommandFor(command, draft);
        const built = stockLinkBody(draft, next.id);
        if (!built.ok) {
            setError(t('crm.settings.stock.link.needProduct'));
            return;
        }
        setCommand(next);
        setSaving(true);
        setError(null);
        setWarning(null);
        const result = await crmSend<StockLinkResultWire>(apiUrl(stockConnectionPath(connectionId, 'links')), 'POST', built.body, t('crm.settings.saveFailed'));
        setSaving(false);
        if (result.ok) {
            onDone(result.body);
            return;
        }
        if (result.reason === 'CRM_STOCK_LINK_CHANGED') {
            const latest = result.details?.current;
            setCurrentRead({ forId: built.body.productId, result: { state: 'read', link: latest && typeof latest === 'object' ? (latest as StockLinkWire) : null } });
            setWarning(t('crm.settings.stock.link.changed'));
            return;
        }
        if (result.reason === 'CRM_STOCK_ITEM_TAKEN') {
            setError(t('crm.settings.stock.link.itemTaken'));
            return;
        }
        setError(result.message);
    }

    const title = t('crm.settings.stock.link.title');
    const description = t('crm.settings.stock.link.body', {
        item: item.itemLabel ?? item.externalItemId,
        unit: item.unitCode,
    });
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
                    <FormField label={t('crm.settings.stock.link.product')} required>
                        <AsyncCombobox
                            id="crm-stock-link-product"
                            value={productId}
                            onChange={(o) => {
                                setProductId(o?.value ?? null);
                                setWarning(null);
                                setError(null);
                            }}
                            onSearch={search}
                            placeholder={t('crm.settings.stock.link.productPlaceholder')}
                            searchPlaceholder={t('crm.settings.stock.link.productSearch')}
                            matchTriggerWidth
                        />
                    </FormField>
                    {current.state === 'read' && current.link && (
                        <p className="text-sm text-content-muted" id="crm-stock-link-current">
                            {current.link.externalItemId === item.externalItemId
                                ? t('crm.settings.stock.link.alreadyLinked')
                                : t('crm.settings.stock.link.replaces', { item: current.link.externalItemId })}
                        </p>
                    )}
                    {warning && (
                        <InlineNotice variant="warning" id="crm-stock-link-warning">
                            {warning}
                        </InlineNotice>
                    )}
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="crm-stock-link-error">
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
                    <Button
                        variant="primary"
                        onClick={() => void save()}
                        disabled={saving || current.state === 'reading'}
                        loading={saving}
                        id="crm-stock-link-save"
                    >
                        {t('crm.settings.stock.link.save')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
