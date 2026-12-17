'use client';

/**
 * CRM's inbox (Inflect Business P08.2b): the conversations read from the
 * team mailboxes the reader is on.
 *
 *   View     the shared inbox (open), mine, unassigned, private review (a
 *            reviewer's only), closed, or all: the page's segmented view,
 *            one of them always shown
 *   Mailbox  every mailbox the reader is on, or one: the toolbar's filter
 *            (`filter-defs.ts`)
 *
 * The view, the mailbox and the open conversation (`thread=<id>`) live in the
 * URL. Every change to a conversation is one of its commands, sent with the
 * version on screen; after each one the list and the sheet read again, so a
 * conversation closed here leaves the inbox at once.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { FilterToolbar } from '@/components/filters/FilterToolbar';
import { ListPageShell } from '@/components/layout/ListPageShell';
import { PageHeader } from '@/components/layout/PageHeader';
import { EmptyState } from '@/components/ui/empty-state';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns, DataTable, useColumnsDropdown } from '@/components/ui/table';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { Msgs } from '@inflect/ui/components/ui/icons/glyphs';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import type { CrmPage } from '../_shared/crm-ui';
import { useCrmT, useMemberName } from '../_shared/use-crm-ui';
import { useCrmList } from '../_shared/use-crm-list';
import { LoadMoreFooter } from '../_shared/LoadMoreFooter';
import { buildCrmInboxFilters, CRM_INBOX_FILTER_KEYS } from './filter-defs';
import {
    inboxConnectionOf,
    inboxListPath,
    inboxViewOf,
    inboxViewsFor,
    MAIL_THREAD_STATUS_VARIANT,
    type CrmMailThreadRow,
    type InboxListQuery,
    type InboxView,
} from './inbox-ui';
import { ThreadSheet } from './ThreadSheet';
import { useThreadCommands } from './use-thread-commands';

type InboxLocation = { view: InboxView; thread: string | null };

interface Props {
    initial: CrmPage<CrmMailThreadRow>;
    /** The API path the server read `initial` with. */
    initialPath: string;
    /** The view and the open conversation the URL named when the server rendered. */
    initialLocation: InboxLocation;
    /** The toolbar filter the URL named (`mailbox`), absent for every mailbox. */
    initialFilters: Record<string, string>;
    /** The mailboxes the reader is on, by label. */
    mailboxes: ReadonlyArray<{ id: string; label: string; revoked: boolean }>;
    /** Reviews private mail (`crm.mail_review`): is offered the review view. */
    reviewer: boolean;
}

const RECORD_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** What the URL says about the view and the open conversation. */
function readLocation(reviewer: boolean): InboxLocation {
    const params = new URLSearchParams(window.location.search);
    const thread = params.get('thread');
    return { view: inboxViewOf(params.get('view'), reviewer), thread: thread && RECORD_ID.test(thread) ? thread : null };
}

/** Writes them back, leaving the toolbar filter's own parameter to the filter. The shared inbox and no conversation leave the URL bare. */
function writeLocation(next: InboxLocation): void {
    const url = new URL(window.location.href);
    if (next.view !== 'inbox') url.searchParams.set('view', next.view);
    else url.searchParams.delete('view');
    if (next.thread) url.searchParams.set('thread', next.thread);
    else url.searchParams.delete('thread');
    window.history.replaceState(window.history.state, '', url.toString());
}

/** One filter definition for the provider and the toolbar, so the two cannot drift. */
function useFilterDefs(mailboxes: Props['mailboxes']) {
    const t = useCrmT();
    const tGroup = useTranslations('common.filterGroups');
    return useMemo(() => buildCrmInboxFilters(t, (k) => tGroup(k as Parameters<typeof tGroup>[0]), mailboxes), [t, tGroup, mailboxes]);
}

export function InboxClient(props: Props) {
    const filters = useFilterDefs(props.mailboxes);
    const filterCtx = useFilterContext(filters, [...CRM_INBOX_FILTER_KEYS], { serverFilters: props.initialFilters });
    return (
        <FilterProvider value={filterCtx}>
            <InboxInner {...props} filterDefs={filters} />
        </FilterProvider>
    );
}

function InboxInner({ initial, initialPath, initialLocation, reviewer, filterDefs }: Props & { filterDefs: ReturnType<typeof useFilterDefs> }) {
    const t = useCrmT();
    const memberName = useMemberName(t('crm.common.unknownMember'));
    const { state } = useFilters();

    const [location, setLocation] = useState<InboxLocation>(initialLocation);
    const [refreshToken, setRefreshToken] = useState(0);

    useEffect(() => {
        const sync = () => setLocation(readLocation(reviewer));
        window.addEventListener('popstate', sync);
        return () => window.removeEventListener('popstate', sync);
    }, [reviewer]);
    const go = useCallback((next: InboxLocation) => {
        writeLocation(next);
        setLocation(next);
    }, []);

    const query: InboxListQuery = useMemo(
        () => ({ view: location.view, connectionId: inboxConnectionOf(state.mailbox?.[0]) }),
        [location.view, state.mailbox],
    );
    const path = inboxListPath(query);
    const pageAfter = useCallback((cursor: string) => inboxListPath(query, cursor), [query]);
    const list = useCrmList<CrmMailThreadRow>(path, pageAfter, { path: initialPath, page: initial });

    const { reload } = list;
    const onSettled = useCallback(() => {
        reload();
        setRefreshToken((n) => n + 1);
    }, [reload]);
    const commands = useThreadCommands({ onSettled });

    const { setColumnVisibility, columnVisibility, orderColumns, dropdown: columnsDropdown } = useColumnsDropdown({
        storageKey: 'inflect:col-vis:crm-inbox',
        columns: [
            { id: 'subject', label: t('crm.inbox.colSubject'), alwaysVisible: true },
            { id: 'status', label: t('crm.inbox.colStatus') },
            { id: 'customer', label: t('crm.inbox.colCustomer') },
            { id: 'assignee', label: t('crm.inbox.colAssignee') },
            { id: 'last', label: t('crm.inbox.colLast') },
        ],
    });

    const columns = useMemo(
        () =>
            orderColumns(createColumns<CrmMailThreadRow>([
                {
                    id: 'subject',
                    header: t('crm.inbox.colSubject'),
                    accessorFn: (r) => r.subject ?? '',
                    cell: ({ row }) => (
                        <span className="flex flex-col">
                            <span className="font-medium text-content-default">{row.original.subject ?? t('crm.inbox.noSubject')}</span>
                            <span className="text-xs text-content-muted">
                                {t('crm.inbox.messageCount', { count: row.original.messageCount, mailbox: row.original.connectionLabel })}
                            </span>
                        </span>
                    ),
                },
                {
                    id: 'status',
                    header: t('crm.inbox.colStatus'),
                    accessorFn: (r) => `${r.visibility}:${r.status}`,
                    cell: ({ row }) => (
                        <span className="flex flex-wrap items-center gap-tight">
                            <StatusBadge variant={MAIL_THREAD_STATUS_VARIANT[row.original.status]} size="sm">
                                {t(`crm.inbox.status.${row.original.status}`)}
                            </StatusBadge>
                            {row.original.visibility === 'PRIVATE' && (
                                <StatusBadge variant="warning" size="sm">
                                    {t('crm.inbox.privateBadge')}
                                </StatusBadge>
                            )}
                        </span>
                    ),
                },
                {
                    id: 'customer',
                    header: t('crm.inbox.colCustomer'),
                    accessorFn: (r) => r.account?.name ?? r.person?.name ?? '',
                    cell: ({ row }) => {
                        const r = row.original;
                        const names = [r.account?.name, r.person?.name].filter((v): v is string => Boolean(v));
                        if (names.length > 0) return <span>{names.join(' · ')}</span>;
                        return <span className="text-content-muted">{r.linkedOutOfSight ? t('crm.inbox.linkedOutOfSight') : t('crm.inbox.notLinked')}</span>;
                    },
                },
                {
                    id: 'assignee',
                    header: t('crm.inbox.colAssignee'),
                    accessorFn: (r) => r.assigneeUserId ?? '',
                    cell: ({ row }) => <span className="text-content-muted">{memberName(row.original.assigneeUserId) ?? t('crm.inbox.unassigned')}</span>,
                },
                {
                    id: 'last',
                    header: t('crm.inbox.colLast'),
                    accessorFn: (r) => r.lastMessageAt,
                    cell: ({ row }) => <span className="text-content-muted">{formatDateTime(row.original.lastMessageAt)}</span>,
                },
            ])),
        [t, memberName, orderColumns],
    );

    const emptyState = <EmptyState icon={Msgs} title={t(`crm.inbox.empty.${query.view}.title`)} description={t(`crm.inbox.empty.${query.view}.desc`)} />;

    return (
        <ListPageShell>
            <ListPageShell.Header>
                <PageHeader title={t('crm.inbox.title')} description={t('crm.inbox.description')} data-testid="entity-list-header" />
            </ListPageShell.Header>

            <ListPageShell.Filters className="space-y-default">
                <ToggleGroup
                    size="sm"
                    ariaLabel={t('crm.inbox.view.label')}
                    selected={location.view}
                    selectAction={(value) => go({ ...location, view: inboxViewOf(value, reviewer) })}
                    options={inboxViewsFor(reviewer).map((value) => ({ value, id: `crm-inbox-view-${value}`, label: t(`crm.inbox.view.${value}`) }))}
                />
                <FilterToolbar filters={filterDefs} actions={columnsDropdown} />
                {list.failed && (
                    <InlineNotice variant="error" id="crm-inbox-error">
                        {t('crm.common.loadFailed')}
                    </InlineNotice>
                )}
            </ListPageShell.Filters>

            <ListPageShell.Body>
                <div className="md:flex md:min-h-0 md:flex-1 md:flex-col">
                    <DataTable<CrmMailThreadRow>
                        fillBody
                        data={list.rows}
                        columns={columns}
                        getRowId={(r) => r.id}
                        onRowClick={(row) => go({ ...location, thread: row.original.id })}
                        selectionEnabled={false}
                        columnVisibility={columnVisibility}
                        onColumnVisibilityChange={setColumnVisibility}
                        data-testid="crm-inbox-table"
                        resourceName={(plural) => (plural ? t('crm.inbox.resourcePlural') : t('crm.inbox.resourceSingular'))}
                        emptyState={emptyState}
                    />
                    <LoadMoreFooter list={list} id="crm-inbox-more" />
                </div>
            </ListPageShell.Body>

            {location.thread && (
                <ThreadSheet
                    threadId={location.thread}
                    refreshToken={refreshToken}
                    memberName={memberName}
                    commands={commands}
                    onSettled={onSettled}
                    onClose={() => go({ ...location, thread: null })}
                />
            )}
        </ListPageShell>
    );
}
