'use client';

/**
 * One stated change (Inflect Business P26): what it is, how much, the paper
 * that proves it and every line, so the person who approves has read it all
 * before the button. The approval names the version and content shown here.
 */
import { useState } from 'react';
import { useLocale } from 'next-intl';
import { formatDate } from '@inflect/ui/lib/format-date';
import { Button } from '@/components/ui/button';
import { CopyText } from '@/components/ui/copy-text';
import { useToast } from '@/components/ui/hooks';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import {
    ALL_ADJUSTMENT_CAUSES,
    COST_CLOSED_CODES,
    COST_DECISION_STATUSES,
    costAdjustmentPath,
    costDecisionVariant,
    ERP_ADJUSTMENT_KINDS,
    knownCode,
    quantityText,
    valueMoney,
    type CostAdjustmentLine,
    type CostAdjustmentWire,
    type StockValueViewer,
} from '@/lib/erp/costing/value-ui';
import { Facts, RecordSheet, SheetSection } from '../_shared/RecordSheet';
import { useErpT } from '../_shared/use-erp-ui';
import { ApproveModal } from './ApproveModal';
import { RejectModal } from './RejectModal';
import { useValuePeople } from './use-value-lists';
import { useValuePages, type PageShape } from './use-value-pages';

const PAGES: PageShape<CostAdjustmentWire, CostAdjustmentLine> = { param: 'afterLine', rows: (p) => p.lines, next: (p) => p.nextLine };

function LineCard({ line, currency }: { line: CostAdjustmentLine; currency: string }) {
    const t = useErpT();
    const locale = useLocale();
    const about = line.about;
    const facts = about && [about.sku, about.warehouseCode, about.purchaseOrder, about.movementNumber !== null && t('erp.stockValue.link.movement', { number: about.movementNumber }), about.quantity !== null && quantityText(about.quantity, about.unitCode, locale)];
    return (
        <ShadedRow as="li" className="flex flex-wrap items-baseline justify-between gap-x-default gap-y-tight text-sm">
            <span className="min-w-0 break-words">
                <span className="block font-medium text-content-default">{about ? about.itemLabel : t('erp.stockValue.changes.lineGone', { number: line.lineNo })}</span>
                {facts && <span className="block text-content-muted">{facts.filter(Boolean).join(' · ')}</span>}
            </span>
            {line.amountMinor !== null && <span className="tabular-nums text-content-emphasis">{valueMoney(line.amountMinor, currency, locale)}</span>}
        </ShadedRow>
    );
}

export function ChangeSheet({ id, viewer, onClose, onChanged }: { id: string; viewer: StockValueViewer; onClose: () => void; onChanged: () => void }) {
    const t = useErpT();
    const locale = useLocale();
    const toast = useToast();
    const [deciding, setDeciding] = useState<'approve' | 'reject' | null>(null);
    const list = useValuePages(costAdjustmentPath(id), PAGES);
    const nameOf = useValuePeople(viewer.userId);
    const a = list.first;
    const own = a !== null && a.preparedByUserId === viewer.userId;
    const mayApprove = a !== null && a.can.approve && (!own || viewer.onePersonAllowed);
    const kind = a ? t(`erp.stockValue.kind.${knownCode(ERP_ADJUSTMENT_KINDS, a.adjustmentKind)}`) : '';

    const again = () => {
        setDeciding(null);
        list.reread();
        onChanged();
    };
    const decision = a && {
        path: costAdjustmentPath(a.id),
        record: a,
        onClose: () => setDeciding(null),
        onStale: () => {
            toast.error(t('erp.stockValue.stale'));
            again();
        },
        onDone: () => {
            toast.success(t(deciding === 'approve' ? 'erp.stockValue.changes.approved' : 'erp.stockValue.changes.rejected', { number: a.adjustmentNo }));
            again();
        },
    };
    return (
        <>
            <RecordSheet
                id="erp-stock-change-sheet"
                title={a ? t('erp.stockValue.link.change', { number: a.adjustmentNo }) : t('erp.stockValue.view.changes')}
                description={kind || undefined}
                failed={list.failed}
                ready={a !== null}
                onClose={onClose}
            >
                {a && (
                    <>
                        <Facts
                            id="erp-stock-change-facts"
                            rows={[
                                [t('erp.stockValue.col.status'), <StatusBadge key="s" variant={costDecisionVariant(a.adjustmentStatus)}>{t(`erp.stockValue.decision.${knownCode(COST_DECISION_STATUSES, a.adjustmentStatus)}`)}</StatusBadge>],
                                [t('erp.stockValue.col.total'), <span key="a" className="tabular-nums text-content-emphasis">{valueMoney(a.amountMinor, a.currency, locale)}</span>],
                                [t('erp.stockValue.form.cause'), t(`erp.stockValue.cause.${knownCode(ALL_ADJUSTMENT_CAUSES, a.causeCode)}`)],
                                [t('erp.stockValue.form.day'), formatDate(a.adjustmentDay)],
                                ...(a.shareBasis ? ([[t('erp.stockValue.lateCost.share'), t(`erp.stockValue.share.${a.shareBasis}`)]] as const) : []),
                                ...(a.otherAccount ? ([[t('erp.stockValue.form.account'), a.otherAccount]] as const) : []),
                                [t('erp.stockValue.form.evidence'), <CopyText key="e" value={a.evidenceReference} label={t('erp.stockValue.form.copyEvidence')}>{a.evidenceReference}</CopyText>],
                                [t('erp.stockValue.changes.preparedBy'), `${nameOf(a.preparedByUserId)} · ${formatDate(a.createdAt)}`],
                                ...(a.decidedAt ? ([[t('erp.stockValue.changes.decidedBy'), `${nameOf(a.decidedByUserId)} · ${formatDate(a.decidedAt)}`]] as const) : []),
                                ...(a.closedCode ? ([[t('erp.stockValue.rejecting.why'), t(`erp.stockValue.closed.${knownCode(COST_CLOSED_CODES, a.closedCode)}`)]] as const) : []),
                            ]}
                        />
                        {a.approvedAlone && <p className="text-sm text-content-muted">{t('erp.stockValue.approvedAlone')}</p>}
                        <SheetSection id="erp-stock-change-lines" title={t('erp.stockValue.changes.lines', { count: a.lineCount })}>
                            <ul className="space-y-tight">
                                {list.rows.map((l) => <LineCard key={l.id} line={l} currency={a.currency} />)}
                            </ul>
                            {list.hasMore && (
                                <Button variant="secondary" size="sm" onClick={() => void list.showMore()} loading={list.loadingMore} disabled={list.loadingMore} id="erp-stock-change-lines-more">{t('erp.stockValue.showMore')}</Button>
                            )}
                        </SheetSection>
                        {a.can.approve && !mayApprove && <p className="text-sm text-content-muted" id="erp-stock-change-own">{t('erp.stockValue.otherApproves')}</p>}
                        {(mayApprove || a.can.reject) && (
                            <div className="flex flex-wrap items-center gap-compact">
                                {mayApprove && <Button variant="primary" onClick={() => setDeciding('approve')} id="erp-stock-change-approve">{t('erp.stockValue.approve')}</Button>}
                                {a.can.reject && <Button variant="destructive" onClick={() => setDeciding('reject')} id="erp-stock-change-reject">{t('erp.stockValue.reject')}</Button>}
                            </div>
                        )}
                    </>
                )}
            </RecordSheet>
            {decision && deciding === 'approve' && (
                <ApproveModal
                    id="erp-stock-change-approving"
                    title={t('erp.stockValue.changes.approveTitle', { number: a.adjustmentNo })}
                    description={t(a.adjustmentKind === 'STATED_COST' ? 'erp.stockValue.changes.approveStated' : 'erp.stockValue.changes.approveOther')}
                    {...decision}
                >
                    <p className="text-sm text-content-default">{t('erp.stockValue.changes.approveWhat', { kind, amount: valueMoney(a.amountMinor, a.currency, locale), count: a.lineCount })}</p>
                    {own && <p className="text-sm text-content-muted">{t('erp.stockValue.approveAlone')}</p>}
                </ApproveModal>
            )}
            {decision && deciding === 'reject' && (
                <RejectModal id="erp-stock-change-rejecting" what="adjustment" title={t('erp.stockValue.changes.rejectTitle', { number: a.adjustmentNo })} {...decision} />
            )}
        </>
    );
}
