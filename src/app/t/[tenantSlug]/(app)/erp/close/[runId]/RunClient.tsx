'use client';

/**
 * One month's close (Inflect Business P18).
 *
 *   Checklist  every source and step, its figures and what holds it
 *   Balances   bank, payroll and stock, stated from the systems outside ERP
 *   Entries    the closing entries, each approved before it is posted
 *   Frozen     what was frozen each time, and what moved in between
 *
 * Every step names the version on screen. A close changed meanwhile is read
 * again and the person acts again; nothing is repeated for them.
 */
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Lock, RefreshCw, Snowflake, Undo2 } from 'lucide-react';
import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { MetaStrip, type MetaItem } from '@/components/ui/meta-strip';
import { useToast } from '@/components/ui/hooks';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import {
    CLOSE_RUN_VARIANT,
    closeBase,
    closeCodeKey,
    closeHoldsOf,
    closeRunHref,
    closeVariant,
    closeWaitOf,
    isWorkingClose,
    mayFreeze,
    mayLock,
    type CloseAdjustmentsWire,
    type CloseImportsWire,
    type ClosePeriod,
    type CloseRights,
    type CloseRunWire,
} from '@/lib/erp/close/close-ui';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { ReopenModal } from '../ReopenModal';
import { useCloseSend } from '../use-close-send';
import { useClosePeople } from '../use-people';
import { RunBalances } from './RunBalances';
import { RunChecklist } from './RunChecklist';
import { RunEntries } from './RunEntries';
import { RunSnapshots } from './RunSnapshots';
import { RunStepModal, type RunStep } from './RunStepModal';

type TabKey = 'checklist' | 'balances' | 'entries' | 'frozen';

export function RunClient({
    run,
    adjustments,
    imports,
    period,
    earlierOpen,
    latestClosed,
    reopeningAsked,
    rights,
}: {
    run: CloseRunWire;
    adjustments: CloseAdjustmentsWire;
    imports: CloseImportsWire;
    period: ClosePeriod;
    /** The earliest month before this one that is still open. */
    earlierOpen: string | null;
    /** Whether this is the last closed month, the only one that opens again. */
    latestClosed: boolean;
    /** Whether a request to open the month already waits for a decision. */
    reopeningAsked: boolean;
    rights: CloseRights;
}) {
    const t = useTranslations('modules');
    const router = useRouter();
    const toast = useToast();
    const { tenantSlug } = useTenantContext();
    const nameOf = useClosePeople(rights.userId);
    const [tab, setTab] = useState<TabKey>('checklist');
    const [step, setStep] = useState<RunStep | null>(null);
    const [reopening, setReopening] = useState(false);

    const base = closeBase(run.bookId);
    const status = closeCodeKey(CLOSE_RUN_VARIANT, run.closeStatus);
    const working = isWorkingClose(run.closeStatus);
    const wait = closeWaitOf(run, rights);
    const holds = closeHoldsOf(run);
    const mayReopen = rights.prepare && run.closeStatus === 'LOCKED' && latestClosed && !reopeningAsked;
    const title = t('erp.close.run.title', { month: run.periodCode });

    const stale = () => {
        setStep(null);
        setReopening(false);
        toast.error(t('erp.close.refusal.ERP_STALE_VERSION'));
        router.refresh();
    };
    const done = (message: string) => {
        setStep(null);
        setReopening(false);
        toast.success(message);
        router.refresh();
    };
    const refresh = useCloseSend(stale);
    async function readAgain() {
        if (await refresh.send(`${base}/runs/${run.id}/refresh`, {})) done(t('erp.close.run.refreshed'));
    }

    const meta: MetaItem[] = [
        { kind: 'status', label: t('erp.close.months.colState'), value: t(`erp.close.runStatus.${status}`), variant: closeVariant(CLOSE_RUN_VARIANT, run.closeStatus), id: 'erp-close-run-status' },
        { label: t('erp.close.months.colClose'), value: String(run.revision) },
        { label: t('erp.close.run.lastDay'), value: formatDate(period.endsOn) },
        ...(working ? [{ label: t('erp.close.run.linesLeft'), value: String(holds.length), id: 'erp-close-run-lines-left' }] : []),
        { label: t('erp.close.months.colStartedBy'), value: nameOf(run.startedByUserId) },
    ];
    const buttons = [
        { key: 'refresh', offered: rights.prepare && working, icon: <RefreshCw />, act: () => void readAgain() },
        { key: 'freeze', offered: mayFreeze(run, rights), icon: <Snowflake />, act: () => setStep({ kind: 'freeze', version: run.version }) },
        { key: 'lock', offered: mayLock(run, rights) && !earlierOpen, icon: <Lock />, act: () => setStep({ kind: 'lock', version: run.version, own: run.frozenByUserId === rights.userId }) },
        { key: 'reopen', offered: mayReopen, icon: <Undo2 />, act: () => setReopening(true) },
    ].filter((b) => b.offered);

    return (
        <EntityDetailLayout<TabKey>
            back={{ smart: true }}
            breadcrumbs={[{ label: t('erp.close.title'), href: `/t/${tenantSlug}/erp/close?book=${encodeURIComponent(run.bookId)}` }, { label: title }]}
            title={title}
            meta={<MetaStrip items={meta} />}
            actions={
                buttons.length > 0 ? (
                    <div className="flex flex-wrap gap-compact">
                        {buttons.map((b) => (
                            <Button
                                key={b.key}
                                variant="secondary"
                                icon={b.icon}
                                onClick={b.act}
                                loading={b.key === 'refresh' && refresh.saving}
                                disabled={b.key === 'refresh' && refresh.saving}
                                id={`erp-close-run-${b.key}`}
                            >
                                {t(`erp.close.run.action.${b.key}`)}
                            </Button>
                        ))}
                    </div>
                ) : undefined
            }
            tabs={[
                { key: 'checklist', label: t('erp.close.run.tabChecklist'), count: working ? holds.length : undefined },
                { key: 'balances', label: t('erp.close.run.tabBalances') },
                { key: 'entries', label: t('erp.close.run.tabEntries'), count: adjustments.adjustments.length },
                { key: 'frozen', label: t('erp.close.run.tabFrozen'), count: run.snapshots.length },
            ]}
            activeTab={tab}
            onTabChange={setTab}
        >
            <div className="space-y-default">
                {refresh.error && (
                    <InlineNotice variant="error" id="erp-close-run-refresh-error">
                        {refresh.error}
                    </InlineNotice>
                )}
                {wait && (
                    <InlineNotice variant={wait === 'READY' ? 'success' : wait === 'LINES' ? 'warning' : 'info'} id="erp-close-run-waits">
                        {wait === 'LINES' ? t('erp.close.wait.LINES', { count: holds.length }) : t(`erp.close.wait.${wait}`)}
                    </InlineNotice>
                )}
                {working && earlierOpen && (
                    <InlineNotice variant="warning" id="erp-close-run-earlier">
                        {t('erp.close.start.earlierOpen', { month: earlierOpen })}
                    </InlineNotice>
                )}
                {run.closeStatus === 'LOCKED' && run.lockedAt && (
                    <InlineNotice variant="success" id="erp-close-run-locked">
                        {t('erp.close.run.lockedBy', { name: nameOf(run.lockedByUserId, 'by'), when: formatDateTime(run.lockedAt) })}
                        {run.approvedAlone && ` ${t('erp.close.run.lockedAlone')}`}
                    </InlineNotice>
                )}
                {run.closeStatus === 'LOCKED' && reopeningAsked && (
                    <InlineNotice variant="info" id="erp-close-run-reopening-asked">
                        {t('erp.close.run.reopeningAsked')}{' '}
                        <Link href={`/t/${tenantSlug}/erp/close?book=${encodeURIComponent(run.bookId)}&view=reopenings`} prefetch={false} className="underline">
                            {t('erp.close.run.reopeningSee')}
                        </Link>
                    </InlineNotice>
                )}
                {run.closeStatus === 'REOPENED' && (
                    <InlineNotice variant="info" id="erp-close-run-reopened">
                        {t('erp.close.run.reopened')}
                        {run.approvedAlone && ` ${t('erp.close.run.lockedAlone')}`}
                    </InlineNotice>
                )}
                {run.supersedesRunId && (
                    <p className="text-sm">
                        <Link href={closeRunHref(tenantSlug, run.bookId, run.supersedesRunId)} prefetch={false} className="text-content-emphasis underline">
                            {t('erp.close.run.earlierClose')}
                        </Link>
                    </p>
                )}

                {tab === 'checklist' && (
                    <RunChecklist run={run} rights={rights} nameOf={nameOf} onTab={setTab} onSign={(item) => setStep({ kind: 'sign', itemCode: item.itemCode, version: item.version })} />
                )}
                {tab === 'balances' && <RunBalances run={run} imports={imports} period={period} rights={rights} nameOf={nameOf} onStale={stale} onDone={done} />}
                {tab === 'entries' && (
                    <RunEntries
                        run={run}
                        adjustments={adjustments}
                        rights={rights}
                        nameOf={nameOf}
                        onReversals={() => setStep({ kind: 'reversals', periodCode: run.periodCode })}
                        onStale={stale}
                        onDone={done}
                    />
                )}
                {tab === 'frozen' && <RunSnapshots run={run} nameOf={nameOf} />}
            </div>

            {step && <RunStepModal step={step} base={base} runId={run.id} month={run.periodCode} onClose={() => { setStep(null); router.refresh(); }} onStale={stale} onDone={done} />}
            {reopening && <ReopenModal bookId={run.bookId} period={period} onClose={() => setReopening(false)} onStale={stale} onDone={() => done(t('erp.close.reopen.done'))} />}
        </EntityDetailLayout>
    );
}
