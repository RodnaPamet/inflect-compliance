'use client';

/**
 * One stock connection beside the list (Inflect Business P10.2b): what it
 * holds, when its deliveries and returns were last read, the changes a sales
 * manager may make, and the stock system's items with the product linked to
 * each. Every change names the version on screen and is offered as the server
 * decides it (`can`); a stale refusal reads the connection again and asks the
 * person to act again. Nothing here writes to the stock system: a link is
 * CRM's own record of which item a product is.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Link2, Link2Off, Pause, Pencil, Play, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { crmSend } from '@/lib/crm/send';
import { newStockCommandId, stockConnectionPath, stockItemsPath, stockLinkBody } from '@/lib/crm/stock/screens';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { SettingsNameModal } from '../SettingsNameModal';
import { LinkProductModal } from './LinkProductModal';
import { UnlinkProductDialog } from './UnlinkProductDialog';
import {
    STOCK_LABEL_MAX,
    stockConnectionChangeBody,
    stockConnectionInUse,
    type StockConnectionDetailWire,
    type StockItemPageWire,
    type StockItemWire,
    type StockLinkResultWire,
} from './stock-settings-ui';

type Notice = { variant: 'success' | 'warning' | 'error'; text: string };
type UnlinkTarget = { linkId: string; productId: string; productName: string; externalItemId: string; commandId: string };

export function StockConnectionSheet({
    connectionId,
    onClose,
    onChanged,
}: {
    connectionId: string;
    onClose: () => void;
    /** A change was recorded: the list reads again. */
    onChanged: () => void;
}) {
    const t = useTranslations('modules');
    const apiUrl = useTenantApiUrl();
    const { data, error, mutate } = useTenantSWR<StockConnectionDetailWire>(stockConnectionPath(connectionId));
    const [busy, setBusy] = useState(false);
    const [renaming, setRenaming] = useState(false);
    const [notice, setNotice] = useState<Notice | null>(null);
    const [query, setQuery] = useState('');
    const [search, setSearch] = useState('');
    const [cursor, setCursor] = useState<string | null>(null);
    const [linking, setLinking] = useState<StockItemWire | null>(null);
    const [unlinking, setUnlinking] = useState<UnlinkTarget | null>(null);
    const [unlinkOpen, setUnlinkOpen] = useState(false);
    const connection = data ?? null;
    const browsing = connection !== null && stockConnectionInUse(connection) && connection.can.link;
    const items = useTenantSWR<StockItemPageWire>(browsing ? stockItemsPath(connectionId, { search, cursor }) : null);
    const title = connection?.connectionLabel ?? t('crm.settings.stock.loading');

    /** Read the connection again after a refusal that says it moved. */
    async function reloadStale() {
        await mutate();
        setNotice({ variant: 'warning', text: t('crm.settings.stock.stale') });
    }

    async function changeState(current: StockConnectionDetailWire) {
        setBusy(true);
        setNotice(null);
        const stopping = stockConnectionInUse(current);
        const result = await crmSend<StockConnectionDetailWire>(
            apiUrl(stockConnectionPath(current.id)),
            'PATCH',
            stockConnectionChangeBody(current, { disabled: stopping }),
            t('crm.settings.saveFailed'),
        );
        setBusy(false);
        if (result.ok) {
            await mutate(result.body, { revalidate: false });
            setNotice({ variant: 'success', text: stockConnectionInUse(result.body) ? t('crm.settings.stock.usedAgain') : t('crm.settings.stock.stoppedNotice') });
            onChanged();
        } else if (result.reason === 'CRM_STALE_VERSION') {
            await reloadStale();
        } else {
            setNotice({ variant: 'error', text: result.message });
        }
    }

    function linkDone(result: StockLinkResultWire) {
        if (result.outcome === 'LINKED' && result.link) {
            setNotice({ variant: 'success', text: t('crm.settings.stock.linked', { product: result.link.productName, item: result.link.externalItemId }) });
        } else if (result.outcome === 'UNLINKED' && result.retired) {
            setNotice({ variant: 'success', text: t('crm.settings.stock.unlinked', { product: result.retired.productName }) });
        } else {
            setNotice({ variant: 'success', text: t('crm.settings.stock.unchanged') });
        }
        void items.mutate();
        void mutate();
        onChanged();
    }

    async function unlink(target: UnlinkTarget) {
        const built = stockLinkBody({ productId: target.productId, externalItemId: null, expectedLinkId: target.linkId }, target.commandId);
        if (!built.ok) return;
        const result = await crmSend<StockLinkResultWire>(apiUrl(stockConnectionPath(connectionId, 'links')), 'POST', built.body, t('crm.settings.saveFailed'));
        if (result.ok) {
            linkDone(result.body);
            return;
        }
        if (result.reason === 'CRM_STOCK_LINK_CHANGED') {
            void items.mutate();
            setNotice({ variant: 'warning', text: t('crm.settings.stock.link.changed') });
            return;
        }
        setNotice({ variant: 'error', text: result.message });
    }

    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="lg" title={title}>
            <Sheet.Header
                title={title}
                description={connection ? t(`crm.settings.stock.providerName.${connection.provider}` as Parameters<typeof t>[0]) : undefined}
            />
            <Sheet.Body>
                {error && !connection ? (
                    <InlineNotice variant="error" id="crm-stock-sheet-error">
                        {t('crm.common.loadFailed')}
                    </InlineNotice>
                ) : !connection ? (
                    <p className="text-sm text-content-muted">{t('crm.settings.stock.loading')}</p>
                ) : (
                    <div className="space-y-section" id="crm-stock-sheet">
                        {notice && (
                            <InlineNotice variant={notice.variant} id="crm-stock-sheet-notice">
                                {notice.text}
                            </InlineNotice>
                        )}
                        <div className="space-y-tight">
                            <div className="flex flex-wrap items-center gap-tight">
                                <StatusBadge variant={stockConnectionInUse(connection) ? 'info' : 'neutral'} size="sm">
                                    {stockConnectionInUse(connection) ? t('crm.settings.stock.inUse') : t('crm.settings.stock.stopped')}
                                </StatusBadge>
                                <span className="text-sm text-content-muted">
                                    {t('crm.settings.stock.counts', {
                                        links: connection.linkCount,
                                        applied: connection.movementCounts.applied,
                                        rejected: connection.movementCounts.rejected,
                                    })}
                                </span>
                            </div>
                            <p className="text-sm text-content-muted" id="crm-stock-sheet-last-read">
                                {connection.movementsReadAt
                                    ? t('crm.settings.stock.lastRead', {
                                          when: formatDateTime(connection.movementsReadAt),
                                          outcome: t(
                                              `crm.orders.fulfilment.refresh.outcome.${connection.movementsReadOutcome ?? 'PROVIDER_FAILED'}` as Parameters<typeof t>[0],
                                          ),
                                      })
                                    : t('crm.settings.stock.neverRead')}
                            </p>
                            {!connection.providerOffered && (
                                <p className="text-sm text-content-muted" id="crm-stock-sheet-not-offered">
                                    {t('crm.settings.stock.notOffered')}
                                </p>
                            )}
                            {connection.providerOffered && !stockConnectionInUse(connection) && connection.can.edit && !connection.can.resume && (
                                <p className="text-sm text-content-muted" id="crm-stock-sheet-resume-held">
                                    {t('crm.settings.stock.resumeHeld')}
                                </p>
                            )}
                        </div>

                        {browsing && (
                            <section className="space-y-default" aria-labelledby="crm-stock-items-heading">
                                <div className="space-y-tight">
                                    <Heading level={3} id="crm-stock-items-heading">
                                        {t('crm.settings.stock.itemsHeading')}
                                    </Heading>
                                    <p className="text-sm text-content-muted">{t('crm.settings.stock.itemsBody')}</p>
                                </div>
                                <form
                                    className="flex flex-wrap items-end gap-compact"
                                    onSubmit={(e) => {
                                        e.preventDefault();
                                        setCursor(null);
                                        setSearch(query.trim());
                                    }}
                                >
                                    <Input
                                        id="crm-stock-items-search"
                                        className="min-w-0 flex-1"
                                        value={query}
                                        maxLength={80}
                                        autoComplete="off"
                                        aria-label={t('crm.settings.stock.itemsSearch')}
                                        placeholder={t('crm.settings.stock.itemsSearch')}
                                        onChange={(e) => setQuery(e.target.value)}
                                    />
                                    <Button type="submit" variant="secondary" size="sm" icon={<Search />} id="crm-stock-items-search-go">
                                        {t('crm.settings.stock.itemsSearchGo')}
                                    </Button>
                                </form>
                                {items.error && !items.data ? (
                                    <InlineNotice variant="error" id="crm-stock-items-error">
                                        {t('crm.settings.stock.itemsFailed')}
                                    </InlineNotice>
                                ) : !items.data ? (
                                    <p className="text-sm text-content-muted">{t('crm.settings.stock.loading')}</p>
                                ) : items.data.items.length === 0 ? (
                                    <p className="text-sm text-content-muted" id="crm-stock-items-none">
                                        {t('crm.settings.stock.noItemsHint')}
                                    </p>
                                ) : (
                                    <ul className="space-y-tight" id="crm-stock-items">
                                        {items.data.items.map((item) => (
                                            <ShadedRow as="li" key={item.externalItemId} className="flex flex-wrap items-center gap-compact text-sm">
                                                <span className="min-w-0 flex-1 space-y-tight">
                                                    <span className="block font-medium text-content-default">{item.itemLabel ?? item.externalItemId}</span>
                                                    <span className="block text-content-muted">
                                                        {t('crm.settings.stock.itemLine', { item: item.externalItemId, unit: item.unitCode })}
                                                    </span>
                                                    <span className="block text-content-muted">
                                                        {item.linkedProduct
                                                            ? t('crm.settings.stock.itemLinkedTo', { product: item.linkedProduct.productName })
                                                            : t('crm.settings.stock.itemNotLinked')}
                                                    </span>
                                                </span>
                                                {item.linkedProduct ? (
                                                    <Button
                                                        variant="secondary"
                                                        size="sm"
                                                        icon={<Link2Off />}
                                                        onClick={() => {
                                                            const linked = item.linkedProduct;
                                                            if (!linked) return;
                                                            setNotice(null);
                                                            setUnlinking({
                                                                linkId: linked.linkId,
                                                                productId: linked.productId,
                                                                productName: linked.productName,
                                                                externalItemId: item.externalItemId,
                                                                commandId: newStockCommandId(),
                                                            });
                                                            setUnlinkOpen(true);
                                                        }}
                                                        id={`crm-stock-unlink-${item.externalItemId}`}
                                                    >
                                                        {t('crm.settings.stock.unlink')}
                                                    </Button>
                                                ) : (
                                                    <Button
                                                        variant="secondary"
                                                        size="sm"
                                                        icon={<Link2 />}
                                                        onClick={() => {
                                                            setNotice(null);
                                                            setLinking(item);
                                                        }}
                                                        id={`crm-stock-link-${item.externalItemId}`}
                                                    >
                                                        {t('crm.settings.stock.linkProduct')}
                                                    </Button>
                                                )}
                                            </ShadedRow>
                                        ))}
                                    </ul>
                                )}
                                {(cursor !== null || items.data?.nextCursor) && (
                                    <div className="flex flex-wrap items-center gap-compact">
                                        {cursor !== null && (
                                            <Button variant="ghost" size="sm" onClick={() => setCursor(null)} id="crm-stock-items-first">
                                                {t('crm.settings.stock.itemsFirst')}
                                            </Button>
                                        )}
                                        {items.data?.nextCursor && (
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                onClick={() => setCursor(items.data?.nextCursor ?? null)}
                                                id="crm-stock-items-next"
                                            >
                                                {t('crm.settings.stock.itemsNext')}
                                            </Button>
                                        )}
                                    </div>
                                )}
                            </section>
                        )}

                        {connection.can.edit && (
                            <div className="flex flex-wrap items-center gap-compact border-t border-border-subtle pt-3">
                                {stockConnectionInUse(connection) && (
                                    <Button variant="secondary" size="sm" icon={<Pencil />} disabled={busy} onClick={() => setRenaming(true)} id="crm-stock-rename">
                                        {t('crm.settings.stock.rename')}
                                    </Button>
                                )}
                                {(stockConnectionInUse(connection) || connection.can.resume) && (
                                    <Button
                                        variant="secondary"
                                        size="sm"
                                        icon={stockConnectionInUse(connection) ? <Pause /> : <Play />}
                                        loading={busy}
                                        disabled={busy}
                                        onClick={() => void changeState(connection)}
                                        id="crm-stock-toggle-use"
                                    >
                                        {stockConnectionInUse(connection) ? t('crm.settings.stock.stopUsing') : t('crm.settings.stock.useAgain')}
                                    </Button>
                                )}
                            </div>
                        )}
                    </div>
                )}
            </Sheet.Body>
            {connection && renaming && (
                <SettingsNameModal
                    open
                    title={t('crm.settings.stock.renameTitle')}
                    description={t('crm.settings.stock.renameBody')}
                    label={t('crm.settings.stock.labelField')}
                    initialName={connection.connectionLabel}
                    maxLength={STOCK_LABEL_MAX}
                    onClose={() => setRenaming(false)}
                    onSubmit={async (name) => {
                        const result = await crmSend<StockConnectionDetailWire>(
                            apiUrl(stockConnectionPath(connection.id)),
                            'PATCH',
                            stockConnectionChangeBody(connection, { connectionLabel: name }),
                            t('crm.settings.saveFailed'),
                        );
                        if (result.ok) {
                            setRenaming(false);
                            await mutate(result.body, { revalidate: false });
                            setNotice({ variant: 'success', text: t('crm.settings.stock.renamed', { name: result.body.connectionLabel }) });
                            onChanged();
                            return null;
                        }
                        if (result.reason === 'CRM_STALE_VERSION') {
                            setRenaming(false);
                            await reloadStale();
                            return null;
                        }
                        return result.message;
                    }}
                />
            )}
            {linking && (
                <LinkProductModal
                    connectionId={connectionId}
                    item={linking}
                    onClose={() => setLinking(null)}
                    onDone={(result) => {
                        setLinking(null);
                        linkDone(result);
                    }}
                />
            )}
            {unlinking && (
                <UnlinkProductDialog
                    open={unlinkOpen}
                    setOpen={setUnlinkOpen}
                    productName={unlinking.productName}
                    itemId={unlinking.externalItemId}
                    onConfirm={() => unlink(unlinking)}
                />
            )}
        </Sheet>
    );
}
