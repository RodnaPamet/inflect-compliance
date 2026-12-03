'use client';

/**
 * The External auditors pane (#6044, auditor step 15b).
 *
 * One list of every External auditor's grant (invitations included), an
 * invitation modal that writes the invitation and its grant together, a sheet
 * that changes or revokes a grant, and the tenant's default for a new one.
 * Every write goes to `/api/t/:slug/admin/external-auditors`, which asks
 * `admin.members`, the same key this page is gated on; after a write the list
 * is read again, so the page shows the states the server decides.
 */
import { useCallback, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus, UserFocus } from '@inflect/ui/components/ui/icons/glyphs';
import { formatDate } from '@inflect/ui/lib/format-date';

import { EntityListPage } from '@/components/layout/EntityListPage';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { createColumns } from '@/components/ui/table';
import { StatusBadge, type StatusBadgeVariant } from '@/components/ui/status-badge';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useToast } from '@/components/ui/hooks';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { useHydratedNow } from '@/lib/hooks/use-hydrated-now';
import type { ExternalAuditorRow, ExternalAuditorsView } from '@/app-layer/usecases/external-auditors';

import { buildExternalAuditorFilters, EXTERNAL_AUDITOR_FILTER_KEYS, type ExternalAuditorFilterLabels } from './filter-defs';
import { GrantSheet, auditorLabel } from './GrantSheet';
import { InviteModal } from './InviteModal';
import { TemplateSheet } from './TemplateSheet';

const STATE_TONE: Record<ExternalAuditorRow['state'], StatusBadgeVariant> = {
    INVITED: 'info',
    INVITE_EXPIRED: 'warning',
    ACTIVE: 'success',
    INACTIVE: 'neutral',
    EXPIRED: 'warning',
    REVOKED: 'error',
    CLOSED: 'neutral',
};

interface Props {
    tenantSlug: string;
    initial: ExternalAuditorsView;
    title: string;
    /** Arrived from the retired auditor list (`/audits/auditors`, #6045). */
    movedFromAuditorsList?: boolean;
}

function useFilterLabels(): ExternalAuditorFilterLabels {
    const tLabels = useTranslations('admin');
    const tGroup = useTranslations('common.filterGroups');
    return useMemo(
        () => ({
            group: tGroup('attributes'),
            state: tLabels('externalAuditors.filters.state'),
            stateDesc: tLabels('externalAuditors.filters.stateDesc'),
            stateOptions: {
                INVITED: tLabels('externalAuditors.state.INVITED'),
                INVITE_EXPIRED: tLabels('externalAuditors.state.INVITE_EXPIRED'),
                ACTIVE: tLabels('externalAuditors.state.ACTIVE'),
                INACTIVE: tLabels('externalAuditors.state.INACTIVE'),
                EXPIRED: tLabels('externalAuditors.state.EXPIRED'),
                REVOKED: tLabels('externalAuditors.state.REVOKED'),
                CLOSED: tLabels('externalAuditors.state.CLOSED'),
            },
        }),
        [tLabels, tGroup],
    );
}

export function ExternalAuditorsClient(props: Props) {
    const labels = useFilterLabels();
    const filters = useMemo(() => buildExternalAuditorFilters(labels), [labels]);
    const filterCtx = useFilterContext(filters, [...EXTERNAL_AUDITOR_FILTER_KEYS]);
    return (
        <FilterProvider value={filterCtx}>
            <ExternalAuditorsInner {...props} />
        </FilterProvider>
    );
}

function ExternalAuditorsInner({ tenantSlug, initial, title, movedFromAuditorsList = false }: Props) {
    const t = useTranslations('admin');
    const tAreas = useTranslations('externalAudit');
    const labels = useFilterLabels();
    const tenantHref = useTenantHref();
    const toast = useToast();
    const [view, setView] = useState<ExternalAuditorsView>(initial);
    const [openId, setOpenId] = useState<string | null>(null);
    const [inviting, setInviting] = useState(false);
    const [editingTemplate, setEditingTemplate] = useState(false);
    // The forms' date bounds read the clock; reading it after hydration keeps
    // the server's render and the client's first render the same.
    const now = useHydratedNow();

    const filterDefs = useMemo(() => buildExternalAuditorFilters(labels), [labels]);
    const { state, hasActive, search } = useFilters();
    const term = search.trim().toLowerCase();

    const reload = useCallback(async () => {
        try {
            const res = await fetch(`/api/t/${tenantSlug}/admin/external-auditors`);
            if (res.ok) setView((await res.json()) as ExternalAuditorsView);
        } catch {
            // The write already succeeded; the list catches up on the next load.
        }
    }, [tenantSlug]);

    const visible = useMemo(() => {
        const states = (state.state ?? []) as string[];
        return view.auditors.filter((r) => {
            if (states.length && !states.includes(r.state)) return false;
            if (!term) return true;
            return [r.name, r.email].some((v) => v != null && v.toLowerCase().includes(term));
        });
    }, [view.auditors, state.state, term]);

    const areaList = useCallback(
        (areas: ExternalAuditorRow['areas']) =>
            areas
                .filter((a) => a.canView)
                .map((a) => (a.canDownload ? t('externalAuditors.areaWithDownload', { area: tAreas(`areas.${a.area}`) }) : tAreas(`areas.${a.area}`)))
                .join(', '),
        [t, tAreas],
    );

    const columns = useMemo(
        () =>
            createColumns<ExternalAuditorRow>([
                {
                    id: 'auditor',
                    header: t('externalAuditors.col.auditor'),
                    accessorFn: (r) => auditorLabel(r),
                    cell: ({ row }) => (
                        <span className="text-sm" data-testid={`external-auditor-${row.original.grantId}`}>
                            {auditorLabel(row.original)}
                            {row.original.name && row.original.email && (
                                <span className="block text-content-muted">{row.original.email}</span>
                            )}
                        </span>
                    ),
                },
                {
                    id: 'state',
                    header: t('externalAuditors.col.state'),
                    accessorKey: 'state',
                    cell: ({ row }) => (
                        <StatusBadge variant={STATE_TONE[row.original.state]}>
                            {t(`externalAuditors.state.${row.original.state}`)}
                        </StatusBadge>
                    ),
                },
                {
                    id: 'areas',
                    header: t('externalAuditors.col.areas'),
                    accessorFn: (r) => areaList(r.areas),
                    cell: ({ row }) => <span className="text-sm text-content-muted">{areaList(row.original.areas) || '—'}</span>,
                },
                {
                    id: 'scope',
                    header: t('externalAuditors.col.scope'),
                    accessorKey: 'scopeMode',
                    cell: ({ row }) => (
                        <span className="text-sm text-content-muted">
                            {row.original.scopeMode === 'CYCLES'
                                ? t('externalAuditors.scopeCycles', { count: row.original.cycles.length })
                                : t('externalAuditors.scope.WORKSPACE')}
                        </span>
                    ),
                },
                {
                    id: 'expiresAt',
                    header: t('externalAuditors.col.expires'),
                    accessorKey: 'expiresAt',
                    cell: ({ row }) => <span className="text-sm text-content-muted">{formatDate(row.original.expiresAt)}</span>,
                },
            ]),
        [t, areaList],
    );

    const open = view.auditors.find((r) => r.grantId === openId) ?? null;
    const template = view.template;

    return (
        <EntityListPage<ExternalAuditorRow>
            header={{
                breadcrumbs: [
                    { label: t('crumb.dashboard'), href: tenantHref('/dashboard') },
                    { label: t('title'), href: tenantHref('/admin') },
                    { label: title },
                ],
                back: { smart: true },
                title: (
                    <>
                        <UserFocus className="mr-2 inline-block h-5 w-5 align-text-bottom" />
                        {title}
                    </>
                ),
                actions: (
                    <Button variant="secondary" icon={<Plus className="h-4 w-4" />} onClick={() => setInviting(true)} id="external-auditor-invite-btn">
                        {t('externalAuditors.invite.button')}
                    </Button>
                ),
            }}
            filters={{
                defs: filterDefs,
                searchId: 'external-auditors-search',
                searchPlaceholder: t('externalAuditors.searchPlaceholder'),
            }}
            banner={
                <div className="space-y-default">
                    {movedFromAuditorsList && (
                        <InlineNotice variant="warning">
                            <span data-testid="external-auditors-moved-notice">{t('externalAuditors.movedNotice')}</span>
                        </InlineNotice>
                    )}
                    <InlineNotice variant="info">{t('externalAuditors.intro')}</InlineNotice>
                    <Card className="space-y-tight" data-testid="external-auditor-template-card">
                        <div className="flex flex-wrap items-start justify-between gap-default">
                            <div className="space-y-tight text-sm">
                                <p className="font-medium">{t('externalAuditors.template.heading')}</p>
                                <p className="text-content-muted" data-testid="external-auditor-template-summary">
                                    {t('externalAuditors.template.summary', {
                                        areas: areaList(template.areas) || '—',
                                        scope: t(`externalAuditors.scope.${template.scopeMode}`),
                                        days: template.expiryDays,
                                    })}
                                </p>
                                {!template.saved && <p className="text-content-muted">{t('externalAuditors.template.notSaved')}</p>}
                            </div>
                            <Button variant="secondary" size="sm" onClick={() => setEditingTemplate(true)} id="external-auditor-template-btn">
                                {t('externalAuditors.template.button')}
                            </Button>
                        </div>
                    </Card>
                </div>
            }
            table={{
                data: visible,
                columns,
                getRowId: (r) => r.grantId,
                onRowClick: (row) => setOpenId(row.original.grantId),
                selectionEnabled: false,
                resourceName: (plural) => (plural ? t('externalAuditors.resourcePlural') : t('externalAuditors.resourceSingular')),
                'data-testid': 'external-auditors-table',
                emptyState: (
                    <EmptyState
                        icon={UserFocus}
                        title={hasActive || term ? t('externalAuditors.emptyMatchingTitle') : t('externalAuditors.emptyTitle')}
                        description={hasActive || term ? t('externalAuditors.emptyMatchingDesc') : t('externalAuditors.emptyDesc')}
                    />
                ),
            }}
        >
            {inviting && now && (
                <InviteModal
                    tenantSlug={tenantSlug}
                    template={template}
                    cycles={view.cycles}
                    now={now}
                    onClose={() => setInviting(false)}
                    onInvited={() => {
                        toast.success(t('externalAuditors.invite.sent'));
                        void reload();
                    }}
                />
            )}
            {editingTemplate && (
                <TemplateSheet
                    tenantSlug={tenantSlug}
                    template={template}
                    onClose={() => setEditingTemplate(false)}
                    onSaved={(saved) => {
                        setView((prev) => ({ ...prev, template: saved }));
                        setEditingTemplate(false);
                        toast.success(t('externalAuditors.template.saved'));
                    }}
                />
            )}
            <GrantSheet
                key={open?.grantId ?? 'none'}
                tenantSlug={tenantSlug}
                row={open}
                cycles={view.cycles}
                now={now}
                onClose={() => setOpenId(null)}
                onChanged={(what) => {
                    toast.success(what === 'revoked' ? t('externalAuditors.revoke.done') : t('externalAuditors.sheet.saved'));
                    if (what === 'revoked') setOpenId(null);
                    void reload();
                }}
            />
        </EntityListPage>
    );
}
