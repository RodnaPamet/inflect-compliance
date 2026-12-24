'use client';

/**
 * One trial month (Inflect Business P27.2).
 *
 *   Compare      each area of the month, the former system beside ERP
 *   Differences  every line that differs, with its cause and document
 *
 * Every step names the version on screen. A month changed meanwhile is read
 * again and the person acts again; nothing is repeated for them.
 */
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Ban, Download, PenLine } from 'lucide-react';
import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { MetaStrip, type MetaItem } from '@/components/ui/meta-strip';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import {
    openVariances, PARALLEL_RUN_VARIANT, parallelCheckState, parallelRunPath, signOffWaits,
    type ParallelCheckWire, type ParallelRunWire, type ParallelVarianceWire,
} from '@/lib/erp/cutover/parallel-ui';
import type { ParallelCheckKind } from '@/lib/erp/cutover/parallel';
import { useTenantApiUrl, useTenantHref } from '@/lib/tenant-context-provider';
import { useClosePeople } from '../../close/use-people';
import { useParallelRefusal } from '../use-parallel-send';
import { CheckList } from './CheckList';
import { CheckModal } from './CheckModal';
import { DifferencesTable } from './DifferencesTable';
import { ExplainModal } from './ExplainModal';
import { FiguresSheet } from './FiguresSheet';
import { AbandonModal, SignOffModal } from './RunStepModals';

type TabKey = 'compare' | 'differences';
type Step =
    | { kind: 'check'; checkKind: ParallelCheckKind }
    | { kind: 'figures'; check: ParallelCheckWire }
    | { kind: 'explain'; check: ParallelCheckWire; variance: ParallelVarianceWire }
    | { kind: 'signOff' }
    | { kind: 'abandon' };

/** What the refusal of a download says, whatever its body looks like. */
async function refusalOf(res: Response): Promise<{ reason: string | null; details: Record<string, unknown> | null }> {
    const json = (await res.json().catch(() => null)) as { error?: { details?: Record<string, unknown> } } | null;
    const details = json?.error?.details ?? null;
    return { reason: typeof details?.reason === 'string' ? details.reason : null, details };
}

export function ParallelRunClient({ view, bookLabel, archived, userId }: { view: ParallelRunWire; bookLabel: string; archived: boolean; userId: string | null }) {
    const t = useTranslations('modules');
    const router = useRouter();
    const toast = useToast();
    const apiUrl = useTenantApiUrl();
    const href = useTenantHref();
    const refusal = useParallelRefusal();
    const nameOf = useClosePeople(userId);
    const [tab, setTab] = useState<TabKey>('compare');
    const [step, setStep] = useState<Step | null>(null);
    const [saving, setSaving] = useState(false);
    const [failure, setFailure] = useState<string | null>(null);

    const { run, scope, checks } = view;
    const path = parallelRunPath(run.id);
    // An archived book takes no change, whoever asks.
    const can = archived ? { record: [], explain: [], abandon: false, signOff: false } : view.can;
    const open = run.runStatus === 'OPEN';
    const checkOf = (kind: ParallelCheckKind) => checks.find((c) => c.checkKind === kind);
    const made = scope.filter((kind) => parallelCheckState(checkOf(kind)) !== 'MISSING').length;
    const left = checks.reduce((n, c) => n + openVariances(c), 0);
    const waits = signOffWaits(view);
    // Someone who works on the month and is not offered an area lacks its own right.
    const withheld = can.abandon ? scope.filter((kind) => !can.record.includes(kind)) : [];
    const names = (kinds: readonly ParallelCheckKind[]) => kinds.map((k) => t(`erp.parallel.kind.${k}`)).join(', ');

    const stale = () => {
        setStep(null);
        toast.error(t('erp.parallel.refusal.ERP_STALE_VERSION'));
        router.refresh();
    };
    const done = (message: string) => {
        setStep(null);
        toast.success(message);
        router.refresh();
    };
    /** A dialog may close after a refusal that says the month moved, so what is behind it is read again. */
    const close = () => {
        setStep(null);
        router.refresh();
    };

    async function download() {
        setSaving(true);
        setFailure(null);
        try {
            const res = await fetch(apiUrl(`${path}/certificate`));
            if (!res.ok) {
                const { reason, details } = await refusalOf(res);
                setFailure(refusal(reason, details));
                return;
            }
            const url = URL.createObjectURL(await res.blob());
            const a = document.createElement('a');
            a.href = url;
            a.download = `trial-month-${run.periodCode}.json`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
            toast.success(t('erp.parallel.run.downloaded'));
        } catch {
            setFailure(t('erp.parallel.run.downloadFailed'));
        } finally {
            setSaving(false);
        }
    }

    const meta: MetaItem[] = [
        { kind: 'status', label: t('erp.parallel.months.colState'), value: t(`erp.parallel.runStatus.${run.runStatus}`), variant: PARALLEL_RUN_VARIANT[run.runStatus], id: 'erp-parallel-run-status' },
        ...(bookLabel ? [{ label: t('erp.parallel.filters.book'), value: bookLabel }] : []),
        { label: t('erp.parallel.months.colFormer'), value: run.formerSystemLabel },
        { label: t('erp.parallel.run.compared'), value: t('erp.parallel.run.comparedOf', { done: made, all: scope.length }), id: 'erp-parallel-run-compared' },
        { label: t('erp.parallel.months.colStartedBy'), value: nameOf(run.openedByUserId) },
    ];
    const buttons = [
        { key: 'signOff', offered: can.signOff, icon: <PenLine />, act: () => setStep({ kind: 'signOff' }) },
        { key: 'download', offered: run.runStatus === 'SIGNED_OFF', icon: <Download />, act: () => void download() },
        { key: 'abandon', offered: can.abandon, icon: <Ban />, act: () => setStep({ kind: 'abandon' }) },
    ].filter((b) => b.offered);
    const title = t('erp.parallel.run.title', { month: run.periodCode });

    return (
        <EntityDetailLayout<TabKey>
            back={{ smart: true }}
            breadcrumbs={[{ label: t('erp.parallel.title'), href: href(`/erp/parallel?book=${encodeURIComponent(run.bookId)}`) }, { label: title }]}
            title={title}
            meta={<MetaStrip items={meta} />}
            actions={
                buttons.length > 0 ? (
                    <div className="flex flex-wrap gap-compact">
                        {buttons.map((b) => (
                            <Button key={b.key} variant="secondary" icon={b.icon} onClick={b.act} disabled={saving} id={`erp-parallel-run-${b.key}`}>
                                {t(`erp.parallel.run.act.${b.key}`)}
                            </Button>
                        ))}
                    </div>
                ) : undefined
            }
            tabs={[
                { key: 'compare', label: t('erp.parallel.run.tabCompare') },
                { key: 'differences', label: t('erp.parallel.run.tabDifferences'), count: left },
            ]}
            activeTab={tab}
            onTabChange={setTab}
        >
            <div className="space-y-default">
                {failure && (
                    <InlineNotice variant="error" id="erp-parallel-run-failure">
                        {failure}
                    </InlineNotice>
                )}
                {archived && <InlineNotice variant="info">{t('erp.parallel.archivedBook')}</InlineNotice>}
                {open && waits.length > 0 && (
                    <InlineNotice variant="info" id="erp-parallel-run-waits">
                        <p className="font-medium">{t('erp.parallel.signOffWaits.intro')}</p>
                        <ul className="mt-1 list-disc space-y-tight pl-5">
                            {waits.map((w) => (
                                <li key={w.code}>{t(`erp.parallel.signOffWaits.${w.code}`, { names: 'kinds' in w ? names(w.kinds) : '' })}</li>
                            ))}
                        </ul>
                    </InlineNotice>
                )}
                {open && waits.length === 0 && (
                    <InlineNotice variant="success" id="erp-parallel-run-ready">
                        {t(can.signOff ? 'erp.parallel.signOffWaits.ready' : 'erp.parallel.signOffWaits.readyOther')}
                    </InlineNotice>
                )}
                {open && withheld.length > 0 && (
                    <InlineNotice variant="info" id="erp-parallel-run-withheld">
                        {t('erp.parallel.run.withheld', { names: names(withheld) })}
                    </InlineNotice>
                )}
                {run.runStatus === 'SIGNED_OFF' && run.signedOffAt && (
                    <InlineNotice variant="success" id="erp-parallel-run-signed">
                        {t('erp.parallel.run.signedBy', { name: nameOf(run.signedOffByUserId, 'by'), when: formatDateTime(run.signedOffAt) })}
                        {run.approvedAlone && ` ${t('erp.parallel.run.signedAlone')}`} {t('erp.parallel.run.carry')}
                    </InlineNotice>
                )}
                {run.runStatus === 'ABANDONED' && run.abandonedAt && (
                    <InlineNotice variant="info" id="erp-parallel-run-abandoned">
                        {t('erp.parallel.run.abandonedOn', { day: formatDate(run.abandonedAt) })}
                    </InlineNotice>
                )}

                {tab === 'compare' && (
                    <CheckList
                        scope={scope}
                        checkOf={checkOf}
                        recordable={can.record}
                        nameOf={nameOf}
                        onRecord={(checkKind) => setStep({ kind: 'check', checkKind })}
                        onFigures={(check) => setStep({ kind: 'figures', check })}
                        onDifferences={() => setTab('differences')}
                    />
                )}
                {tab === 'differences' && (
                    <DifferencesTable checks={checks} explainable={can.explain} nameOf={nameOf} onExplain={(check, variance) => setStep({ kind: 'explain', check, variance })} />
                )}
            </div>

            {step?.kind === 'check' && <CheckModal path={path} kind={step.checkKind} month={run.periodCode} previous={checkOf(step.checkKind)} payRuns={step.checkKind === 'PAYROLL_SECOND' ? view.payRuns : []} onClose={close} onStale={stale} onDone={done} />}
            {step?.kind === 'figures' && <FiguresSheet check={step.check} month={run.periodCode} onClose={() => setStep(null)} />}
            {step?.kind === 'explain' && <ExplainModal path={path} check={step.check} variance={step.variance} onClose={close} onStale={stale} onDone={done} />}
            {step?.kind === 'signOff' && <SignOffModal path={path} version={run.version} month={run.periodCode} alone={view.signsAlone} onClose={close} onStale={stale} onDone={done} />}
            {step?.kind === 'abandon' && <AbandonModal path={path} version={run.version} month={run.periodCode} onClose={close} onStale={stale} onDone={done} />}
        </EntityDetailLayout>
    );
}
