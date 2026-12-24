'use client';

/**
 * One export beside the list (Inflect Business P26): where it stands, its
 * files with their totals and hashes, how it differs from the revision before
 * it, and the steps this person may take. An export still being prepared
 * shows how far it came and can be continued from there.
 */
import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ProgressBar } from '@/components/ui/progress-bar';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import {
    exportRevisions,
    exportSteps,
    STOCK_EXPORT_STATUS_VARIANT,
    stockClosedKey,
    stockExportPath,
    stockExportStatusKey,
    type StockCheckViewer,
    type StockExportWire,
} from '@/lib/erp/costing/check-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { Facts, RecordSheet, SheetSection } from '../_shared/RecordSheet';
import { useMemberName } from '../_shared/use-erp-ui';
import { ApproveExportModal } from './ApproveExportModal';
import { CloseExportModal } from './CloseExportModal';
import { ExportChanges } from './ExportChanges';
import { ExportFiles } from './ExportFiles';
import type { ExportBuildState } from './use-export-build';

type Dialog = 'approve' | 'reject' | 'withdraw';

export function ExportSheet({
    exportId,
    viewer,
    loaded,
    moreToLoad,
    build,
    settled,
    onOpen,
    onRevise,
    onClose,
    onChanged,
}: {
    exportId: string;
    viewer: StockCheckViewer;
    /** The exports the list holds; the revisions are found among them. */
    loaded: readonly StockExportWire[];
    moreToLoad: boolean;
    build: ExportBuildState;
    /** Grows each time a preparation ends, so the export is read again. */
    settled: number;
    onOpen: (exportId: string) => void;
    onRevise: (item: StockExportWire) => void;
    onClose: () => void;
    onChanged: () => void;
}) {
    const t = useTranslations('modules');
    const toast = useToast();
    const nameOf = useMemberName(t('erp.stockCheck.exports.formerMember'));
    const [dialog, setDialog] = useState<Dialog | null>(null);
    const read = useTenantSWR<StockExportWire>(stockExportPath(exportId));
    const { mutate } = read;
    const seen = useRef(settled);
    useEffect(() => {
        if (seen.current === settled) return;
        seen.current = settled;
        void mutate();
    }, [settled, mutate]);

    const item = read.data ?? null;
    const steps = item ? exportSteps(item, viewer) : null;
    const running = build.runningId === exportId;
    const failure = build.failure?.id === exportId ? build.failure.message : null;
    const again = () => {
        void mutate();
        onChanged();
    };
    const stale = () => {
        setDialog(null);
        toast.error(t('erp.stockCheck.refusal.ERP_STALE_VERSION'));
        again();
    };
    const done = (act: Dialog) => {
        setDialog(null);
        toast.success(t(`erp.stockCheck.exports.done.${act}`));
        again();
    };
    const revisions = item ? exportRevisions(loaded, item.seriesId) : [];
    const earliest = revisions[revisions.length - 1]?.revision ?? 1;

    return (
        <RecordSheet
            id="erp-stock-export"
            title={item ? t('erp.stockCheck.exports.name', { code: item.exportCode, revision: item.revision }) : t('erp.stockCheck.exports.titleLoading')}
            description={item ? t('erp.stockCheck.dayRange', { from: formatDate(item.startsOn), to: formatDate(item.endsOn) }) : undefined}
            failed={Boolean(read.error)}
            ready={item !== null}
            onClose={onClose}
        >
            {item && steps && (
                <>
                    <div className="space-y-default">
                        <div className="flex flex-wrap items-center gap-compact">
                            <StatusBadge variant={STOCK_EXPORT_STATUS_VARIANT[item.exportStatus] ?? 'neutral'}>{t(`erp.stockCheck.exportStatus.${stockExportStatusKey(item.exportStatus)}`)}</StatusBadge>
                            {item.approvedAlone && <StatusBadge variant="warning">{t('erp.stockCheck.exports.approvedAlone')}</StatusBadge>}
                            {item.closedCode && <span className="text-sm text-content-muted">{t(`erp.stockCheck.closedCode.${stockClosedKey(item.closedCode)}`)}</span>}
                        </div>
                        {running ? (
                            <div className="space-y-tight" role="status" data-testid="erp-stock-export-progress">
                                <ProgressBar indeterminate size="sm" aria-label={t('erp.stockCheck.exports.preparing')} />
                                <p className="text-sm text-content-muted">{t('erp.stockCheck.exports.running', { files: build.files, rows: build.rows })}</p>
                            </div>
                        ) : item.exportStatus === 'BUILDING' ? (
                            <InlineNotice variant={failure ? 'warning' : 'info'} id="erp-stock-export-stopped">
                                {failure ? `${failure} ` : ''}
                                {t('erp.stockCheck.exports.stopped', { files: item.build.filesRead, rows: item.build.rows })}
                            </InlineNotice>
                        ) : failure ? (
                            <InlineNotice variant="warning" id="erp-stock-export-stopped">
                                {failure}
                            </InlineNotice>
                        ) : steps.ownWork ? (
                            <InlineNotice variant="info" id="erp-stock-export-own">
                                {t('erp.stockCheck.exports.ownWork')}
                            </InlineNotice>
                        ) : null}
                        <InlineNotice variant="info" id="erp-stock-export-handover">
                            {t('erp.stockCheck.exports.handover')}
                        </InlineNotice>
                        <div className="flex flex-wrap gap-compact">
                            {steps.build && !running && (
                                <Button variant="secondary" onClick={() => void build.run(item.id)} disabled={build.runningId !== null} id="erp-stock-export-continue">
                                    {t('erp.stockCheck.exports.continue')}
                                </Button>
                            )}
                            {steps.approve && (
                                <Button variant="secondary" onClick={() => setDialog('approve')} id="erp-stock-export-approve-open">
                                    {t('erp.stockCheck.approve.confirm')}
                                </Button>
                            )}
                            {steps.revise && (
                                <Button variant="secondary" onClick={() => onRevise(item)} disabled={build.runningId !== null} id="erp-stock-export-revise">
                                    {t('erp.stockCheck.exports.revise')}
                                </Button>
                            )}
                            {steps.reject && !running && (
                                <Button variant="destructive" onClick={() => setDialog('reject')} id="erp-stock-export-reject">
                                    {t('erp.stockCheck.close.reject.confirm')}
                                </Button>
                            )}
                            {steps.withdraw && (
                                <Button variant="destructive" onClick={() => setDialog('withdraw')} id="erp-stock-export-withdraw">
                                    {t('erp.stockCheck.close.withdraw.confirm')}
                                </Button>
                            )}
                        </div>
                    </div>
                    <Facts
                        rows={[
                            [t('erp.stockCheck.exports.warehouses'), item.warehouses.map((w) => `${w.code} · ${w.label}`).join(', ')],
                            [t('erp.stockCheck.create.auditRef'), item.auditRef],
                            [t('erp.stockCheck.create.clientRef'), item.clientRef],
                            [t('erp.stockCheck.create.requestRef'), item.requestRef],
                            [t('erp.stockCheck.exports.prepared'), t('erp.stockCheck.exports.byAt', { name: nameOf(item.preparedByUserId) ?? '—', at: formatDateTime(item.createdAt) })],
                            ...(item.approvedByUserId && item.approvedAt
                                ? [[t('erp.stockCheck.exports.approved'), t('erp.stockCheck.exports.byAt', { name: nameOf(item.approvedByUserId) ?? '—', at: formatDateTime(item.approvedAt) })] as const]
                                : []),
                            ...(item.closedByUserId && item.closedAt
                                ? [[t('erp.stockCheck.exports.closed'), t('erp.stockCheck.exports.byAt', { name: nameOf(item.closedByUserId) ?? '—', at: formatDateTime(item.closedAt) })] as const]
                                : []),
                        ]}
                    />
                    {item.files.length > 0 && <ExportFiles item={item} />}
                    {item.changes && <ExportChanges changes={item.changes} />}
                    <SheetSection id="erp-stock-export-revisions" title={t('erp.stockCheck.exports.revisions')}>
                        <ul className="space-y-compact">
                            {(revisions.length > 0 ? revisions : [item]).map((r) => (
                                <ShadedRow as="li" key={r.id} className="flex flex-wrap items-center justify-between gap-compact text-sm">
                                    <span className="text-content-emphasis">
                                        {t('erp.stockCheck.exports.revision', { revision: r.revision })}
                                        <span className="text-content-muted"> · {formatDate(r.createdAt)}</span>
                                    </span>
                                    <span className="flex flex-wrap items-center gap-compact">
                                        <StatusBadge variant={STOCK_EXPORT_STATUS_VARIANT[r.exportStatus] ?? 'neutral'}>{t(`erp.stockCheck.exportStatus.${stockExportStatusKey(r.exportStatus)}`)}</StatusBadge>
                                        {r.id !== item.id && (
                                            <Button variant="ghost" size="sm" onClick={() => onOpen(r.id)} id={`erp-stock-export-open-${r.revision}`}>
                                                {t('erp.stockCheck.exports.open')}
                                            </Button>
                                        )}
                                    </span>
                                </ShadedRow>
                            ))}
                        </ul>
                        {earliest > 1 && moreToLoad && <p className="text-sm text-content-muted">{t('erp.stockCheck.exports.earlierRevisions')}</p>}
                    </SheetSection>
                </>
            )}
            {item && dialog === 'approve' && <ApproveExportModal item={item} alone={steps?.alone ?? false} onClose={() => setDialog(null)} onStale={stale} onDone={() => done('approve')} />}
            {item && (dialog === 'reject' || dialog === 'withdraw') && (
                <CloseExportModal act={dialog} item={item} onClose={() => setDialog(null)} onStale={stale} onDone={() => done(dialog)} />
            )}
        </RecordSheet>
    );
}
