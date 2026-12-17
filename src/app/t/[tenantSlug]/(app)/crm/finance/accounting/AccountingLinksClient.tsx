'use client';

/**
 * Finance's accounting links, the editor (Inflect Business P07.2b). For one
 * connected book and one kind (customers or items) it shows two lists:
 *
 * - **In the book**: a page of the book's customers or items, each with the
 *   record it is linked to, or a record that looks like it for finance to
 *   confirm. Nothing links by itself. A book this deployment cannot reach
 *   says so, never reads as empty.
 * - **Linked**: the connection's effective links, newest first.
 *
 * A link, a replacement and an unlink each go through the one link route,
 * naming the link on screen and one command id per change; the lists read
 * again after each answer. The connection and the kind are in the URL.
 */
import { useCallback, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ChevronLeft, ChevronRight, Link2, Plus, Unlink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { Heading } from '@/components/ui/typography';
import { PageBreadcrumbs } from '@/components/layout/PageBreadcrumbs';
import { BackAffordance } from '@/components/nav/BackAffordance';
import { formatDate } from '@inflect/ui/lib/format-date';
import { apiGet } from '@/lib/api-client';
import { crmSend } from '@/lib/crm/send';
import { newAccountingCommandId, type AccountingLinkKindValue } from '@/lib/crm/accounting/screens';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useCrmHref } from '../../_shared/use-crm-ui';
import {
    bookPagePath,
    linkCommandPath,
    linkListPath,
    unlinkBody,
    type BookConnectionWire,
    type BookPageWire,
    type LinkPage,
    type LinkResultWire,
    type LinkWire,
} from './accounting-links-ui';
import { LinkRecordModal, type LinkRecordStart } from './LinkRecordModal';
import { UnlinkRecordDialog } from './UnlinkRecordDialog';

interface Initial {
    connectionId: string;
    kind: AccountingLinkKindValue;
    book: BookPageWire;
    links: LinkPage;
}

type Notice = { variant: 'success' | 'warning' | 'error'; text: string };
type UnlinkTarget = { linkId: string; localId: string; label: string | null; externalId: string; commandId: string };

/** Keep the connection and the kind in the URL, without a navigation. */
function writeLocation(connectionId: string | null, kind: AccountingLinkKindValue) {
    const url = new URL(window.location.href);
    if (connectionId) url.searchParams.set('connection', connectionId);
    else url.searchParams.delete('connection');
    url.searchParams.set('kind', kind);
    window.history.replaceState(window.history.state, '', url.toString());
}

export function AccountingLinksClient({
    connections,
    initial,
    initialKind,
}: {
    connections: BookConnectionWire[];
    initial: Initial | null;
    initialKind: AccountingLinkKindValue;
}) {
    const t = useTranslations('modules');
    const href = useCrmHref();
    const apiUrl = useTenantApiUrl();
    const [connectionId, setConnectionId] = useState<string | null>(initial?.connectionId ?? connections[0]?.id ?? null);
    const [kind, setKind] = useState<AccountingLinkKindValue>(initialKind);
    const [page, setPage] = useState(1);
    const [notice, setNotice] = useState<Notice | null>(null);
    const [linking, setLinking] = useState<LinkRecordStart | null>(null);
    const [unlinking, setUnlinking] = useState<UnlinkTarget | null>(null);
    const [unlinkOpen, setUnlinkOpen] = useState(false);

    const connection = connections.find((c) => c.id === connectionId) ?? null;
    const fromServer = (connId: string | null, k: AccountingLinkKindValue) => initial !== null && initial.connectionId === connId && initial.kind === k;

    const bookPath = connectionId ? bookPagePath(connectionId, kind, page) : null;
    const book = useTenantSWR<BookPageWire>(bookPath, {
        fallbackData: fromServer(connectionId, kind) && page === 1 ? initial?.book : undefined,
    });
    const linksPath = connectionId ? linkListPath(connectionId, kind) : null;
    const links = useTenantSWR<LinkPage>(linksPath, {
        fallbackData: fromServer(connectionId, kind) ? initial?.links : undefined,
    });
    // Pages of links after the first, kept only for the path they were read with.
    const [more, setMore] = useState<{ path: string; links: LinkWire[]; cursor: string | null } | null>(null);
    const [loadingMore, setLoadingMore] = useState(false);
    const extra = more && more.path === linksPath ? more : null;
    const linkRows = useMemo(() => [...(links.data?.links ?? []), ...(extra?.links ?? [])], [links.data, extra]);
    const linkCursor = extra ? extra.cursor : links.data?.nextCursor ?? null;

    const { mutate: mutateBook } = book;
    const { mutate: mutateLinks } = links;
    const reload = useCallback(() => {
        setMore(null);
        void mutateBook();
        void mutateLinks();
    }, [mutateBook, mutateLinks]);

    const loadMore = useCallback(() => {
        if (!connectionId || !linkCursor || !linksPath) return;
        setLoadingMore(true);
        apiGet<LinkPage>(apiUrl(linkListPath(connectionId, kind, { cursor: linkCursor })))
            .then((next) =>
                setMore((prev) => ({
                    path: linksPath,
                    links: [...(prev?.path === linksPath ? prev.links : []), ...next.links],
                    cursor: next.nextCursor,
                })),
            )
            .catch(() => setNotice({ variant: 'error', text: t('crm.common.loadMoreFailed') }))
            .finally(() => setLoadingMore(false));
    }, [connectionId, linkCursor, linksPath, apiUrl, kind, t]);

    const choose = (nextConnection: string | null, nextKind: AccountingLinkKindValue) => {
        setConnectionId(nextConnection);
        setKind(nextKind);
        setPage(1);
        setMore(null);
        setNotice(null);
        writeLocation(nextConnection, nextKind);
    };

    const connectionOptions: ComboboxOption[] = connections.map((c) => ({ value: c.id, label: c.connectionLabel }));

    async function unlink(target: UnlinkTarget) {
        if (!connectionId) return;
        const result = await crmSend<LinkResultWire>(
            apiUrl(linkCommandPath(connectionId)),
            'POST',
            unlinkBody(kind, target, target.commandId),
            t('crm.finance.accounting.sendFailed'),
        );
        if (result.ok) {
            setNotice({ variant: 'success', text: t('crm.finance.accounting.unlinked', { id: target.externalId }) });
        } else if (result.reason === 'CRM_ACCOUNTING_LINK_CHANGED') {
            setNotice({ variant: 'warning', text: t('crm.finance.accounting.changedMeanwhile') });
        } else {
            setNotice({ variant: 'error', text: result.message });
        }
        setUnlinking(null);
        reload();
    }

    const openUnlink = (target: Omit<UnlinkTarget, 'commandId'>) => {
        setNotice(null);
        setUnlinking({ ...target, commandId: newAccountingCommandId() });
        setUnlinkOpen(true);
    };

    const bookData = book.data ?? null;
    return (
        <div className="space-y-section animate-fadeIn" id="crm-accounting-links-page">
            <div className="space-y-default">
                <PageBreadcrumbs
                    items={[
                        { label: t('crm.nav.home'), href: href('/crm') },
                        { label: t('crm.finance.title'), href: href('/crm/finance') },
                        { label: t('crm.finance.accounting.breadcrumb') },
                    ]}
                />
                <BackAffordance />
                <div className="flex flex-wrap items-start justify-between gap-default">
                    <div className="space-y-tight">
                        <Heading level={1}>{t('crm.finance.accounting.title')}</Heading>
                        <p className="text-sm text-content-muted max-w-2xl">{t('crm.finance.accounting.intro')}</p>
                    </div>
                    {connection && (
                        <Button
                            variant="secondary"
                            icon={<Plus />}
                            onClick={() => {
                                setNotice(null);
                                setLinking({ localId: null, localLabel: null, externalId: '' });
                            }}
                            id="crm-accounting-link-add"
                        >
                            {t('crm.finance.accounting.linkNoun')}
                        </Button>
                    )}
                </div>
            </div>

            {connections.length === 0 ? (
                <EmptyState title={t('crm.finance.accounting.noConnectionTitle')} description={t('crm.finance.accounting.noConnectionDesc')} />
            ) : (
                <>
                    <div className="flex flex-wrap items-end gap-default">
                        {connections.length > 1 && (
                            <div className="w-full md:w-72">
                                <Combobox
                                    hideSearch={connections.length <= 8}
                                    id="crm-accounting-connection"
                                    options={connectionOptions}
                                    selected={connectionOptions.find((o) => o.value === connectionId) ?? null}
                                    setSelected={(o) => o && choose(o.value, kind)}
                                    matchTriggerWidth
                                    buttonProps={{ className: 'w-full' }}
                                    caret
                                />
                            </div>
                        )}
                        <ToggleGroup
                            size="sm"
                            ariaLabel={t('crm.finance.accounting.kindLabel')}
                            selected={kind}
                            selectAction={(value) => choose(connectionId, value === 'ITEM' ? 'ITEM' : 'CUSTOMER')}
                            options={[
                                { value: 'CUSTOMER', id: 'crm-accounting-kind-customer', label: t('crm.finance.accounting.kind.CUSTOMER') },
                                { value: 'ITEM', id: 'crm-accounting-kind-item', label: t('crm.finance.accounting.kind.ITEM') },
                            ]}
                        />
                        {connection && (
                            <span className="text-sm text-content-muted" id="crm-accounting-connection-label">
                                {connection.connectionLabel}
                            </span>
                        )}
                    </div>

                    {notice && (
                        <InlineNotice variant={notice.variant} id="crm-accounting-links-notice">
                            {notice.text}
                        </InlineNotice>
                    )}

                    <section className="space-y-default" aria-labelledby="crm-accounting-book-heading">
                        <Heading level={3} id="crm-accounting-book-heading">
                            {t('crm.finance.accounting.bookHeading')}
                        </Heading>
                        {book.error && !bookData ? (
                            <InlineNotice variant="error" id="crm-accounting-book-error">
                                {t('crm.common.loadFailed')}
                            </InlineNotice>
                        ) : !bookData ? (
                            <p className="text-sm text-content-muted">{t('crm.finance.accounting.loading')}</p>
                        ) : bookData.failure ? (
                            <InlineNotice variant={bookData.failure === 'NOT_REACHABLE' ? 'info' : 'warning'} id="crm-accounting-book-failure">
                                {t(`crm.finance.accounting.bookFailure.${bookData.failure}` as Parameters<typeof t>[0])}
                            </InlineNotice>
                        ) : bookData.records.length === 0 ? (
                            <p className="text-sm text-content-muted" id="crm-accounting-book-empty">
                                {t(`crm.finance.accounting.bookEmpty.${kind}` as Parameters<typeof t>[0])}
                            </p>
                        ) : (
                            <ul className="space-y-tight" id="crm-accounting-book">
                                {bookData.records.map((record) => (
                                    <ShadedRow as="li" key={record.externalId} className="flex flex-wrap items-center gap-compact text-sm">
                                        <span className="min-w-0 flex-1 space-y-tight">
                                            <span className="block font-medium text-content-default">
                                                {record.label ?? t('crm.finance.accounting.noBookName')}
                                            </span>
                                            <span className="block text-content-muted tabular-nums">
                                                {t('crm.finance.accounting.bookId', { id: record.externalId })}
                                                {record.companyNumber ? ` · ${t('crm.finance.accounting.companyNumber', { number: record.companyNumber })}` : ''}
                                                {record.unitLabel ? ` · ${record.unitLabel}` : ''}
                                            </span>
                                        </span>
                                        {record.linked ? (
                                            <>
                                                <StatusBadge variant="success" size="sm">
                                                    {record.linked.localLabel
                                                        ? t('crm.finance.accounting.linkedTo', { name: record.linked.localLabel })
                                                        : t('crm.finance.accounting.linkedHidden')}
                                                </StatusBadge>
                                                <Button
                                                    variant="ghost"
                                                    size="sm"
                                                    icon={<Unlink />}
                                                    onClick={() =>
                                                        openUnlink({
                                                            linkId: record.linked!.linkId,
                                                            localId: record.linked!.localId,
                                                            label: record.linked!.localLabel,
                                                            externalId: record.externalId,
                                                        })
                                                    }
                                                    id={`crm-accounting-book-unlink-${record.externalId}`}
                                                >
                                                    {t('crm.finance.accounting.unlink')}
                                                </Button>
                                            </>
                                        ) : (
                                            <>
                                                {record.suggestion && (
                                                    <span className="text-content-muted">
                                                        {t(`crm.finance.accounting.suggestion.${record.suggestion.basis}` as Parameters<typeof t>[0], {
                                                            name: record.suggestion.localLabel,
                                                        })}
                                                    </span>
                                                )}
                                                <Button
                                                    variant="secondary"
                                                    size="sm"
                                                    icon={<Link2 />}
                                                    onClick={() => {
                                                        setNotice(null);
                                                        setLinking({
                                                            localId: record.suggestion?.localId ?? null,
                                                            localLabel: record.suggestion?.localLabel ?? null,
                                                            externalId: record.externalId,
                                                        });
                                                    }}
                                                    id={`crm-accounting-book-link-${record.externalId}`}
                                                >
                                                    {record.suggestion ? t('crm.finance.accounting.confirmLink') : t('crm.finance.accounting.link')}
                                                </Button>
                                            </>
                                        )}
                                    </ShadedRow>
                                ))}
                            </ul>
                        )}
                        {bookData && !bookData.failure && (bookData.page > 1 || bookData.nextPage) && (
                            <div className="flex flex-wrap items-center gap-compact">
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    icon={<ChevronLeft />}
                                    disabled={bookData.page <= 1}
                                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                                    id="crm-accounting-book-previous"
                                >
                                    {t('crm.finance.accounting.previousPage')}
                                </Button>
                                <span className="text-sm text-content-muted tabular-nums" id="crm-accounting-book-page">
                                    {bookData.lastPage
                                        ? t('crm.finance.accounting.pageOf', { page: bookData.page, last: bookData.lastPage })
                                        : t('crm.finance.accounting.pageAlone', { page: bookData.page })}
                                </span>
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    icon={<ChevronRight />}
                                    disabled={!bookData.nextPage}
                                    onClick={() => bookData.nextPage && setPage(bookData.nextPage)}
                                    id="crm-accounting-book-next"
                                >
                                    {t('crm.finance.accounting.nextPage')}
                                </Button>
                            </div>
                        )}
                    </section>

                    <section className="space-y-default" aria-labelledby="crm-accounting-linked-heading">
                        <Heading level={3} id="crm-accounting-linked-heading">
                            {t('crm.finance.accounting.linkedHeading')}
                        </Heading>
                        {links.error && !links.data ? (
                            <InlineNotice variant="error" id="crm-accounting-linked-error">
                                {t('crm.common.loadFailed')}
                            </InlineNotice>
                        ) : linkRows.length === 0 ? (
                            <p className="text-sm text-content-muted" id="crm-accounting-linked-empty">
                                {t(`crm.finance.accounting.noLinks.${kind}` as Parameters<typeof t>[0])}
                            </p>
                        ) : (
                            <ul className="space-y-tight" id="crm-accounting-linked">
                                {linkRows.map((link) => (
                                    <ShadedRow as="li" key={link.id} className="flex flex-wrap items-center gap-compact text-sm">
                                        <span className="min-w-0 flex-1 space-y-tight">
                                            <span className="block font-medium text-content-default">
                                                {link.localLabel ?? t('crm.finance.accounting.hiddenRecord')}
                                            </span>
                                            <span className="block text-content-muted tabular-nums">
                                                {t('crm.finance.accounting.bookId', { id: link.externalId })}
                                                {' · '}
                                                {t('crm.finance.accounting.linkedOn', { when: formatDate(link.linkedAt) })}
                                            </span>
                                        </span>
                                        <StatusBadge variant={link.linkBasis === 'PROVIDER_CHECKED' ? 'success' : 'warning'} size="sm">
                                            {t(`crm.finance.accounting.basis.${link.linkBasis}` as Parameters<typeof t>[0])}
                                        </StatusBadge>
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            icon={<Link2 />}
                                            onClick={() => {
                                                setNotice(null);
                                                setLinking({ localId: link.localId, localLabel: link.localLabel, externalId: '' });
                                            }}
                                            id={`crm-accounting-linked-replace-${link.id}`}
                                        >
                                            {t('crm.finance.accounting.replace')}
                                        </Button>
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            icon={<Unlink />}
                                            onClick={() =>
                                                openUnlink({ linkId: link.id, localId: link.localId, label: link.localLabel, externalId: link.externalId })
                                            }
                                            id={`crm-accounting-linked-unlink-${link.id}`}
                                        >
                                            {t('crm.finance.accounting.unlink')}
                                        </Button>
                                    </ShadedRow>
                                ))}
                            </ul>
                        )}
                        {linkCursor && (
                            <Button variant="secondary" size="sm" onClick={loadMore} disabled={loadingMore} loading={loadingMore} id="crm-accounting-linked-more">
                                {t('crm.common.loadMore')}
                            </Button>
                        )}
                    </section>
                </>
            )}

            {connectionId && linking && (
                <LinkRecordModal
                    connectionId={connectionId}
                    kind={kind}
                    start={linking}
                    onClose={() => setLinking(null)}
                    onDone={(result) => {
                        setLinking(null);
                        setNotice({
                            variant: 'success',
                            text:
                                result.outcome === 'UNCHANGED'
                                    ? t('crm.finance.accounting.unchanged')
                                    : t('crm.finance.accounting.linked', { id: result.link?.externalId ?? '' }),
                        });
                        reload();
                    }}
                />
            )}
            <UnlinkRecordDialog
                open={unlinkOpen}
                setOpen={setUnlinkOpen}
                name={unlinking?.label ?? null}
                externalId={unlinking?.externalId ?? ''}
                onConfirm={() => {
                    if (unlinking) void unlink(unlinking);
                }}
            />
        </div>
    );
}
