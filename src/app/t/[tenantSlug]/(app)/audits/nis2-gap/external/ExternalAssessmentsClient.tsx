'use client';

/**
 * EXTERNAL NIS2 GAP ASSESSMENTS — the list (#6287, epic #6286).
 *
 * One row per assessment: its title, whether it is still collecting evidence,
 * how many files it holds, when it was opened. A row opens the assessment,
 * where the client's evidence is uploaded. Opening one is an Admin-tier write.
 */
import { useCallback, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';

import { EntityListPage } from '@/components/layout/EntityListPage';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { createColumns } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { Modal } from '@/components/ui/modal';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { FileContent, Plus } from '@inflect/ui/components/ui/icons/glyphs';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { extractMutationError } from '@/lib/mutations';
import { apiErrorMessage } from '@/lib/api-error';
import { CACHE_KEYS } from '@/lib/swr-keys';

/** One assessment, as `GET /api/t/:slug/audits/nis2-gap/external` lists it. */
export interface ExternalAssessmentRow {
    id: string;
    title: string;
    status: string;
    createdAt: string;
    fileCount: number;
}

export function ExternalAssessmentsClient(props: { tenantSlug: string; canRun: boolean }) {
    const filterCtx = useFilterContext([], []);
    return (
        <FilterProvider value={filterCtx}>
            <ExternalAssessmentsInner {...props} />
        </FilterProvider>
    );
}

function ExternalAssessmentsInner({ tenantSlug, canRun }: { tenantSlug: string; canRun: boolean }) {
    const t = useTranslations('audits');
    const guardedPush = useGuardedPush();
    const { search } = useFilters();
    const [createOpen, setCreateOpen] = useState(false);

    const query = useTenantSWR<ExternalAssessmentRow[]>(CACHE_KEYS.audits.nis2External());
    const allRows = useMemo(() => query.data ?? [], [query.data]);
    const needle = search.trim().toLowerCase();
    const rows = useMemo(
        () => (needle ? allRows.filter((r) => r.title.toLowerCase().includes(needle)) : allRows),
        [allRows, needle],
    );

    const columns = useMemo(
        () =>
            createColumns<ExternalAssessmentRow>([
                {
                    id: 'title',
                    header: t('nis2External.colTitle'),
                    accessorFn: (r) => r.title,
                    cell: ({ row }) => (
                        <span className="text-content-default" data-testid={`nis2-external-row-${row.original.id}`}>
                            {row.original.title}
                        </span>
                    ),
                },
                {
                    id: 'status',
                    header: t('nis2External.colStatus'),
                    accessorFn: (r) => r.status,
                    cell: ({ row }) => (
                        <StatusBadge variant={row.original.status === 'DRAFT' ? 'info' : 'neutral'}>
                            {row.original.status === 'DRAFT'
                                ? t('nis2External.statusDraft')
                                : row.original.status}
                        </StatusBadge>
                    ),
                },
                {
                    id: 'files',
                    header: t('nis2External.colFiles'),
                    accessorFn: (r) => r.fileCount,
                    cell: ({ row }) => <span className="text-content-muted">{row.original.fileCount}</span>,
                },
                {
                    id: 'createdAt',
                    header: t('nis2External.colCreated'),
                    accessorFn: (r) => r.createdAt,
                    cell: ({ row }) => (
                        <span className="whitespace-nowrap text-content-muted">{formatDate(row.original.createdAt)}</span>
                    ),
                },
            ]),
        [t],
    );

    const getRowId = useCallback((r: ExternalAssessmentRow) => r.id, []);
    const open = useCallback(
        (id: string) => guardedPush(`/t/${tenantSlug}/audits/nis2-gap/external/${id}`),
        [guardedPush, tenantSlug],
    );
    const onRowClick = useCallback((row: { original: ExternalAssessmentRow }) => open(row.original.id), [open]);

    const loadError = query.error ? extractMutationError(query.error, t('nis2External.loadFailed')) : undefined;

    return (
        <EntityListPage<ExternalAssessmentRow>
            header={{
                back: { smart: true },
                breadcrumbs: [
                    { label: t('crumb.dashboard'), href: `/t/${tenantSlug}/dashboard` },
                    { label: t('crumb.audits'), href: `/t/${tenantSlug}/audits` },
                    { label: t('nav.nis2Gap'), href: `/t/${tenantSlug}/audits/nis2-gap` },
                    { label: t('nis2External.crumb') },
                ],
                title: t('nis2External.title'),
                count: t('nis2External.count', { total: allRows.length }),
                actions: canRun ? (
                    // Secondary: it only opens the dialog, whose submit is this
                    // region's primary (the primary-button ceiling, #6287).
                    <Button
                        variant="secondary"
                        icon={<Plus />}
                        onClick={() => setCreateOpen(true)}
                        id="nis2-external-new-btn"
                    >
                        {t('nis2External.newButton')}
                    </Button>
                ) : undefined,
            }}
            filters={{
                defs: [],
                searchId: 'nis2-external-search',
                searchPlaceholder: t('nis2External.searchPlaceholder'),
            }}
            banner={
                <InlineNotice variant="info" data-testid="nis2-external-about">
                    {t('nis2External.about')}
                </InlineNotice>
            }
            table={{
                'data-testid': 'nis2-external-table',
                data: rows,
                columns,
                getRowId,
                onRowClick,
                selectionEnabled: false,
                loading: query.isLoading,
                error: loadError,
                resourceName: (plural) =>
                    plural ? t('nis2External.resourcePlural') : t('nis2External.resourceSingular'),
                emptyState: (
                    <EmptyState
                        icon={FileContent}
                        title={t('nis2External.emptyTitle')}
                        description={canRun ? t('nis2External.emptyDesc') : t('nis2External.emptyDescReader')}
                    />
                ),
            }}
        >
            {canRun ? (
                <NewExternalAssessmentModal
                    open={createOpen}
                    setOpen={setCreateOpen}
                    onCreated={(id) => {
                        void query.mutate();
                        open(id);
                    }}
                />
            ) : null}
        </EntityListPage>
    );
}

function NewExternalAssessmentModal({
    open,
    setOpen,
    onCreated,
}: {
    open: boolean;
    setOpen: (next: boolean) => void;
    onCreated: (id: string) => void;
}) {
    const t = useTranslations('audits');
    const apiUrl = useTenantApiUrl();
    const [title, setTitle] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const close = () => {
        if (submitting) return;
        setOpen(false);
        setTitle('');
        setError(null);
    };

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!title.trim()) return;
        setSubmitting(true);
        setError(null);
        try {
            const res = await fetch(apiUrl(CACHE_KEYS.audits.nis2External()), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ title: title.trim() }),
            });
            const body = await res.json().catch(() => null);
            if (!res.ok || !body?.id) {
                setError(apiErrorMessage(body, t('nis2External.createFailed')));
                return;
            }
            setOpen(false);
            setTitle('');
            onCreated(body.id as string);
        } catch {
            setError(t('nis2External.createFailed'));
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <Modal
            showModal={open}
            setShowModal={(next) => (next ? setOpen(true) : close())}
            title={t('nis2External.newTitle')}
            description={t('nis2External.newDescription')}
            preventDefaultClose={submitting}
        >
            <Modal.Header title={t('nis2External.newTitle')} description={t('nis2External.newDescription')} />
            <Modal.Form id="nis2-external-new-form" onSubmit={submit}>
                <Modal.Body>
                    {error ? (
                        <InlineNotice variant="error" data-testid="nis2-external-new-error">
                            {error}
                        </InlineNotice>
                    ) : null}
                    <FormField label={t('nis2External.fieldTitle')} hint={t('nis2External.fieldTitleHint')} required>
                        <Input
                            id="nis2-external-title"
                            value={title}
                            maxLength={200}
                            autoFocus
                            onChange={(e) => setTitle(e.target.value)}
                            disabled={submitting}
                        />
                    </FormField>
                </Modal.Body>
                <Modal.Actions>
                    <Button variant="secondary" size="sm" onClick={close} disabled={submitting} id="nis2-external-new-cancel">
                        {t('nis2External.cancel')}
                    </Button>
                    <Button
                        type="submit"
                        variant="primary"
                        size="sm"
                        disabled={submitting || !title.trim()}
                        id="nis2-external-create-btn"
                    >
                        {submitting ? t('nis2External.creating') : t('nis2External.create')}
                    </Button>
                </Modal.Actions>
            </Modal.Form>
        </Modal>
    );
}
