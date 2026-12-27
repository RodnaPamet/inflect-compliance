'use client';

/**
 * P1 — synced-identity roster. Gives ConnectedIdentityAccount a browse surface
 * (like Personnel / Devices) so a directory sync (Okta, Google Workspace,
 * Microsoft Entra ID, Active Directory) produces something visible, and a
 * CONNECTED_APP access review can be pre-checked instead of throwing "zero
 * subjects" on empty.
 *
 * PROTECT AND RELEASE ARE OFFERED ONLY WHERE THE SERVER TAKES THEM (#4872).
 * The protection route is `admin.tenant_lifecycle` — Owner-only — and the page
 * rendered both buttons for everyone who could open it, so an Admin typed a
 * reason, clicked Protect and was refused. The buttons now ask the route's own
 * gate (`useOffersAdminApiWrite`), and a viewer without it is told who can.
 *
 * THE SEARCH ON THIS PAGE IS SERVER-SIDE, and that is the point (#2418). The
 * roster is capped at IDENTITY_ROSTER_PAGE_SIZE with no cursor, so a filter
 * applied to the rows already delivered could only ever hide some of them —
 * it could not reach the ones the cap cut off. The toolbar's search term and
 * provider facet are therefore query parameters on the roster GET, and every
 * change refetches. That is what makes any account reachable by naming it,
 * which is what this page has to be able to promise: it is where an operator
 * decides which accounts must never be offboarded automatically.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { useTenantApiUrl, useTenantHref } from '@/lib/tenant-context-provider';
import { DataTable, createColumns } from '@/components/ui/table';
import { Tooltip } from '@/components/ui/tooltip';
import { StatusBadge } from '@/components/ui/status-badge';
import { Card } from '@/components/ui/card';
import { Heading } from '@/components/ui/typography';
import { PageBreadcrumbs } from '@/components/layout/PageBreadcrumbs';
import { BackAffordance } from '@/components/nav/BackAffordance';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { FormField } from '@/components/ui/form-field';
import { Textarea } from '@/components/ui/textarea';
import { useToastWithUndo } from '@/components/ui/hooks';
import { takeBackRemoval } from '@/components/ui/hooks/use-toast-with-undo';
import { useWithoutHeld } from '@/lib/hooks/pending-removals';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { FilterToolbar } from '@/components/filters/FilterToolbar';
import { buildIdentityAccountFilters, IDENTITY_ACCOUNT_FILTER_KEYS } from './filter-defs';
import { IDENTITY_ROSTER_PAGE_SIZE } from '@/lib/identity-roster';
import { useOffersAdminApiWrite } from '@/lib/auth/use-offers-admin-api-write';
import { apiRefusalMessage } from '@/lib/api-error';

interface AccountRow {
    id: string;
    provider: string;
    /**
     * WHICH directory connection observed this account.
     *
     * Not decoration. Two connections for one provider is a supported
     * configuration, and the account key is
     * (tenantId, connectionId, externalUserId) — so one human can hold two
     * rows here that agree on provider, email and display name and disagree
     * on `isProtected`, because protection is per row. Without this the two
     * render identically and "protect this account" is a click an operator
     * cannot verify.
     */
    connectionId: string;
    /** The operator-legible half of `connectionId`, which is a cuid. */
    connectionName: string | null;
    email: string | null;
    displayName: string | null;
    status: string;
    isAdmin: boolean;
    mfaEnrolled: boolean;
    lastActiveAt: string | null;
    syncedAt: string | null;
    isProtected: boolean;
    isSelfAccount: boolean;
    protectionReason: string | null;
    /** Live, from the link relation — authoritative. */
    linked: boolean;
    /** From the LAST reconcile, and only when still unlinked. May be absent. */
    unlinkedReason: string | null;
    /**
     * What WE last did to this account, and whether the mirror has caught up (#2480).
     *
     * `status` above is what the DIRECTORY said at `syncedAt`. The sync runs at
     * 03:00 and the leaver pass at 05:00, so a disable always lands two hours
     * AFTER the observation that could have seen it — leaving the row reading
     * ACTIVE until the next 03:00, roughly 22 hours. This page's own subtitle
     * invites an access review from this data, so for that window the review
     * concluded the opposite of the truth.
     *
     * `writeNewerThanSync` is computed server-side rather than by comparing
     * `lastWriteAt` to `syncedAt` here: both are wire strings, the comparison is
     * the whole point of the fix, and two places deciding it is how they drift.
     */
    lastWriteAction: string | null;
    lastWriteOutcome: string | null;
    lastWriteAt: string | null;
    writeNewerThanSync: boolean;
}

/**
 * The badge a row earns when we have acted since the directory was last read.
 *
 * Returns null — meaning "render the mirror's status, unchanged" — unless there
 * is a settled write the sync has not yet re-observed. Once the next sync lands,
 * `status` is authoritative again and this goes quiet on its own.
 *
 * ONLY `DISABLE_ACCOUNT` IS TREATED AS NEWS, and every outcome is spelled out
 * rather than defaulted. `APPLIED` is the common case; `INDETERMINATE` is the
 * most valuable of them, because nobody knows whether that write landed and the
 * mirror cannot tell you. `FAILED` deliberately yields null: it is a positive
 * claim that the directory is UNCHANGED, so the mirror's own status is correct
 * and flagging it would invent a discrepancy. `REVERTED` likewise — the account
 * was put back, which is what `status` already says.
 */
function writeSignal(row: AccountRow): { label: string; tip: string } | null {
    if (!row.writeNewerThanSync || row.lastWriteAction !== 'DISABLE_ACCOUNT') return null;
    switch (row.lastWriteOutcome) {
        case 'APPLIED':
            return { label: 'disableApplied', tip: 'disableAppliedTip' };
        case 'INDETERMINATE':
            return { label: 'disableUnconfirmed', tip: 'disableUnconfirmedTip' };
        default:
            return null;
    }
}

const STATUSES = ['ACTIVE', 'SUSPENDED', 'DEPROVISIONED'] as const;
const UNLINKED_REASONS = ['NO_EMPLOYEE', 'AMBIGUOUS_EMPLOYEE', 'LINKED_ELSEWHERE'] as const;
const PROVIDERS = ['okta', 'google-workspace', 'entra-id', 'active-directory'] as const;

function known<T extends string>(list: readonly T[], value: string | null): value is T {
    return value !== null && (list as readonly string[]).includes(value);
}

/** What the undo toast of a release is about, for a person who protects the account again meanwhile. */
const releaseOf = (accountId: string) => `identity-account-release:${accountId}`;

export default function IdentityAccountsPage() {
    // The toolbar's state IS this page's server query — see the docblock at the
    // top of the file — so it has to live above the component that fetches.
    const filterCtx = useFilterContext([], IDENTITY_ACCOUNT_FILTER_KEYS, {});
    return (
        <FilterProvider value={filterCtx}>
            <IdentityAccountsContent />
        </FilterProvider>
    );
}

function IdentityAccountsContent() {
    const t = useTranslations('admin');
    const tGroup = useTranslations('common.filterGroups');
    const apiUrl = useTenantApiUrl();
    const tenantHref = useTenantHref();
    const triggerUndoToast = useToastWithUndo();
    const { state, search, hasActive } = useFilters();
    const listUrl = apiUrl('/admin/integrations/identity-accounts');
    const [read, setRead] = useState<AccountRow[]>([]);
    const rows = useWithoutHeld(listUrl, read);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(false);
    // The account awaiting a reason. Protecting REQUIRES one — the usecase
    // refuses without it — because the value of this list a year from now is
    // that every entry says why it is there.
    const [protecting, setProtecting] = useState<AccountRow | null>(null);
    const [reason, setReason] = useState('');
    const [saving, setSaving] = useState(false);
    // The SERVER's sentence when it gives one (#4872): a fixed "couldn't
    // change protection" read the same for a refusal, a missing account and a
    // validation error.
    const [saveError, setSaveError] = useState<string | null>(null);
    // The RELEASE path's own error surface. `saveError` above is rendered
    // inside Modal.Body, which only mounts while `protecting` is non-null — so
    // a failed release (the 403 an ADMIN gets on this very page, or a dropped
    // connection) had nowhere at all to show, and the account stayed protected
    // while the operator was told nothing. An undo toast that reports nothing
    // when the PATCH fails would be a worse lie than no toast.
    const [releaseError, setReleaseError] = useState<string | null>(null);
    // The protection route's own gate — Owner-only (`admin.tenant_lifecycle`).
    const canProtect = useOffersAdminApiWrite({ key: 'admin.tenant_lifecycle' });

    const providerLabel = (provider: string): string =>
        known(PROVIDERS, provider) ? t(`identityAccounts.providerLabels.${provider}`) : provider;
    const statusLabel = (status: string): string =>
        known(STATUSES, status) ? t(`identityAccounts.statusLabels.${status}`) : status;
    // What the operator reads when a protect or release is refused: what did
    // not happen, then why. The route's one 403 is its Owner-only key, so that
    // is named; anything else is the server's own sentence.
    const refusal = useCallback(
        async (res: Response, what: string): Promise<string> => {
            if (res.status === 403) return `${what} ${t('identityAccounts.protectOwnerOnly')}`;
            const body = await res.json().catch(() => null);
            const why = apiRefusalMessage(body, '');
            return why ? `${what} ${why}` : what;
        },
        [t],
    );

    // The adapter idiom every filter-defs consumer uses: `useTranslations`
    // returns a Translator whose key + values types are narrowed to the
    // namespace, and `buildIdentityAccountFilters` takes the widened resolver
    // shape that keeps filter-defs.ts free of next-intl types.
    const filters = useMemo(
        () =>
            buildIdentityAccountFilters(
                (k, v) => t(k as Parameters<typeof t>[0], v as Parameters<typeof t>[1]),
                (k) => tGroup(k as Parameters<typeof tGroup>[0]),
            ),
        [t, tGroup],
    );
    // Single-valued: the route's `provider` parameter takes one provider, and
    // the filter def is declared `multiple: false` to match.
    const provider = state.provider?.[0];
    const query = useMemo(() => {
        const params = new URLSearchParams();
        const q = search.trim();
        if (q) params.set('q', q);
        if (provider) params.set('provider', provider);
        const qs = params.toString();
        return qs ? `?${qs}` : '';
    }, [search, provider]);

    // THE ROSTER IS CAPPED, AND UNTIL #2412 IT DID NOT SAY SO.
    //
    // `listConnectedAccounts` takes IDENTITY_ROSTER_PAGE_SIZE rows — a hard
    // cap, not a cursor page: there is no next link and the response carries
    // no `truncated` flag (deliberately; the access-review page consumes this
    // body through a reader that fails open on an unrecognised shape). So the
    // only evidence available here is the one the access-reviews directory
    // gate already uses against the same constant: a full page might have been
    // cut. `>=` rather than the gate's `<` because this side is asserting the
    // hazard rather than standing down from it — a response somehow longer
    // than the cap is still a list this page cannot promise is whole.
    //
    // It matters on THIS page above all others, because this is where an
    // operator decides which accounts must never be offboarded: an account
    // past the cap cannot be protected from here, and it is indistinguishable
    // from one that does not exist.
    //
    // The cap still fires under a search — it applies to the MATCHES — but it
    // now means "narrow further", not "this account is out of reach". The
    // notice says so.
    const truncated = rows.length >= IDENTITY_ROSTER_PAGE_SIZE;

    // Show the connection column ONLY when the provider badge cannot already
    // tell two rows apart — i.e. when some provider has more than one
    // connection in this roster. One connection per provider is the normal
    // configuration, and a column repeating one name down every row is the
    // kind of noise this page's density rules exist to refuse.
    const showConnection = useMemo(() => {
        const byProvider = new Map<string, Set<string>>();
        for (const r of rows) {
            const seen = byProvider.get(r.provider) ?? new Set<string>();
            seen.add(r.connectionId);
            byProvider.set(r.provider, seen);
        }
        return [...byProvider.values()].some((s) => s.size > 1);
    }, [rows]);

    // Monotonic request id. The toolbar commits a new search on a 250ms
    // debounce, so two roster fetches can be in flight at once and the DB is
    // free to answer them out of order. Rendering a stale answer under the
    // current search box would be the page telling the operator that THESE are
    // the accounts matching what they typed — on a page whose whole job is
    // "this account exists / does not", that is the one lie worth code.
    const requestSeq = useRef(0);

    const load = useCallback(async () => {
        const seq = ++requestSeq.current;
        setError(false);
        try {
            const res = await fetch(apiUrl(`/admin/integrations/identity-accounts${query}`));
            if (seq !== requestSeq.current) return;
            if (!res.ok) { setError(true); return; }
            const body = await res.json();
            if (seq !== requestSeq.current) return;
            setRead(body.accounts ?? []);
        } catch {
            if (seq !== requestSeq.current) return;
            setError(true);
        } finally {
            if (seq === requestSeq.current) {
                setLoading(false);
            }
        }
    }, [apiUrl, query]);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    useEffect(() => { void load(); }, [load]);

    const setProtection = useCallback(async (account: AccountRow, isProtected: boolean, why: string | null) => {
        setSaving(true);
        setSaveError(null);
        // Protected again while its release still waits: the release is called off, or it would be sent after this.
        takeBackRemoval(releaseOf(account.id));
        try {
            const res = await fetch(apiUrl(`/admin/identity-account-protection/${account.id}`), {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ isProtected, reason: why }),
            });
            if (!res.ok) {
                setSaveError(await refusal(res, t('identityAccounts.protectError')));
                return;
            }
            setProtecting(null);
            setReason('');
            // Refetch rather than patch in place: the server owns protectedAt and
            // protectedByUserId, and a row assembled here would drift from it.
            await load();
        } catch {
            setSaveError(t('identityAccounts.protectError'));
        } finally {
            setSaving(false);
        }
    }, [apiUrl, load, refusal, t]);

    // RELEASING IS THE DESTRUCTIVE DIRECTION, and until now it was the only one
    // with no guard: protecting opened a modal and demanded a reason, releasing
    // fired the PATCH straight off the row button. The asymmetry ran backwards.
    // Releasing is not recoverable by re-protecting — the usecase NULLs
    // protectedAt, protectedByUserId and protectionReason and writes a
    // hash-chained audit row, so re-protecting records a NEW fact rather than
    // restoring the old one, and on an AUTOMATIC write policy this click is the
    // last thing between a live account and a 05:00 disable.
    //
    // Hence the house undo-toast convention (docs/destructive-actions.md) and
    // not a confirm dialog: the commit is DEFERRED, so Undo inside the window
    // means the PATCH never fires at all and no audit row is ever written.
    const releaseProtection = (account: AccountRow) => {
        setReleaseError(null);
        // 1. The row reads unprotected for as long as the toast is open. The
        //    toast IS the pending indicator; no row-level spinner.
        const released = (rs: AccountRow[]) =>
            rs.map((r) => (r.id === account.id ? { ...r, isProtected: false, protectionReason: null } : r));
        // 2. Trigger the toast — this is what schedules the real PATCH.
        triggerUndoToast({
            subject: releaseOf(account.id),
            removedFrom: [{ key: listUrl, without: released }],
            message: t('identityAccounts.released'),
            undoMessage: t('identityAccounts.undo'),
            action: async () => {
                const res = await fetch(apiUrl(`/admin/identity-account-protection/${account.id}`), {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    // Releasing needs no reason — see the usecase, which
                    // deliberately refuses to require one and discards a
                    // non-null reason on this direction anyway.
                    body: JSON.stringify({ isProtected: false, reason: null }),
                });
                if (!res.ok) throw new Error(await refusal(res, t('identityAccounts.releaseError')));
                setRead(released);
                // Refetch for the same reason the protect path does: the server
                // owns protectedAt and protectedByUserId.
                await load();
            },
            // After Undo and after a refusal alike the row shows what was last read.
            onError: (err) =>
                setReleaseError(
                    err instanceof Error && err.message ? err.message : t('identityAccounts.releaseError'),
                ),
        });
    };

    const cols = createColumns<AccountRow>([
        { accessorKey: 'provider', header: t('integrations.colProvider'), cell: ({ row }) => <StatusBadge variant="info">{providerLabel(row.original.provider)}</StatusBadge> },
        // Plain text, NOT a StatusBadge: this page is at its badge budget, and
        // a connection name is an identifier rather than a state signal.
        ...(showConnection
            ? [{
                id: 'connection',
                accessorKey: 'connectionName',
                header: t('identityAccounts.colConnection'),
                cell: ({ row }: { row: { original: AccountRow } }) => (
                    <span className="text-content-muted">
                        {/* Unnamed still has to tell two connections apart —
                            the column's whole job — so it keeps the id's tail. */}
                        {row.original.connectionName ??
                            t('identityAccounts.connectionUnnamed', { ref: row.original.connectionId.slice(-6) })}
                    </span>
                ),
            }]
            : []),
        { accessorKey: 'email', header: t('identityAccounts.colEmail'), cell: ({ row }) => <span className="font-medium">{row.original.email ?? row.original.displayName ?? '—'}</span> },
        { id: 'name', accessorKey: 'displayName', header: t('identityAccounts.colName'), cell: ({ getValue }) => <span className="text-content-muted">{String(getValue() ?? '—')}</span> },
        {
            id: 'status',
            accessorKey: 'status',
            header: t('integrations.colStatus'),
            // THE CORRECTION GOES WHERE THE WRONG CLAIM IS RENDERED (#2480).
            //
            // One badge, replaced — not a second badge beside it and not a new
            // column. The defect was that this cell asserted ACTIVE for an
            // account we had disabled hours earlier; a discreet marker elsewhere
            // would leave the false claim standing and add a footnote.
            //
            // ONE badge, with its content and variant computed — not a second
            // badge beside the first. `tests/guards/badge-density.test.ts` caps
            // this file at 6 and says why: "ONE loud badge, not a secondary
            // competing with another". A warning pill sitting next to a green
            // ACTIVE pill would also leave the false claim standing and add a
            // footnote to it, which is the opposite of the fix.
            cell: ({ row }) => {
                const signal = writeSignal(row.original);
                return (
                    <StatusBadge
                        variant={signal ? 'warning' : row.original.status === 'ACTIVE' ? 'success' : 'neutral'}
                        tone={signal ? 'solid' : undefined}
                        tooltip={
                            signal
                                ? t(`identityAccounts.${signal.tip}`, {
                                      status: statusLabel(row.original.status),
                                      observedAt: row.original.syncedAt ? formatDateTime(row.original.syncedAt) : '—',
                                      appliedAt: row.original.lastWriteAt
                                          ? formatDateTime(row.original.lastWriteAt)
                                          : '—',
                                  })
                                : undefined
                        }
                    >
                        {signal ? t(`identityAccounts.${signal.label}`) : statusLabel(row.original.status)}
                    </StatusBadge>
                );
            },
        },
        { id: 'admin', accessorKey: 'isAdmin', header: t('identityAccounts.colAdmin'), cell: ({ row }) => row.original.isAdmin ? <StatusBadge variant="warning">{t('identityAccounts.admin')}</StatusBadge> : <span className="text-content-subtle">—</span> },
        {
            id: 'linked',
            accessorKey: 'linked',
            header: t('identityAccounts.colLinked'),
            // THE OFFBOARDING GAP, RUNNING THE OTHER WAY.
            //
            // An account with no employee is one no leaver pass will ever act
            // on: the pass reads workers the HR feed marks TERMINATED, and a
            // person the feed does not carry can never be marked anything. So
            // this account is not "not yet linked" — without intervention it is
            // permanently outside offboarding, and nothing else on this page
            // says so.
            //
            // The reconciler already computes WHY and records it on the sync's
            // execution row; until now nothing read it.
            cell: ({ row }) => {
                // MATCHED IS THE NORMAL STATE, so it does not get a badge.
                // The density guard's rule is one loud badge per row with
                // secondaries quietened into the chrome, and it is right here:
                // a page where every row shouts "Matched" buries the handful
                // that say the opposite.
                if (row.original.linked) {
                    return <span className="text-content-subtle">{t('identityAccounts.linked')}</span>;
                }
                const reason = row.original.unlinkedReason;
                return (
                    <span className="inline-flex flex-wrap items-center gap-tight">
                        <StatusBadge variant="warning">{t('identityAccounts.unlinked')}</StatusBadge>
                        {/* An ABSENT reason is not "no problem" — it is "the last
                            reconcile did not name this one", which happens when
                            the sample hits its cap. Rendered as unknown, never
                            as fine. */}
                        <span className="text-xs text-content-muted">
                            {known(UNLINKED_REASONS, reason)
                                ? t(`identityAccounts.unlinkedReasons.${reason}`)
                                : t('identityAccounts.unlinkedReasonUnknown')}
                        </span>
                    </span>
                );
            },
        },
        {
            id: 'protected',
            accessorKey: 'isProtected',
            header: t('identityAccounts.colProtected'),
            // Plain text and a Button rather than a StatusBadge. This page is at
            // the badge-density cap of 5 and a sixth would trip the ratchet — but
            // the better reason is that this is an ACTION column, and a badge
            // that cannot be clicked next to a button that can reads as two
            // controls where there is one.
            cell: ({ row }) => (
                <div className="flex items-center gap-tight">
                    {/*
                      * WHICH ROW IS THE INTEGRATION'S OWN (#2881 f54).
                      *
                      * Plain text, not a StatusBadge — this page sits at the
                      * badge-density cap of 5 for the reason given below, and
                      * this is information beside an action rather than a
                      * status of its own.
                      *
                      * The hint rides `<Tooltip>` rather than a native
                      * `title=`: `no-ad-hoc-tooltip-title` caps HTML `title=`
                      * attributes in `src/app/` at 1 and says never to raise
                      * it, the remaining one being a density heatmap cell.
                      * Reaching for the attribute here would have spent that
                      * budget on an ordinary hover hint, which is exactly what
                      * the primitive exists to absorb.
                      *
                      * It is computed through the self-lockout rail's own
                      * `matchesSelf`, so it says exactly what the rail would
                      * say: a marked row is one automated offboarding already
                      * refuses. It is shown because in production nobody had
                      * protected anything — 0 of 37 — and no operator could
                      * tell which of the AD rows was the service account.
                      */}
                    {row.original.isSelfAccount && (
                        <Tooltip content={t('identityAccounts.selfAccountHint')}>
                            <span className="text-sm font-medium text-content-default">
                                {t('identityAccounts.selfAccount')}
                            </span>
                        </Tooltip>
                    )}
                    {/* The reason rides <Tooltip>, which a keyboard reaches, not a
                        `title=` attribute, which nothing but a mouse does. */}
                    {row.original.isProtected &&
                        (row.original.protectionReason ? (
                            <Tooltip content={row.original.protectionReason}>
                                <span tabIndex={0} className="text-sm text-content-default underline decoration-dotted">
                                    {t('identityAccounts.protected')}
                                </span>
                            </Tooltip>
                        ) : (
                            <span className="text-sm text-content-default">{t('identityAccounts.protected')}</span>
                        ))}
                    {canProtect ? (
                        <Button
                            variant="secondary"
                            size="sm"
                            disabled={saving}
                            onClick={() => {
                                if (row.original.isProtected) {
                                    releaseProtection(row.original);
                                } else {
                                    setSaveError(null);
                                    setReason('');
                                    setProtecting(row.original);
                                }
                            }}
                        >
                            {row.original.isProtected ? t('identityAccounts.release') : t('identityAccounts.protect')}
                        </Button>
                    ) : (
                        !row.original.isProtected &&
                        !row.original.isSelfAccount && <span className="text-content-subtle">—</span>
                    )}
                </div>
            ),
        },
        { id: 'mfa', accessorKey: 'mfaEnrolled', header: t('identityAccounts.colMfa'), cell: ({ row }) => row.original.mfaEnrolled ? <StatusBadge variant="success">{t('identityAccounts.mfaOn')}</StatusBadge> : <StatusBadge variant="error">{t('identityAccounts.mfaOff')}</StatusBadge> },
        { id: 'synced', accessorKey: 'syncedAt', header: t('identityAccounts.colSynced'), cell: ({ row }) => <span className="text-content-muted tabular-nums">{row.original.syncedAt ? formatDateTime(row.original.syncedAt) : '—'}</span> },
    ]);

    return (
        <div className="space-y-section">
            <BackAffordance />
            <PageBreadcrumbs
                items={[
                    { label: t('crumb.dashboard'), href: tenantHref('/dashboard') },
                    { label: t('crumb.admin'), href: tenantHref('/admin') },
                    { label: t('crumb.integrations'), href: tenantHref('/admin/integrations') },
                    { label: t('identityAccounts.breadcrumb') },
                ]}
            />
            <Heading level={1}>{t('identityAccounts.title')}</Heading>
            <p className="text-sm text-content-muted">{t('identityAccounts.intro')}</p>
            {!canProtect && (
                <p id="identity-accounts-protect-owner-only" className="text-sm text-content-muted">
                    {t('identityAccounts.protectOwnerOnly')}
                </p>
            )}

            {/* ABOVE the card, and outside every loading / empty / error
                branch below it. A filter that produced no rows must still be
                clearable, and a roster that failed to load must still be
                searchable — hiding the control that caused the state along
                with the state is how an operator gets stuck on an empty page
                with no way back. */}
            <FilterToolbar
                filters={filters}
                searchId="identity-accounts-search"
                searchPlaceholder={t('identityAccounts.searchPlaceholder')}
            />

            <Card className="space-y-default p-6">
                {/* Outside the {protecting && …} modal on purpose: this is the
                    release path's only visible failure, and the modal never
                    mounts on it. */}
                {releaseError && (
                    <InlineNotice variant="error" onDismiss={() => setReleaseError(null)}>
                        {releaseError}
                    </InlineNotice>
                )}
                {error ? (
                    <InlineNotice variant="error">{t('identityAccounts.loadError')}</InlineNotice>
                ) : loading ? (
                    <p className="text-sm text-content-subtle">{t('integrations.fetching')}</p>
                ) : rows.length === 0 ? (
                    // TWO DIFFERENT SENTENCES, because they mean different
                    // things. "No synced accounts yet" tells an operator to go
                    // connect a directory; saying that to someone whose search
                    // simply matched nothing would be false, and on this page a
                    // false "there is nothing here" is the exact failure the
                    // search was added to prevent.
                    hasActive ? (
                        <div className="space-y-tight">
                            <p className="text-sm text-content-default">{t('identityAccounts.noMatches')}</p>
                            <p className="text-sm text-content-muted">{t('identityAccounts.noMatchesDescription')}</p>
                        </div>
                    ) : (
                        <p className="text-sm text-content-muted">{t('identityAccounts.empty')}</p>
                    )
                ) : (
                    <>
                        {/* The cap, said out loud. Not dismissible: it is a
                            standing property of what is on screen, not an
                            event that has been acknowledged. */}
                        {truncated && (
                            <InlineNotice
                                variant="warning"
                                title={t('identityAccounts.truncatedTitle', { cap: IDENTITY_ROSTER_PAGE_SIZE })}
                            >
                                {t('identityAccounts.truncated')}
                            </InlineNotice>
                        )}
                        <DataTable data={rows} columns={cols} getRowId={(r) => r.id} emptyState={t('identityAccounts.empty')} />
                    </>
                )}
            {protecting && (
                <Modal showModal setShowModal={(v) => { if (!v && !saving) setProtecting(null); }} size="md" preventDefaultClose={saving}>
                    <Modal.Header
                        title={t('identityAccounts.protect')}
                        description={t('identityAccounts.protectPrompt')}
                    />
                    <Modal.Body>
                        {saveError && <InlineNotice variant="error">{saveError}</InlineNotice>}
                        {/* The PROMPT is the modal description; the field label is
                            just "Reason". Rendering the same sentence twice made
                            the control ambiguous to a screen reader and to any
                            query that looks it up by name. */}
                        <FormField label={t('identityAccounts.reasonLabel')} required>
                            <Textarea
                                id="protection-reason"
                                value={reason}
                                onChange={(e) => setReason(e.target.value)}
                                rows={3}
                                className="w-full"
                            />
                        </FormField>
                    </Modal.Body>
                    <Modal.Footer>
                        {/* Cancel, not "Release" — reusing the row action's key here
                            put the word for the OPPOSITE operation on the button
                            that abandons this one. */}
                        <Button type="button" variant="secondary" onClick={() => setProtecting(null)} disabled={saving}>
                            {t('identityAccounts.cancel')}
                        </Button>
                        <Button
                            type="button"
                            variant="primary"
                            disabled={saving || reason.trim().length === 0}
                            onClick={() => void setProtection(protecting, true, reason.trim())}
                        >
                            {t('identityAccounts.protect')}
                        </Button>
                    </Modal.Footer>
                </Modal>
            )}
            </Card>
        </div>
    );
}
