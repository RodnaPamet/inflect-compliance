'use client';

/**
 * The company papers list (Inflect Business P38). Every paper once, what is
 * late first. A row opens what the paper is, where it comes from and what was
 * done before, beside the list; the work itself is done on its task.
 *
 * The page never says a paper is fine: a date that has not come is "on
 * schedule", in no colour of success, and a paper finished with nothing
 * attached says so.
 */
import { useCallback, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Download, FileContent } from '@inflect/ui/components/ui/icons/glyphs';
import { formatDate } from '@inflect/ui/lib/format-date';

import type { CompanyPaperView, CompanyPapersView } from '@/app-layer/usecases/company-papers';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { KpiFilterCard } from '@/components/ui/kpi-filter-card';
import { KpiStrip } from '@/components/ui/kpi-strip';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import type { CompanyPaperKey } from '@/lib/company-papers/catalogue';
import { byUrgency } from '@/lib/company-papers/standing';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { PaperSheet } from './PaperSheet';
import { StartPapersModal } from './StartPapersModal';
import { PAPER_STATE_VARIANT, sendPapers } from './company-papers-ui';

type CardId = 'overdue' | 'dueSoon' | 'withoutOwner' | 'noEvidence';

const SHOWS: Record<CardId, (p: CompanyPaperView) => boolean> = {
    overdue: (p) => p.state === 'OVERDUE',
    dueSoon: (p) => p.state === 'DUE_SOON',
    withoutOwner: (p) => p.open !== null && (!p.owner || p.owner.problem !== null),
    noEvidence: (p) => p.last?.evidence === 0,
};

type Starting = { papers?: CompanyPaperKey[]; count: number } | null;

export function CompanyPapersClient({ initial, currentUserId }: { initial: CompanyPapersView; currentUserId: string }) {
    const t = useTranslations('companyPapers');
    const apiUrl = useTenantApiUrl();
    const { data, error, mutate } = useTenantSWR<CompanyPapersView>('/company-papers', { fallbackData: initial });
    const view = data ?? initial;
    const [card, setCard] = useState<CardId | null>(null);
    const [openPaper, setOpenPaper] = useState<CompanyPaperKey | null>(null);
    const [starting, setStarting] = useState<Starting>(null);
    const [archiving, setArchiving] = useState(false);
    const [notice, setNotice] = useState<{ variant: 'success' | 'error'; text: string } | null>(null);

    const missing = useMemo(() => view.papers.filter((p) => p.state === 'NO_TASK'), [view.papers]);
    const rows = useMemo(
        () => (view.known ? view.papers.filter((p) => card === null || SHOWS[card](p)).sort(byUrgency) : []),
        [view, card],
    );
    const opened = view.papers.find((p) => p.paper === openPaper) ?? null;

    const lastDone = useCallback(
        (last: CompanyPaperView['last']) => {
            if (!last?.doneOn) return t('neverDone');
            const date = formatDate(last.doneOn);
            if (last.evidence === null) return t('doneHidden', { date });
            return last.evidence === 0 ? t('doneNoEvidence', { date }) : t('doneWithEvidence', { date, count: last.evidence });
        },
        [t],
    );

    const columns = useMemo(
        () =>
            createColumns<CompanyPaperView>([
                {
                    id: 'paper',
                    header: t('columns.paper'),
                    accessorFn: (p) => t(`papers.${p.paper}.title`),
                    cell: ({ row }) => (
                        <span className="block min-w-0">
                            <span className="block font-medium text-content-default">{t(`papers.${row.original.paper}.title`)}</span>
                            <span className="block text-xs text-content-muted">{t(`groups.${row.original.group}`)}</span>
                        </span>
                    ),
                },
                {
                    id: 'state',
                    header: t('columns.state'),
                    accessorFn: (p) => p.state,
                    cell: ({ row }) => (
                        <StatusBadge variant={PAPER_STATE_VARIANT[row.original.state]} size="sm">
                            {t(`states.${row.original.state}`)}
                        </StatusBadge>
                    ),
                },
                {
                    id: 'due',
                    header: t('columns.due'),
                    accessorFn: (p) => p.open?.dueOn ?? '',
                    cell: ({ row }) => (
                        <span className="whitespace-nowrap text-content-default">{row.original.open?.dueOn ? formatDate(row.original.open.dueOn) : t('dash')}</span>
                    ),
                },
                {
                    id: 'owner',
                    header: t('columns.owner'),
                    accessorFn: (p) => p.owner?.name ?? '',
                    cell: ({ row: { original: p } }) => {
                        if (!p.open) return <span className="text-content-muted">{t('dash')}</span>;
                        if (!p.owner) return <span className="text-content-error">{t('noOwner')}</span>;
                        return p.owner.problem ? (
                            <span className="text-content-error">{t(`ownerProblem.${p.owner.problem}`, { name: p.owner.name })}</span>
                        ) : (
                            <span className="text-content-default">{p.owner.name}</span>
                        );
                    },
                },
                {
                    id: 'last',
                    header: t('columns.last'),
                    accessorFn: (p) => p.last?.doneOn ?? '',
                    cell: ({ row }) => (
                        <span className={row.original.last?.evidence === 0 ? 'text-content-warning' : 'text-content-muted'}>{lastDone(row.original.last)}</span>
                    ),
                },
            ]),
        [t, lastDone],
    );

    const cards: ReadonlyArray<{ id: CardId; label: string; value: number | null; bad: boolean }> = [
        { id: 'overdue', label: t('summary.overdue'), value: view.summary.overdue, bad: true },
        { id: 'dueSoon', label: t('summary.dueSoon'), value: view.summary.dueSoon, bad: false },
        { id: 'withoutOwner', label: t('summary.withoutOwner'), value: view.summary.withoutOwner, bad: true },
        { id: 'noEvidence', label: t('summary.noEvidence'), value: view.summary.doneWithoutEvidence, bad: true },
    ];

    async function archive() {
        setNotice(null);
        const result = await sendPapers(apiUrl('/company-papers/archive'), 'POST', undefined, t('saveFailed'));
        setArchiving(false);
        setNotice(result.ok ? { variant: 'success', text: t('archive.done') } : { variant: 'error', text: result.message });
        setCard(null);
        await mutate();
    }

    return (
        <EntityListPage<CompanyPaperView>
            header={{
                back: { smart: true },
                title: t('title'),
                description: t('description'),
                actions: view.known ? (
                    <>
                        <a href={apiUrl('/company-papers/export')} className={buttonVariants({ variant: 'secondary', size: 'sm' })} id="company-papers-export" download>
                            <Download className="size-4" aria-hidden="true" />
                            {t('exportAction')}
                        </a>
                        {view.running && view.can.change && (
                            <Button variant="secondary" size="sm" onClick={() => setArchiving(true)} id="company-papers-archive">
                                {t('archive.action')}
                            </Button>
                        )}
                    </>
                ) : undefined,
            }}
            kpis={
                view.running ? (
                    <KpiStrip>
                        {cards.map((c) =>
                            c.value === null ? null : (
                                <KpiFilterCard
                                    key={c.id}
                                    label={c.label}
                                    value={c.value}
                                    tone={c.value === 0 ? 'default' : c.bad ? 'critical' : 'attention'}
                                    selected={card === c.id}
                                    onClick={() => setCard((now) => (now === c.id ? null : c.id))}
                                />
                            ),
                        )}
                    </KpiStrip>
                ) : undefined
            }
            banner={
                <div className="space-y-compact">
                    <InlineNotice variant="info" id="company-papers-not-proof">
                        {t('notProof')} {t('notReviewed')}
                    </InlineNotice>
                    {view.running && view.summary.notWatched > 0 && (
                        <InlineNotice variant="warning" id="company-papers-not-watched">
                            <span className="flex flex-wrap items-center gap-compact">
                                {t('notWatched', { count: view.summary.notWatched })}
                                {view.can.start && missing.length > 0 && (
                                    <Button
                                        variant="secondary"
                                        size="sm"
                                        onClick={() => setStarting({ papers: missing.map((p) => p.paper), count: missing.length })}
                                        id="company-papers-open-missing"
                                    >
                                        {t('openMissing')}
                                    </Button>
                                )}
                            </span>
                        </InlineNotice>
                    )}
                    {view.known && !view.running && (
                        <InlineNotice variant="warning" id="company-papers-not-running">
                            <span className="flex flex-wrap items-center gap-compact">
                                {t('notRunning')}
                                {view.can.start && (
                                    <Button variant="secondary" size="sm" onClick={() => setStarting({ count: view.papers.length })} id="company-papers-start-again">
                                        {t('start.action')}
                                    </Button>
                                )}
                            </span>
                        </InlineNotice>
                    )}
                    {view.truncated && <InlineNotice variant="warning">{t('truncated')}</InlineNotice>}
                    {error && <InlineNotice variant="error">{t('loadFailed')}</InlineNotice>}
                    {notice && (
                        <InlineNotice variant={notice.variant} id="company-papers-notice">
                            {notice.text}
                        </InlineNotice>
                    )}
                </div>
            }
            table={{
                data: rows,
                columns,
                getRowId: (p) => p.paper,
                onRowClick: (row) => setOpenPaper(row.original.paper),
                selectionEnabled: false,
                'data-testid': 'company-papers-table',
                resourceName: (plural) => (plural ? t('resources') : t('resource')),
                emptyState: view.known ? undefined : (
                    <EmptyState
                        icon={FileContent}
                        title={t('empty.title')}
                        description={view.can.start ? t('empty.body') : t('empty.readOnly')}
                        primaryAction={
                            view.can.start
                                ? { label: t('start.action'), onClick: () => setStarting({ count: view.papers.length }), 'data-testid': 'company-papers-start' }
                                : undefined
                        }
                    />
                ),
            }}
        >
            {opened && (
                <PaperSheet
                    paper={opened}
                    can={view.can}
                    today={view.today}
                    onClose={() => setOpenPaper(null)}
                    onChanged={async (text) => {
                        setNotice({ variant: 'success', text });
                        await mutate();
                    }}
                    onOpenTask={() => setStarting({ papers: [opened.paper], count: 1 })}
                />
            )}
            {starting && (
                <StartPapersModal
                    papers={starting.papers}
                    count={starting.count}
                    currentUserId={currentUserId}
                    onClose={() => setStarting(null)}
                    onStarted={async (count) => {
                        setStarting(null);
                        setNotice({ variant: 'success', text: count > 0 ? t('start.done', { count }) : t('start.nothing') });
                        await mutate();
                    }}
                />
            )}
            <ConfirmDialog
                showModal={archiving}
                setShowModal={setArchiving}
                tone="danger"
                title={t('archive.title')}
                description={t('archive.description')}
                confirmLabel={t('archive.confirm')}
                onConfirm={archive}
            />
        </EntityListPage>
    );
}
