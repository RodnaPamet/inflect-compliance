'use client';

/**
 * One CRM import (Inflect Business P03.3c).
 *
 *   Columns          which column of the file holds each field; saving plans
 *                    every row and creates nothing
 *   Rows             every row with what will happen to it, its reject
 *                    reason, and the identity decision a flagged row waits on
 *   Kept for review  after a reversal, the records it kept because somebody
 *                    changed them since
 *
 * Committing runs in steps the server bounds; the page keeps asking until
 * nothing is left to commit, so a dropped answer or a closed tab leaves an
 * import a person carries on from where it stopped. Pausing stops it between
 * steps. Reversing undoes the import from its journal and keeps changed
 * records and every opt-out; it also runs in steps and carries on when asked
 * again. Each act is sent with the version the page read, so an import
 * changed meanwhile is refused with the server's sentence; the page then
 * reloads.
 */
import { useCallback, useState } from 'react';
import { useRouter } from 'next/navigation';
import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { Button, buttonVariants } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { MetaStrip, type MetaItem } from '@/components/ui/meta-strip';
import { useToast } from '@/components/ui/hooks';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { crmSend, type CrmPage } from '../../_shared/crm-ui';
import { useCrmHref, useCrmT } from '../../_shared/use-crm-ui';
import { useCrmList } from '../../_shared/use-crm-list';
import {
    IMPORT_STATUS_VARIANT,
    importRowsPath,
    importStepOf,
    type CrmImportDetail,
    type CrmImportRowStatusValue,
    type CrmImportKeptView,
    type CrmImportRowItem,
} from '../import-ui';
import { ImportMappingPanel } from './ImportMappingPanel';
import { ImportRowsPanel } from './ImportRowsPanel';
import { ImportKeptPanel } from './ImportKeptPanel';
import { ReverseImportDialog } from './ReverseImportDialog';

type TabKey = 'columns' | 'rows' | 'kept';

/** At most this many commit or reversal steps per click; each is bounded by the server. */
const STEPS_PER_CLICK = 40;

interface CommitAnswer {
    batch: { status: string };
    remaining: number;
    needsReview: number;
    waiting: number;
    created: number;
    matched: number;
}

interface ReversalAnswer {
    batch: { status: string };
    counts: { reversed: number; keptChanged: number; pending: number };
}

export interface ImportDetailProps {
    batch: CrmImportDetail;
    initialRows: CrmPage<CrmImportRowItem>;
    /** The API path the server read `initialRows` with. */
    initialRowsPath: string;
    kept: CrmImportKeptView[];
    /** The upload said the encoding was a guess. */
    encodingGuessed: boolean;
}

export function ImportDetailClient({ batch, initialRows, initialRowsPath, kept, encodingGuessed }: ImportDetailProps) {
    const t = useCrmT();
    const href = useCrmHref();
    const apiUrl = useTenantApiUrl();
    const router = useRouter();
    const toast = useToast();
    const step = importStepOf(batch);
    const showKept = batch.status === 'REVERSED' || batch.reversing;
    const [tab, setTab] = useState<TabKey>(batch.status === 'STAGED' ? 'columns' : 'rows');
    const [busy, setBusy] = useState(false);
    const [confirmingReverse, setConfirmingReverse] = useState(false);
    const [rowStatus, setRowStatus] = useState<CrmImportRowStatusValue | null>(null);
    const base = `/crm/imports/${batch.id}`;

    const rowsPath = importRowsPath(batch.id, rowStatus);
    const rowsAfter = useCallback((cursor: string) => importRowsPath(batch.id, rowStatus, cursor), [batch.id, rowStatus]);
    const rows = useCrmList<CrmImportRowItem>(rowsPath, rowsAfter, { path: initialRowsPath, page: initialRows });

    /** After every act: the rows read again, and the page's counts and status. */
    function settled() {
        rows.reload();
        router.refresh();
    }

    async function commit() {
        setBusy(true);
        let last: CommitAnswer | null = null;
        for (let i = 0; i < STEPS_PER_CLICK; i++) {
            const result = await crmSend<CommitAnswer>(apiUrl(`${base}/commit`), 'POST', {}, t('crm.imports.detail.commitFailed'));
            if (!result.ok) {
                toast.error(result.message);
                break;
            }
            last = result.body;
            if (last.batch.status !== 'COMMITTING' || last.remaining === 0) break;
        }
        setBusy(false);
        if (last?.batch.status === 'COMMITTED') toast.success(t('crm.imports.detail.commitDone'));
        else if (last && last.remaining === 0 && last.needsReview + last.waiting > 0) {
            toast.info(t('crm.imports.detail.commitWaiting', { count: last.needsReview + last.waiting }));
        } else if (last) toast.info(t('crm.imports.detail.commitProgress', { created: last.created, matched: last.matched }));
        settled();
    }

    async function setPaused(paused: boolean) {
        setBusy(true);
        const result = await crmSend(
            apiUrl(`${base}/status`),
            'POST',
            { action: paused ? 'PAUSE' : 'RESUME', expectedVersion: batch.version },
            t('crm.imports.detail.statusFailed'),
        );
        setBusy(false);
        if (!result.ok) toast.error(result.message);
        else toast.success(paused ? t('crm.imports.detail.paused') : t('crm.imports.detail.resumed'));
        settled();
    }

    async function reverse() {
        setBusy(true);
        let last: ReversalAnswer | null = null;
        for (let i = 0; i < STEPS_PER_CLICK; i++) {
            const result = await crmSend<ReversalAnswer>(
                apiUrl(`${base}/reversal`),
                'POST',
                { expectedVersion: batch.version },
                t('crm.imports.detail.reverseFailed'),
            );
            if (!result.ok) {
                toast.error(result.message);
                break;
            }
            last = result.body;
            if (last.batch.status === 'REVERSED') break;
        }
        setBusy(false);
        if (last?.batch.status === 'REVERSED') {
            toast.success(t('crm.imports.detail.reverseDone', { reversed: last.counts.reversed, kept: last.counts.keptChanged }));
            setTab('kept');
        } else if (last) toast.info(t('crm.imports.detail.reverseUnfinished'));
        settled();
    }

    const meta: MetaItem[] = [
        {
            kind: 'status',
            label: t('crm.imports.detail.metaStatus'),
            value: t(`crm.imports.status.${batch.status}`),
            variant: IMPORT_STATUS_VARIANT[batch.status],
            id: 'crm-import-status',
        },
        { label: t('crm.imports.detail.metaKind'), value: t(`crm.imports.kind.${batch.kind}`) },
        { label: t('crm.imports.detail.metaRows'), value: String(batch.rowCount) },
        { label: t('crm.imports.detail.metaEncoding'), value: batch.encoding },
        { label: t('crm.imports.detail.metaStarted'), value: formatDate(batch.createdAt) },
    ];

    const notice = (() => {
        switch (step) {
            case 'MAP':
                return batch.status === 'STAGED' ? t('crm.imports.detail.noticeStaged') : t('crm.imports.detail.noticeReady');
            case 'COMMIT':
                return t('crm.imports.detail.noticeCommitting');
            case 'PAUSED':
                return t('crm.imports.detail.noticePaused');
            case 'REVERSING':
                return t('crm.imports.detail.noticeReversing');
            case 'DONE':
                return t('crm.imports.detail.noticeCommitted', { date: batch.committedAt ? formatDateTime(batch.committedAt) : '' });
            case 'REVERSED':
                return t('crm.imports.detail.noticeReversed', { date: batch.reversedAt ? formatDateTime(batch.reversedAt) : '' });
        }
    })();

    const c = batch.counts;
    const mayCommit = step === 'COMMIT' || (step === 'MAP' && batch.status === 'READY');
    const mayReverse = step === 'DONE' || step === 'PAUSED' || step === 'COMMIT';

    return (
        <EntityDetailLayout<TabKey>
            back={{ smart: true }}
            breadcrumbs={[{ label: t('crm.imports.title'), href: href('crm/imports') }, { label: batch.sourceCode }]}
            title={batch.sourceCode}
            meta={<MetaStrip items={meta} />}
            actions={
                <div className="flex flex-wrap gap-compact">
                    {c.byStatus.REJECTED > 0 && (
                        <a
                            href={apiUrl(`${base}/rejects`)}
                            className={buttonVariants({ variant: 'secondary' })}
                            id="crm-import-rejects"
                            download
                        >
                            {t('crm.imports.detail.rejectsDownload')}
                        </a>
                    )}
                    {step === 'COMMIT' && (
                        <Button variant="secondary" disabled={busy} id="crm-import-pause" onClick={() => void setPaused(true)}>
                            {t('crm.imports.detail.pause')}
                        </Button>
                    )}
                    {step === 'PAUSED' && (
                        <Button variant="secondary" disabled={busy} id="crm-import-resume" onClick={() => void setPaused(false)}>
                            {t('crm.imports.detail.resume')}
                        </Button>
                    )}
                    {mayReverse && (
                        <Button variant="secondary" disabled={busy} id="crm-import-reverse" onClick={() => setConfirmingReverse(true)}>
                            {t('crm.imports.detail.reverse')}
                        </Button>
                    )}
                    {step === 'REVERSING' && (
                        <Button variant="secondary" disabled={busy} loading={busy} id="crm-import-reverse-continue" onClick={() => void reverse()}>
                            {t('crm.imports.detail.reverseContinue')}
                        </Button>
                    )}
                    {mayCommit && (
                        <Button variant="primary" disabled={busy} loading={busy} id="crm-import-commit" onClick={() => void commit()}>
                            {t('crm.imports.detail.commit')}
                        </Button>
                    )}
                </div>
            }
            tabs={[
                { key: 'columns', label: t('crm.imports.detail.tabColumns') },
                { key: 'rows', label: t('crm.imports.detail.tabRows'), count: batch.rowCount },
                ...(showKept ? [{ key: 'kept' as const, label: t('crm.imports.detail.tabKept'), count: kept.length }] : []),
            ]}
            activeTab={tab}
            onTabChange={setTab}
        >
            <div className="space-y-default">
                {encodingGuessed && batch.status === 'STAGED' && (
                    <InlineNotice variant="warning" id="crm-import-encoding-guessed">
                        {t('crm.imports.detail.encodingGuessed', { encoding: batch.encoding })}
                    </InlineNotice>
                )}
                <InlineNotice variant={step === 'REVERSING' || step === 'PAUSED' ? 'warning' : 'info'} id="crm-import-step">
                    <span>{notice} </span>
                    {batch.status !== 'STAGED' && (
                        <span id="crm-import-summary">
                            {t('crm.imports.detail.summary', {
                                toCreate: c.toCreate,
                                toMatch: c.toMatch,
                                review: c.byStatus.NEEDS_REVIEW,
                                rejected: c.byStatus.REJECTED,
                                skipped: c.byStatus.SKIPPED,
                                committed: c.byStatus.COMMITTED,
                            })}
                        </span>
                    )}
                </InlineNotice>
                {tab === 'columns' && (
                    <ImportMappingPanel
                        batch={batch}
                        sampleCells={initialRows.items[0]?.cells ?? []}
                        onSaved={() => {
                            setTab('rows');
                            settled();
                        }}
                    />
                )}
                {tab === 'rows' && (
                    <ImportRowsPanel batch={batch} list={rows} status={rowStatus} onStatusChange={setRowStatus} onDecided={settled} />
                )}
                {tab === 'kept' && <ImportKeptPanel kept={kept} />}
            </div>
            <ReverseImportDialog open={confirmingReverse} setOpen={setConfirmingReverse} onConfirm={() => reverse()} />
        </EntityDetailLayout>
    );
}
