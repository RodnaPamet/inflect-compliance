'use client';

/**
 * ERP on hold after a database restore (Inflect Business P27): what the
 * restored copy no longer holds, each line settled or recorded again by a
 * person, the six checks, and the release. Nothing goes out of ERP meanwhile,
 * and nothing here is sent again.
 */
import { useCallback, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { Heading } from '@/components/ui/typography';
import { BulletList } from '@inflect/ui/components/ui/icons/glyphs';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { isCutoverRef, lostEffectsPath, RESTORE_HOLD_PATH, type LostEffectRow, type RestoreWire } from '@/lib/erp/cutover/cutover-ui';
import { ERP_RESTORE_CHECK_KINDS } from '@/lib/erp/restore-hold';
import { ActModal } from '../_shared/ActModal';
import { LoadMoreFooter } from '../_shared/LoadMoreFooter';
import { useErpList } from '../_shared/use-erp-list';
import type { CutoverViewProps } from './CutoverClient';
import { LostEffectSheet } from './LostEffectSheet';
import { RecordLostModal } from './RecordLostModal';
import { useCutoverSend } from './use-cutover-send';

type Hold = NonNullable<RestoreWire['hold']>;

/** The six checks: what the last run found, each in words. A check nobody ran is never shown as passed. */
function ChecksCard({ standing, onRelease, onRead, onFailed }: { standing: RestoreWire & { hold: Hold }; onRelease: () => void; onRead: () => void; onFailed: () => void }) {
    const t = useTranslations('modules');
    const toast = useToast();
    const act = useCutoverSend(onFailed, onRead);
    const { hold, can } = standing;
    const results = hold.lastChecks;
    const passed = hold.checksPassed === true;
    const kinds = ERP_RESTORE_CHECK_KINDS.filter((kind) => results === null || results.some((c) => c.kind === kind));
    const hidden = ERP_RESTORE_CHECK_KINDS.length - kinds.length;

    async function run() {
        const done = await act.send<RestoreWire>(`${RESTORE_HOLD_PATH}/checks`, {});
        if (!done) return;
        toast.success(t('erp.cutover.restore.checksRun'));
        onRead();
    }

    return (
        <Card className="space-y-default" id="erp-restore-checks">
            <div className="flex flex-wrap items-start justify-between gap-compact">
                <div className="min-w-0 space-y-tight">
                    <Heading level={2}>{t('erp.cutover.restore.checks')}</Heading>
                    <p className="text-sm text-content-muted">
                        {hold.lastCheckedAt ? t('erp.cutover.restore.lastChecked', { at: formatDateTime(hold.lastCheckedAt) }) : t('erp.cutover.restore.neverChecked')}
                    </p>
                </div>
                {can.release && (
                    <div className="flex flex-wrap gap-compact">
                        <Button variant="secondary" size="sm" onClick={() => void run()} loading={act.saving} disabled={act.saving} id="erp-restore-run-checks">
                            {t('erp.cutover.restore.runChecks')}
                        </Button>
                        <Button variant="secondary" size="sm" onClick={onRelease} disabled={act.saving || !passed} id="erp-restore-release">
                            {t('erp.cutover.restore.release')}
                        </Button>
                    </div>
                )}
            </div>
            <ul className="space-y-compact">
                {kinds.map((kind) => {
                    const result = results?.find((c) => c.kind === kind) ?? null;
                    return (
                        <li key={kind} className="flex flex-col items-start gap-tight text-sm md:flex-row md:gap-compact" data-testid={`erp-restore-check-${kind}`}>
                            <StatusBadge variant={result === null ? 'neutral' : result.passed ? 'success' : 'warning'}>
                                {t(`erp.cutover.restore.${result === null ? 'notRun' : result.passed ? 'passed' : 'found'}`)}
                            </StatusBadge>
                            <span className="min-w-0 flex-1 space-y-tight">
                                <span className="block font-medium text-content-emphasis">{t(`erp.cutover.check.${kind}`)}</span>
                                {result?.codes.map((code) => (
                                    <span key={code} className="block text-content-muted">
                                        {t(`erp.cutover.checkCode.${code}`)}
                                    </span>
                                ))}
                            </span>
                        </li>
                    );
                })}
                {hidden > 0 && (
                    <li className="flex flex-col items-start gap-tight text-sm md:flex-row md:gap-compact" data-testid="erp-restore-check-withheld">
                        <StatusBadge variant={hold.withheld.checksFailed === 0 ? 'success' : 'warning'}>
                            {t(`erp.cutover.restore.${hold.withheld.checksFailed === 0 ? 'passed' : 'found'}`)}
                        </StatusBadge>
                        <span className="min-w-0 flex-1 font-medium text-content-emphasis">{t('erp.cutover.restore.withheldChecks')}</span>
                    </li>
                )}
            </ul>
            {!can.release ? (
                <p className="text-sm text-content-muted">{t('erp.cutover.restore.ownerReleases')}</p>
            ) : !passed ? (
                <p className="text-sm text-content-muted">{t('erp.cutover.restore.releaseWaits')}</p>
            ) : null}
            {act.error && <p className="text-sm text-content-error" role="alert">{act.error}</p>}
        </Card>
    );
}

function ReleaseModal({ hold, onClose, onStale, onDone, onRead }: { hold: Hold; onClose: () => void; onStale: () => void; onDone: (released: { republishFailed: number; republishTruncated: boolean }) => void; onRead: () => void }) {
    const t = useTranslations('modules');
    // A refused release still recorded what its checks found.
    const act = useCutoverSend(onStale, onRead);
    const [cash, setCash] = useState('');
    const [stock, setStock] = useState('');
    const body = { expectedVersion: hold.version, cashSignOff: cash.trim(), stockSignOff: stock.trim() };
    return (
        <ActModal
            id="erp-restore-release-dialog"
            title={t('erp.cutover.release.title')}
            description={t('erp.cutover.release.description')}
            confirm={t('erp.cutover.release.confirm')}
            act={act}
            disabled={!isCutoverRef(cash) || !isCutoverRef(stock)}
            onConfirm={() => void act.send<{ republishFailed: number; republishTruncated: boolean }>(`${RESTORE_HOLD_PATH}/release`, body).then((done) => done && onDone(done))}
            onClose={onClose}
        >
            <InlineNotice variant="warning" id="erp-restore-unseen">{t('erp.cutover.release.unseen')}</InlineNotice>
            <FormField label={t('erp.cutover.release.cash')} description={t('erp.cutover.release.cashHint')} required>
                <Input id="erp-restore-sign-cash" value={cash} maxLength={120} onChange={(e) => setCash(e.target.value)} />
            </FormField>
            <FormField label={t('erp.cutover.release.stock')} description={t('erp.cutover.release.stockHint')} required>
                <Input id="erp-restore-sign-stock" value={stock} maxLength={120} onChange={(e) => setStock(e.target.value)} />
            </FormField>
            <p className="text-sm text-content-default">{t('erp.cutover.release.after')}</p>
        </ActModal>
    );
}

export function RestoreView({ books, userId, filterDefs, switcher, standing, reread }: CutoverViewProps & { standing: RestoreWire; reread: () => void }) {
    const t = useTranslations('modules');
    const toast = useToast();
    const [openId, setOpenId] = useState<string | null>(null);
    const [recording, setRecording] = useState(false);
    const [releasing, setReleasing] = useState(false);
    const hold = standing.hold;
    const path = lostEffectsPath(hold?.id ?? '');
    const pageAfter = useCallback((cursor: string) => `${path}&cursor=${encodeURIComponent(cursor)}`, [path]);
    const list = useErpList<LostEffectRow>(path, pageAfter);
    const { reload } = list;
    const lostBooks = useMemo(
        () => (hold?.manifestBooks ?? []).filter((b) => !books.some((known) => known.id === b.bookId)).map((b) => ({ id: b.bookId, label: t('erp.cutover.lost.lostBook', { id: b.bookId, number: b.highestNumber }) })),
        [hold?.manifestBooks, books, t],
    );
    const bookName = useCallback((id: string) => books.find((b) => b.id === id)?.code ?? lostBooks.find((b) => b.id === id)?.label ?? '—', [books, lostBooks]);
    const open = list.rows.find((r) => r.id === openId) ?? null;

    const readAll = useCallback(() => {
        reload();
        reread();
    }, [reload, reread]);
    const stale = useCallback(() => {
        setRecording(false);
        setReleasing(false);
        toast.error(t('erp.cutover.refusal.ERP_STALE_VERSION'));
        readAll();
    }, [readAll, t, toast]);
    const done = useCallback(
        (message: string) => {
            setRecording(false);
            toast.success(message);
            readAll();
        },
        [readAll, toast],
    );

    const columns = useMemo(
        () =>
            createColumns<LostEffectRow>([
                { id: 'kind', header: t('erp.cutover.lost.colKind'), accessorFn: (e) => e.kind, cell: ({ row }) => <span className="font-medium text-content-emphasis">{t(`erp.cutover.lostKind.${row.original.kind}`)}</span> },
                { id: 'number', header: t('erp.cutover.lost.colNumber'), cell: ({ row }) => <span className="break-all">{row.original.documentNumber ?? row.original.reference}</span> },
                { id: 'day', header: t('erp.cutover.lost.colDay'), accessorFn: (e) => e.happenedOn, cell: ({ row }) => <span className="whitespace-nowrap">{formatDate(row.original.happenedOn)}</span> },
                { id: 'book', header: t('erp.cutover.lost.colBook'), cell: ({ row }) => <span className="text-content-muted">{bookName(row.original.bookId)}</span> },
                {
                    id: 'state',
                    header: t('erp.cutover.lost.colState'),
                    accessorFn: (e) => e.state,
                    cell: ({ row }) => (
                        <StatusBadge variant={row.original.state === 'OPEN' ? 'warning' : 'success'}>
                            {row.original.settlement ? t(`erp.cutover.settlement.${row.original.settlement}`) : t('erp.cutover.lost.open')}
                        </StatusBadge>
                    ),
                },
            ]),
        [t, bookName],
    );

    return (
        <EntityListPage<LostEffectRow>
            header={{
                title: t('erp.cutover.title'),
                description: t('erp.cutover.restore.description'),
                actions: standing.can.settle ? (
                    <Button variant="primary" icon={<Plus />} onClick={() => setRecording(true)} id="erp-restore-new">
                        {t('erp.cutover.lost.new')}
                    </Button>
                ) : undefined,
            }}
            kpis={
                <div className="space-y-default">
                    {switcher}
                    {hold && (
                        <InlineNotice variant="warning" id="erp-restore-held">
                            {t('erp.cutover.restore.held', { at: formatDateTime(hold.heldAt), restored: formatDateTime(hold.restoredFromAt) })}
                        </InlineNotice>
                    )}
                    {hold && <ChecksCard standing={{ ...standing, hold }} onRelease={() => setReleasing(true)} onRead={readAll} onFailed={stale} />}
                    {list.withheld > 0 && (
                        <InlineNotice variant="warning" id="erp-restore-withheld">{t('erp.cutover.restore.withheld', { count: list.withheld })}</InlineNotice>
                    )}
                </div>
            }
            banner={list.failed ? <InlineNotice variant="error" id="erp-restore-failed">{t('erp.cutover.loadFailed')}</InlineNotice> : undefined}
            filters={{ defs: filterDefs }}
            table={{
                data: list.rows,
                columns,
                loading: list.loading,
                getRowId: (e) => e.id,
                selectionEnabled: false,
                onRowClick: (row) => setOpenId(row.original.id),
                'data-testid': 'erp-restore-table',
                resourceName: (plural) => (plural ? t('erp.cutover.lost.resourcePlural') : t('erp.cutover.lost.resourceSingular')),
                emptyState: <EmptyState icon={BulletList} title={t('erp.cutover.lost.none')} description={t('erp.cutover.lost.noneDesc')} />,
            }}
        >
            <LoadMoreFooter list={list} id="erp-restore-more" />
            {open && <LostEffectSheet key={open.id} effect={open} bookName={bookName(open.bookId)} onClose={() => setOpenId(null)} onStale={stale} onDone={done} onRead={readAll} />}
            {recording && <RecordLostModal books={books} lostBooks={lostBooks} onClose={() => setRecording(false)} onDone={() => done(t('erp.cutover.lost.recorded'))} onStale={stale} onRefused={readAll} />}
            {releasing && hold && (
                <ReleaseModal
                    hold={hold}
                    onClose={() => setReleasing(false)}
                    onStale={stale}
                    onRead={readAll}
                    onDone={(released) => {
                        setReleasing(false);
                        toast.success(t('erp.cutover.release.done'));
                        if (released.republishFailed > 0 || released.republishTruncated) toast.warning(t('erp.cutover.release.waiting'));
                        readAll();
                    }}
                />
            )}
        </EntityListPage>
    );
}
