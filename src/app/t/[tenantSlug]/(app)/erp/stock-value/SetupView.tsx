'use client';

/**
 * How the stock is valued (Inflect Business P26): the company's warehouses,
 * the cost classes that set goods apart, and the dated policies, with every
 * earlier version. The three steps stand in the order they are done.
 */
import { useState } from 'react';
import { PageHeader } from '@/components/layout/PageHeader';
import { FilterToolbar } from '@/components/filters/FilterToolbar';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { Plus } from '@inflect/ui/components/ui/icons/glyphs';
import { formatDate } from '@inflect/ui/lib/format-date';
import { COST_DECISION_STATUSES, costDecisionVariant, groupPolicies, knownCode, type CostClassRow } from '@/lib/erp/costing/value-ui';
import { SheetSection } from '../_shared/RecordSheet';
import { useErpT } from '../_shared/use-erp-ui';
import { AssignWarehouseModal } from './AssignWarehouseModal';
import { ClassItemsModal } from './ClassItemsModal';
import { CostClassModal } from './CostClassModal';
import { PolicyModal } from './PolicyModal';
import { PolicySheet } from './PolicySheet';
import { StopClassModal } from './StopClassModal';
import type { StockValueViewProps } from './StockValueClient';

type Dialog = { is: 'warehouse' | 'policy' | 'addClass' } | { is: 'rename' | 'stop' | 'items'; row: CostClassRow };

export function SetupView({ bookId, today, setup, filterDefs, strip, notice, viewer, refresh }: StockValueViewProps) {
    const t = useErpT();
    const toast = useToast();
    const [dialog, setDialog] = useState<Dialog | null>(null);
    const [policyId, setPolicyId] = useState<string | null>(null);
    const manage = setup?.can.manage === true;
    const classes = setup?.classes ?? [];
    const goodsOf = (id: string | null) => {
        const cls = classes.find((c) => c.id === id);
        return cls ? cls.label : t(id === null ? 'erp.stockValue.setup.policy.general' : 'erp.stockValue.setup.class.unknown');
    };
    const policy = setup?.policies.find((p) => p.id === policyId) ?? null;
    const close = () => setDialog(null);
    const done = (sentence: string) => {
        close();
        toast.success(sentence);
        refresh();
    };
    const stale = () => {
        close();
        toast.error(t('erp.stockValue.stale'));
        refresh();
    };
    const bookOption = filterDefs.find((d) => d.key === 'book')?.options?.find((o) => o.value === bookId);

    return (
        <div className="space-y-section">
            <PageHeader title={t('erp.stockValue.title')} description={t('erp.stockValue.setup.description')} />
            {strip}
            {notice}
            <FilterToolbar filters={filterDefs} />
            {!bookId ? (
                <p className="text-sm text-content-muted">{t('erp.stockValue.emptyBooksDesc')}</p>
            ) : !setup ? (
                <p className="text-sm text-content-muted">{t('erp.stockValue.loading')}</p>
            ) : (
                <>
                    <SheetSection
                        id="erp-stock-setup-warehouses"
                        title={t('erp.stockValue.setup.warehouses')}
                        hint={t('erp.stockValue.setup.warehousesHint')}
                        actions={manage && setup.freeWarehouses.length > 0 ? <Button variant="secondary" size="sm" icon={<Plus />} onClick={() => setDialog({ is: 'warehouse' })} id="erp-stock-setup-warehouse-new">{t('erp.stockValue.col.warehouse')}</Button> : undefined}
                    >
                        {setup.warehouses.length === 0 && <p className="text-sm text-content-muted">{t(setup.freeWarehouses.length > 0 ? 'erp.stockValue.setup.warehousesEmpty' : 'erp.stockValue.setup.warehousesNone')}</p>}
                        <ul className="space-y-tight">
                            {setup.warehouses.map((w) => (
                                <ShadedRow as="li" key={w.id} className="flex flex-wrap items-baseline justify-between gap-x-default gap-y-tight text-sm">
                                    <span className="font-medium text-content-default">{w.warehouseCode}</span>
                                    <span className="text-content-muted">{t('erp.stockValue.setup.warehouseSince', { day: formatDate(w.openingDay), count: w.openingCount })}</span>
                                </ShadedRow>
                            ))}
                        </ul>
                    </SheetSection>

                    <SheetSection
                        id="erp-stock-setup-classes"
                        title={t('erp.stockValue.setup.classes')}
                        hint={t('erp.stockValue.setup.classesHint')}
                        actions={manage ? <Button variant="secondary" size="sm" icon={<Plus />} onClick={() => setDialog({ is: 'addClass' })} id="erp-stock-setup-class-new">{t('erp.stockValue.setup.class.one')}</Button> : undefined}
                    >
                        {classes.length === 0 && <p className="text-sm text-content-muted">{t('erp.stockValue.setup.classesEmpty')}</p>}
                        <ul className="space-y-tight">
                            {classes.map((c) => (
                                <ShadedRow as="li" key={c.id} className="flex flex-wrap items-center justify-between gap-x-default gap-y-tight text-sm" id={`erp-cost-class-${c.id}`}>
                                    <span className="min-w-0 break-words">
                                        <span className="flex flex-wrap items-center gap-compact font-medium text-content-default">
                                            {c.label}
                                            {!c.active && <StatusBadge variant="neutral">{t('erp.stockValue.setup.class.stopped')}</StatusBadge>}
                                        </span>
                                        <span className="block text-content-muted">{c.code} · {t('erp.stockValue.setup.class.items', { count: c.itemCount })}</span>
                                    </span>
                                    {manage && (
                                        <span className="flex flex-wrap gap-tight">
                                            {c.active && <Button variant="secondary" size="sm" onClick={() => setDialog({ is: 'items', row: c })} id={`erp-cost-class-items-${c.id}`}>{t('erp.stockValue.setup.items.confirm')}</Button>}
                                            <Button variant="ghost" size="sm" onClick={() => setDialog({ is: 'rename', row: c })} id={`erp-cost-class-rename-${c.id}`}>{t('erp.stockValue.setup.class.rename')}</Button>
                                            <Button variant="ghost" size="sm" onClick={() => setDialog({ is: 'stop', row: c })} id={`erp-cost-class-stop-${c.id}`}>{t(c.active ? 'erp.stockValue.setup.class.stop' : 'erp.stockValue.setup.class.resume')}</Button>
                                        </span>
                                    )}
                                </ShadedRow>
                            ))}
                        </ul>
                    </SheetSection>

                    <SheetSection
                        id="erp-stock-setup-policies"
                        title={t('erp.stockValue.setup.policies')}
                        hint={t('erp.stockValue.setup.policiesHint')}
                        actions={manage ? <Button variant="secondary" size="sm" icon={<Plus />} onClick={() => setDialog({ is: 'policy' })} id="erp-stock-setup-policy-new">{t('erp.stockValue.setup.policy.one')}</Button> : undefined}
                    >
                        {setup.policies.length === 0 && <p className="text-sm text-content-muted">{t('erp.stockValue.setup.policiesEmpty')}</p>}
                        {groupPolicies(setup.policies).map((g) => (
                            <div key={g.costClassId ?? 'general'} className="space-y-tight">
                                <p className="text-sm font-medium text-content-default">{goodsOf(g.costClassId)}</p>
                                <ul className="space-y-tight">
                                    {g.policies.map((p) => (
                                        <ShadedRow as="li" key={p.id} className="flex flex-wrap items-center justify-between gap-x-default gap-y-tight text-sm">
                                            <span className="min-w-0 break-words">
                                                <span className="block text-content-default">{t(`erp.stockValue.method.${p.costMethod}`)}</span>
                                                <span className="block text-content-muted">{t('erp.stockValue.sheet.policyLine', { number: p.revision, day: formatDate(p.effectiveFrom) })}</span>
                                            </span>
                                            <span className="flex flex-wrap items-center gap-compact">
                                                <StatusBadge variant={costDecisionVariant(p.policyStatus)}>{t(`erp.stockValue.decision.${knownCode(COST_DECISION_STATUSES, p.policyStatus)}`)}</StatusBadge>
                                                <Button variant="ghost" size="sm" onClick={() => setPolicyId(p.id)} id={`erp-cost-policy-open-${p.id}`}>{t('erp.stockValue.setup.policy.open')}</Button>
                                            </span>
                                        </ShadedRow>
                                    ))}
                                </ul>
                            </div>
                        ))}
                    </SheetSection>

                    {policy && <PolicySheet policy={policy} goods={goodsOf(policy.costClassId)} viewer={viewer} canReject={manage} onClose={() => setPolicyId(null)} onChanged={refresh} />}
                    {dialog?.is === 'warehouse' && (
                        <AssignWarehouseModal bookId={bookId} bookName={String(bookOption?.label ?? '')} free={setup.freeWarehouses} onClose={close} onDone={(code) => done(t('erp.stockValue.setup.warehouse.done', { code }))} />
                    )}
                    {dialog?.is === 'policy' && <PolicyModal bookId={bookId} today={today} setup={setup} onClose={close} onDone={(number) => done(t('erp.stockValue.setup.policy.prepared', { number }))} />}
                    {(dialog?.is === 'addClass' || dialog?.is === 'rename') && (
                        <CostClassModal row={dialog.is === 'rename' ? dialog.row : null} onClose={close} onStale={stale} onDone={() => done(t('erp.stockValue.saved'))} />
                    )}
                    {dialog?.is === 'stop' && <StopClassModal row={dialog.row} onClose={close} onStale={stale} onDone={() => done(t('erp.stockValue.saved'))} />}
                    {dialog?.is === 'items' && <ClassItemsModal row={dialog.row} onClose={close} onDone={(count) => done(t('erp.stockValue.setup.items.done', { count }))} />}
                </>
            )}
        </div>
    );
}
