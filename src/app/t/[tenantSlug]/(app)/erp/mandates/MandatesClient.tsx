'use client';

/**
 * The register of who may file with НАП (Inflect Business P31): a line per
 * service and mandate, and a line that says so for a service nobody may file
 * now. Opening a line gives the actions the set-up step offers, through the
 * same dialogs. Nothing here reaches НАП, and no password, PIN or signature
 * is ever asked for.
 */
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { formatDate } from '@inflect/ui/lib/format-date';
import { Plus, ShieldCheck } from '@inflect/ui/components/ui/icons/glyphs';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { MANDATE_VARIANT, mandateRowKey, mandateRows, MANDATES_READ_MAX, servicesWithoutMandate, type MandateRow } from '@/lib/erp/mandates-ui';
import { NAP_PORTAL_URL } from '@/lib/erp/nap-links-ui';
import { NAP_AUTHORITIES_PATH, type SetupAuthority } from '@/lib/erp/setup-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { AuthorityRows, type AuthorityAct } from '../books/AuthorityRows';
import { NapActivateModal } from '../books/NapActivateModal';
import { NapCheckModal } from '../books/NapCheckModal';
import { NapRequestModal } from '../books/NapRequestModal';
import { NapRevokeModal } from '../books/NapRevokeModal';
import { RecordSheet, SheetSection } from '../_shared/RecordSheet';
import { useErpT } from '../_shared/use-erp-ui';
import { buildErpMandateFilters, ERP_MANDATE_FILTER_KEYS } from './filter-defs';

interface Props {
    books: Array<{ id: string; code: string; entityLabel: string; taxpayerId: string; archived: boolean }>;
    initialBookId: string | null;
    today: string;
    serverFilters: Record<string, string>;
    authorities: SetupAuthority[];
    /** The person may record, confirm and end mandates. */
    canFile: boolean;
}

export function MandatesClient(props: Props) {
    const t = useErpT();
    const tGroup = useTranslations('common.filterGroups');
    const { books, serverFilters } = props;
    const defs = useMemo(() => buildErpMandateFilters(t, (k) => tGroup(k as Parameters<typeof tGroup>[0]), books), [t, tGroup, books]);
    const filterCtx = useFilterContext(defs, [...ERP_MANDATE_FILTER_KEYS], { serverFilters });
    return (
        <FilterProvider value={filterCtx}>
            <MandatesInner {...props} defs={defs} />
        </FilterProvider>
    );
}

function MandatesInner({ books, initialBookId, today, authorities: initial, canFile, defs }: Props & { defs: ReturnType<typeof buildErpMandateFilters> }) {
    const t = useErpT();
    const toast = useToast();
    const { state } = useFilters();
    const [view, setView] = useState<'now' | 'all'>('now');
    const [openId, setOpenId] = useState<string | null>(null);
    const [requesting, setRequesting] = useState(false);
    const [act, setAct] = useState<{ kind: AuthorityAct; authority: SetupAuthority } | null>(null);
    const read = useTenantSWR<{ items: SetupAuthority[] }>(NAP_AUTHORITIES_PATH, { fallbackData: { items: initial } });
    const refresh = () => void read.mutate();

    const book = books.find((b) => b.id === (state.book?.[0] ?? initialBookId)) ?? null;
    const taxpayerId = book?.taxpayerId ?? null;
    const service = state.service?.[0];
    const standing = state.standing?.[0];
    const items = read.data?.items ?? null;
    // A full read may have been cut, and then nothing may be concluded about who is missing.
    const cut = (items?.length ?? 0) >= MANDATES_READ_MAX;
    const rows = useMemo(
        () =>
            items && taxpayerId
                ? mandateRows(items, taxpayerId, view === 'all' || standing === 'REVOKED' || standing === 'EXPIRED' ? 'all' : 'now').filter(
                      (r) => (!service || r.service === service) && (!standing || r.standing === standing) && !(cut && r.standing === 'NONE'),
                  )
                : [],
        [items, taxpayerId, view, service, standing, cut],
    );
    const missing = items && taxpayerId && !cut ? servicesWithoutMandate(items, taxpayerId) : [];
    const opened = items?.find((a) => a.id === openId) ?? null;
    const mayWrite = canFile && book !== null && !book.archived;

    const columns = useMemo(
        () =>
            createColumns<MandateRow>([
                {
                    id: 'service',
                    header: t('erp.mandates.col.service'),
                    accessorFn: (r) => r.service,
                    cell: ({ row: { original: r } }) => <span className="font-medium text-content-emphasis">{t(`erp.setup.napService.${r.service}`)}</span>,
                },
                {
                    id: 'who',
                    header: t('erp.mandates.col.who'),
                    accessorFn: (r) => r.authority?.representativeRef ?? '',
                    cell: ({ row: { original: r } }) =>
                        r.authority ? <span className="break-words text-content-default">{r.authority.representativeRef}</span> : <span className="text-content-muted">{t('erp.mandates.nobody')}</span>,
                },
                {
                    id: 'credential',
                    header: t('erp.mandates.col.credential'),
                    accessorFn: (r) => r.authority?.credentialKind ?? '',
                    cell: ({ row: { original: r } }) => (
                        <span className="text-content-muted">{r.authority ? t(`erp.setup.napCredential.${r.authority.credentialKind ?? 'unknown'}`) : '—'}</span>
                    ),
                },
                {
                    id: 'span',
                    header: t('erp.mandates.col.span'),
                    accessorFn: (r) => r.authority?.validTo ?? '',
                    cell: ({ row: { original: r } }) => (
                        <span className="whitespace-nowrap text-content-muted">
                            {r.authority ? t('erp.setup.authority.span', { from: formatDate(r.authority.validFrom), to: formatDate(r.authority.validTo) }) : '—'}
                        </span>
                    ),
                },
                {
                    id: 'standing',
                    header: t('erp.mandates.col.standing'),
                    accessorFn: (r) => r.standing,
                    cell: ({ row: { original: r } }) => <StatusBadge variant={MANDATE_VARIANT[r.standing]}>{t(`erp.mandates.standing.${r.standing}`)}</StatusBadge>,
                },
            ]),
        [t],
    );

    const done = (message: string) => {
        setAct(null);
        toast.success(message);
        refresh();
    };
    // The record moved: the person looks again before changing it.
    const stale = () => {
        setAct(null);
        toast.error(t('erp.setup.refusal.ERP_STALE_VERSION'));
        refresh();
    };
    const banner = read.error ? (
        <InlineNotice variant="error" id="erp-mandates-notice">{t('erp.mandates.loadFailed')}</InlineNotice>
    ) : book ? (
        <div className="space-y-compact">
            {missing.length > 0 && (
                <InlineNotice variant="warning" id="erp-mandates-missing" title={t('erp.mandates.missingTitle')}>
                    {missing.map((s) => t(`erp.setup.napService.${s}`)).join(', ')}
                </InlineNotice>
            )}
            {cut && <InlineNotice variant="warning" id="erp-mandates-cut">{t('erp.mandates.cut', { count: MANDATES_READ_MAX })}</InlineNotice>}
            <InlineNotice variant="info" id="erp-mandates-help" title={t('erp.mandates.help.title')}>
                <p>
                    {t('erp.mandates.help.portal')}{' '}
                    <a className="underline" href={NAP_PORTAL_URL} target="_blank" rel="noopener noreferrer">{t('erp.mandates.help.link')}</a>
                </p>
                <p>{t('erp.mandates.help.credentials')}</p>
                <p>{t('erp.mandates.help.secrets')}</p>
            </InlineNotice>
        </div>
    ) : undefined;
    const empty = !book
        ? { title: t('erp.filings.noBooks'), description: t('erp.filings.noBooksDesc') }
        : { title: t('erp.mandates.emptyTitle'), description: t('erp.mandates.emptyDesc') };

    return (
        <EntityListPage<MandateRow>
            header={{
                title: t('erp.mandates.title'),
                description: t('erp.mandates.description'),
                actions: mayWrite ? (
                    <Button variant="primary" icon={<Plus />} id="erp-mandates-request" onClick={() => setRequesting(true)}>
                        {t('erp.mandates.request')}
                    </Button>
                ) : undefined,
            }}
            banner={banner}
            filters={{
                defs,
                toolbarActions: (
                    <ToggleGroup
                        ariaLabel={t('erp.mandates.view.label')}
                        options={(['now', 'all'] as const).map((value) => ({ value, label: t(`erp.mandates.view.${value}`), id: `erp-mandates-view-${value}` }))}
                        selected={view}
                        selectAction={(next) => setView(next === 'all' ? 'all' : 'now')}
                    />
                ),
            }}
            table={{
                data: rows,
                columns,
                loading: items === null && !read.error,
                getRowId: mandateRowKey,
                selectionEnabled: false,
                onRowClick: ({ original }) => {
                    if (original.authority) setOpenId(original.authority.id);
                    else if (mayWrite) setRequesting(true);
                },
                'data-testid': 'erp-mandates-table',
                resourceName: (plural) => t(plural ? 'erp.mandates.resourcePlural' : 'erp.mandates.resourceSingular'),
                emptyState: <EmptyState icon={ShieldCheck} title={empty.title} description={empty.description} />,
            }}
        >
            {opened && (
                <RecordSheet
                    id="erp-mandate-sheet"
                    title={opened.representativeRef}
                    description={t('erp.mandates.sheetDescription')}
                    failed={false}
                    ready
                    onClose={() => setOpenId(null)}
                >
                    <SheetSection id="erp-mandate-record" title={t('erp.mandates.title')}>
                        <AuthorityRows authorities={[opened]} canFile={mayWrite && opened.state !== 'REVOKED'} mainId={null} onAct={(kind, authority) => setAct({ kind, authority })} />
                    </SheetSection>
                </RecordSheet>
            )}
            {requesting && book && <NapRequestModal taxpayerId={book.taxpayerId} today={today} onClose={() => setRequesting(false)} onSaved={refresh} />}
            {act?.kind === 'activate' && <NapActivateModal authority={act.authority} onClose={() => setAct(null)} onDone={done} onStale={stale} />}
            {act?.kind === 'check' && <NapCheckModal authority={act.authority} onClose={() => setAct(null)} onDone={done} />}
            {act?.kind === 'revoke' && <NapRevokeModal authority={act.authority} onClose={() => setAct(null)} onDone={done} onStale={stale} />}
        </EntityListPage>
    );
}
