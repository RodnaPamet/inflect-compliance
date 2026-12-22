'use client';

/**
 * Warehouse work (Inflect Business P25.2c): the page a clerk holds in one
 * hand. Which job, warehouse and document are open is written to the URL in
 * place, so a link from an order or a transfer opens its work and a reload
 * comes back to it. A list that was not sent is never dropped unasked. No
 * cost or price is shown here.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ToggleGroup } from '@/components/ui/toggle-group';
import type { ErpStockAccess } from '@/app-layer/usecases/erp/inventory-screens';
import { WAREHOUSE_JOBS, warehouseJobOf, type WarehouseJob } from '@/lib/erp/warehouse-work-ui';
import { stockTransferLabel } from '@/lib/erp/stock-transfers';
import { useUnsavedNavigationGuard, useUnsavedChangesWarning } from '@/lib/hooks';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { SelectField } from '../_shared/SelectField';
import type { WarehouseChoice, WarehouseDetail } from '../_shared/stock-types';
import { useErpT } from '../_shared/use-erp-ui';
import { DiscardWorkDialog } from './DiscardWorkDialog';
import type { WorkDocument } from './DocumentField';
import { FindPanel } from './FindPanel';
import { PickPanel } from './PickPanel';
import { ReceivePanel } from './ReceivePanel';
import { TransferPanel } from './TransferPanel';
import type { WorkDone } from './work-types';

interface Where {
    job: WarehouseJob;
    warehouseId: string;
    document: WorkDocument | null;
}

function writeUrl({ job, warehouseId, document }: Where) {
    const url = new URL(window.location.href);
    url.search = '';
    url.searchParams.set('job', job);
    if (warehouseId) url.searchParams.set('warehouse', warehouseId);
    if (document) url.searchParams.set(document.kind === 'transfer' ? 'transfer' : 'order', document.id);
    window.history.replaceState(window.history.state, '', url.toString());
}

export function WarehouseWorkClient({ access, warehouses, initial, missing }: {
    access: ErpStockAccess;
    warehouses: WarehouseChoice[];
    initial: Where;
    /** The link named a document that is not here. */
    missing: boolean;
}) {
    const t = useErpT();
    const { tenantSlug } = useTenantContext();
    const [where, setWhere] = useState<Where>(initial);
    const [dirty, setDirty] = useState(false);
    const [asked, setAsked] = useState<Where | null>(null);
    const [done, setDone] = useState<WorkDone | null>(null);
    // Each finished or abandoned list is followed by an empty one with a command id of its own.
    const [round, setRound] = useState(0);
    const top = useRef<HTMLDivElement>(null);

    useUnsavedChangesWarning(dirty);
    useUnsavedNavigationGuard(dirty, t('erp.warehouseWork.leaveWarning'));

    const go = useCallback((next: Where) => {
        writeUrl(next);
        setWhere(next);
        setDirty(false);
        setAsked(null);
        setDone(null);
        setRound((n) => n + 1);
    }, []);
    const change = (patch: Partial<Where>) => {
        const next = { ...where, ...patch };
        if (dirty) setAsked(next);
        else go(next);
    };
    const finished = useCallback((result: WorkDone) => {
        setDirty(false);
        setDone(result);
        setRound((n) => n + 1);
    }, []);

    // A long list ends far down a phone; what was recorded is said at the top.
    useEffect(() => {
        if (done) top.current?.scrollIntoView?.({ block: 'start' });
    }, [done]);

    const jobs = access.warehouse ? WAREHOUSE_JOBS : (['find'] as const);
    const job: WarehouseJob = access.warehouse ? where.job : 'find';
    const warehouse = warehouses.find((w) => w.id === where.warehouseId) ?? null;
    const detail = useTenantSWR<WarehouseDetail>(warehouse && job !== 'find' ? `/erp/inventory/warehouses/${warehouse.id}` : null);
    // Read again with the bins: somebody may have frozen it since the page was opened.
    const live = detail.data && detail.data.warehouse.id === warehouse?.id ? detail.data : undefined;
    const status = live?.warehouse.status ?? warehouse?.status;
    const writer = live ? live.warehouse.stockAuthority?.writer ?? null : warehouse?.writer ?? null;
    const closed = !warehouse ? null
        : status === 'FROZEN' ? t('erp.warehouseWork.closed.frozen', { warehouse: warehouse.warehouseCode })
        : status === 'ARCHIVED' ? t('erp.warehouseWork.closed.archived', { warehouse: warehouse.warehouseCode })
        : writer === 'EXTERNAL' ? t('erp.warehouseWork.closed.external', { warehouse: warehouse.warehouseCode })
        : writer === null ? t('erp.warehouseWork.closed.unopened', { warehouse: warehouse.warehouseCode })
        : null;

    const panel = warehouse && {
        warehouseId: warehouse.id,
        bins: live?.bins ?? [],
        // Until its bins are read, a scanned bin would be called unknown.
        disabled: !access.writesActive || !live,
        onDone: finished,
        onDirty: setDirty,
        onStartOver: () => (dirty ? setAsked(where) : go(where)),
    };
    const key = `${job}:${where.warehouseId}:${round}`;

    return (
        <DashboardLayout
            data-testid="erp-warehouse-work"
            header={{ title: t('erp.warehouseWork.title'), description: t('erp.warehouseWork.description') }}
        >
            <div className="max-w-2xl space-y-section" ref={top}>
                <div className="space-y-default">
                    {jobs.length > 1 ? (
                        <ToggleGroup
                            ariaLabel={t('erp.warehouseWork.jobs')}
                            selected={job}
                            selectAction={(next) => {
                                const target = warehouseJobOf(next);
                                if (target !== job) change({ job: target, document: null });
                            }}
                            options={jobs.map((j) => ({ value: j, id: `erp-work-job-${j}`, label: t(`erp.warehouseWork.job.${j}`) }))}
                        />
                    ) : (
                        <p className="text-sm text-content-muted" id="erp-work-read-only">{t('erp.warehouseWork.readOnly')}</p>
                    )}
                    <SelectField
                        id="erp-work-warehouse"
                        label={t('erp.inventory.warehouse')}
                        options={warehouses.map((w) => ({ value: w.id, label: `${w.warehouseCode} · ${w.warehouseLabel}` }))}
                        value={where.warehouseId}
                        onChange={(next) => {
                            if (next !== where.warehouseId) change({ warehouseId: next, document: null });
                        }}
                        search
                    />
                    {!access.writesActive && access.warehouse && <InlineNotice variant="warning" id="erp-work-paused">{t('erp.inventory.paused')}</InlineNotice>}
                    {missing && !where.document && <InlineNotice variant="warning" id="erp-work-missing">{t('erp.warehouseWork.documentMissing')}</InlineNotice>}
                    {done && (
                        <InlineNotice variant="success" id="erp-work-done">
                            <span role="status">
                                {t(`erp.warehouseWork.done.${done.kind}`, { transfer: done.transferNumber === null ? '' : stockTransferLabel(done.transferNumber) })}{' '}
                                <Link href={`/t/${tenantSlug}/erp/inventory?view=movements&open=${done.movementId}`} className="underline">
                                    {t('erp.inventory.movementNamed', { number: done.movementNumber })}
                                </Link>
                            </span>
                        </InlineNotice>
                    )}
                </div>

                {job === 'find' && <FindPanel warehouseId={where.warehouseId || null} />}
                {job !== 'find' && !warehouse && (
                    <p className="text-sm text-content-muted" id="erp-work-ask-warehouse">
                        {t(warehouses.length === 0 ? 'erp.warehouseWork.noWarehouseHint' : 'erp.warehouseWork.askWarehouse')}
                    </p>
                )}
                {job !== 'find' && closed && <InlineNotice variant="warning" id="erp-work-closed">{closed}</InlineNotice>}
                {job !== 'find' && warehouse && !closed && detail.error && !live && <InlineNotice variant="error" id="erp-work-bins-error">{t('erp.inventory.loadFailed')}</InlineNotice>}
                {panel && !closed && job === 'receive' && <ReceivePanel key={key} document={where.document} onDocument={(document) => change({ document })} {...panel} />}
                {panel && !closed && job === 'pick' && <PickPanel key={key} document={where.document} onDocument={(document) => change({ document })} {...panel} />}
                {panel && !closed && job === 'transfer' && <TransferPanel key={key} warehouses={warehouses} {...panel} />}
            </div>
            <DiscardWorkDialog open={asked !== null} onKeep={() => setAsked(null)} onDiscard={() => asked && go(asked)} />
        </DashboardLayout>
    );
}
