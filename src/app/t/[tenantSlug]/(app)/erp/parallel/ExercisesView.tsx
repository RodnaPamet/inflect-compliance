'use client';

/**
 * The exercises a company runs before ERP takes over (Inflect Business P27.2):
 * one row per exercise, whether it was done, and what the newest try said. A
 * row opens every try. Only one that worked and was confirmed counts.
 */
import { useCallback, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { useFilters } from '@/components/ui/filter';
import { useToast } from '@/components/ui/hooks';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { BulletList } from '@inflect/ui/components/ui/icons/glyphs';
import { formatDate } from '@inflect/ui/lib/format-date';
import type { ErpDrillKind } from '@/lib/erp/cutover/drills';
import {
    DRILL_KIND_VARIANT, DRILL_KINDS_IN_ORDER, drillKindState, OPERATING_DRILL_KINDS,
    type DrillKindState, type DrillRow, type DrillsWire,
} from '@/lib/erp/cutover/parallel-ui';
import { useClosePeople } from '../close/use-people';
import { ExerciseModal } from './ExerciseModal';
import { ExerciseSheet } from './ExerciseSheet';
import type { ParallelViewProps } from './ParallelClient';
import { ReviewExerciseModal } from './ReviewExerciseModal';

interface KindRow {
    kind: ErpDrillKind;
    name: string;
    state: DrillKindState;
    /** Newest first. */
    tries: DrillRow[];
    /** The newest try this person may confirm or refuse. */
    reviewable: DrillRow | null;
}

export function ExercisesView({ bookId, rehearsal, archived, userId, loading, filterDefs, strip, notice, refresh, data }: ParallelViewProps & { data: DrillsWire | null }) {
    const t = useTranslations('modules');
    const toast = useToast();
    const nameOf = useClosePeople(userId);
    const { search } = useFilters();
    const [recording, setRecording] = useState(false);
    const [opened, setOpened] = useState<ErpDrillKind | null>(null);
    const [reviewing, setReviewing] = useState<DrillRow | null>(null);
    const term = search.trim().toLowerCase();
    const all = useMemo<KindRow[]>(
        () =>
            data
                ? DRILL_KINDS_IN_ORDER.map((kind) => {
                      const tries = data.drills.filter((d) => d.drillKind === kind);
                      return { kind, name: t(`erp.parallel.exercise.${kind}.name`), state: drillKindState(kind, data), tries, reviewable: archived ? null : (tries.find((d) => d.canReview) ?? null) };
                  })
                : [],
        [data, archived, t],
    );
    const rows = useMemo(() => all.filter((r) => !term || r.name.toLowerCase().includes(term)), [all, term]);
    const open = all.find((r) => r.kind === opened) ?? null;

    const finish = useCallback(
        (message: string) => {
            setRecording(false);
            setReviewing(null);
            toast.success(message);
            refresh();
        },
        [toast, refresh],
    );
    const stale = useCallback(() => {
        setReviewing(null);
        toast.error(t('erp.parallel.refusal.ERP_STALE_VERSION'));
        refresh();
    }, [toast, t, refresh]);

    const columns = useMemo(
        () =>
            createColumns<KindRow>([
                {
                    id: 'exercise',
                    header: t('erp.parallel.exercises.colExercise'),
                    accessorFn: (r) => r.name,
                    cell: ({ row }) => (
                        <span className="block min-w-48 whitespace-normal">
                            <span className="block font-medium text-content-emphasis">{row.original.name}</span>
                            <span className="block text-xs text-content-muted">{t(`erp.parallel.exercise.${row.original.kind}.about`)}</span>
                        </span>
                    ),
                },
                {
                    id: 'asked',
                    header: t('erp.parallel.exercises.colAsked'),
                    cell: ({ row }) => <span className="text-content-muted">{t(OPERATING_DRILL_KINDS.includes(row.original.kind) ? 'erp.parallel.exercises.askedAll' : 'erp.parallel.exercises.askedFiling')}</span>,
                },
                {
                    id: 'state',
                    header: t('erp.parallel.exercises.colState'),
                    accessorFn: (r) => r.state,
                    cell: ({ row }) => <StatusBadge variant={DRILL_KIND_VARIANT[row.original.state]}>{t(`erp.parallel.kindState.${row.original.state}`)}</StatusBadge>,
                },
                {
                    id: 'last',
                    header: t('erp.parallel.exercises.colLast'),
                    cell: ({ row }) => {
                        const last = row.original.tries[0];
                        if (!last) return <span className="text-content-muted">—</span>;
                        return (
                            <span className="text-content-muted">
                                {t(`erp.parallel.outcome.${last.drillOutcome}`)} · <span className="whitespace-nowrap">{formatDate(last.finishedAt)}</span>
                            </span>
                        );
                    },
                },
                {
                    id: 'act',
                    header: '',
                    cell: ({ row }) => {
                        const { reviewable, name } = row.original;
                        if (!reviewable) return null;
                        return (
                            <Button
                                variant="secondary"
                                size="sm"
                                aria-label={t('erp.parallel.exercises.reviewAria', { name })}
                                onClick={(e) => {
                                    e.stopPropagation();
                                    setReviewing(reviewable);
                                }}
                            >
                                {t('erp.parallel.exercises.review')}
                            </Button>
                        );
                    },
                },
            ]),
        [t],
    );
    const empty = !bookId
        ? { title: t('erp.parallel.noBooks'), description: t(rehearsal ? 'erp.parallel.bookNeeded.rehearsal' : 'erp.parallel.bookNeeded.real') }
        : { title: t('erp.parallel.exercises.noMatch'), description: t('erp.parallel.noMatchDesc') };

    return (
        <EntityListPage<KindRow>
            header={{
                back: { smart: true },
                title: t('erp.parallel.title'),
                description: t('erp.parallel.description'),
                actions:
                    data?.can.record && !archived ? (
                        <Button variant="primary" icon={<Plus />} onClick={() => setRecording(true)} id="erp-exercise-new">
                            {t('erp.parallel.exercises.new')}
                        </Button>
                    ) : undefined,
            }}
            kpis={strip}
            banner={notice}
            filters={{ defs: filterDefs, searchId: 'erp-exercises-search', searchPlaceholder: t('erp.parallel.exercises.searchPlaceholder') }}
            table={{
                data: rows,
                columns,
                loading,
                getRowId: (r) => r.kind,
                selectionEnabled: false,
                onRowClick: (row) => setOpened(row.original.kind),
                'data-testid': 'erp-exercises-table',
                resourceName: (plural) => t(plural ? 'erp.parallel.exercises.resourcePlural' : 'erp.parallel.exercises.resourceSingular'),
                emptyState: <EmptyState icon={BulletList} title={empty.title} description={empty.description} />,
            }}
        >
            {open && !reviewing && (
                <ExerciseSheet kind={open.kind} name={open.name} tries={open.tries} archived={archived} nameOf={nameOf} onReview={setReviewing} onClose={() => setOpened(null)} />
            )}
            {recording && bookId && <ExerciseModal bookId={bookId} onClose={() => setRecording(false)} onDone={() => finish(t('erp.parallel.record.done'))} />}
            {reviewing && <ReviewExerciseModal drill={reviewing} userId={userId} onClose={() => setReviewing(null)} onStale={stale} onDone={finish} />}
        </EntityListPage>
    );
}
