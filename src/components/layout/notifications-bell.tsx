'use client';

/**
 * Roadmap-14 PR-8 — `<NotificationsBell>` — notification affordance
 * in the top-bar right slot.
 *
 * Mounts between the workspace switcher and the user menu. Shows a
 * bell icon with a count badge for unread notifications; click
 * opens a popover listing recent notifications.
 *
 * Data: the OPEN workspace's notifications, from `/api/t/<slug>/notifications`
 * (#4643, owner decision 2026-10-30) — or, in the org chrome, which has no
 * open workspace, the session's own from `/api/notifications`. That flat route
 * resolves the session's FIRST workspace, so a person in several workspaces
 * used to see the first one's notifications in every bell. A fetch on mount
 * seeds the badge; a fixed-cadence poll (NOTIFICATIONS_POLL_INTERVAL_MS)
 * keeps the unread count live without the user opening the popover;
 * and every popover-open pulls a fresh list. The poll pauses while
 * the browser tab is hidden and refetches on return, so a
 * backgrounded tab never hammers the endpoint.
 *
 * Each notification:
 *
 *   • Title + message (truncated to one + two lines respectively).
 *   • Time (relative, formatted via Intl.RelativeTimeFormat).
 *   • Click → marks-read + navigates to `linkUrl` if present. A stored
 *     tenant path that predates the `/t/<slug>` prefix (#4128) is resolved
 *     against the current workspace — `resolveNotificationHref` lists the
 *     exact prefixes that count; every other link is used as stored.
 *
 * Empty state uses the R11 personality vocabulary — "All clear"
 * with a calm icon, not a generic "No notifications" sentence.
 *
 * Mark-all-read action lives in the popover footer (bulk verb).
 *
 * Out of scope (separate roadmaps — do not blur in here):
 *   • Real-time push. The bell REST-polls by design; SSE / WebSocket
 *     streaming is a separate infrastructure roadmap. When it lands
 *     it replaces the poll interval below and nothing else — the
 *     fetch/merge/render path is already the seam.
 *   • Notification preferences / settings.
 *   • Per-channel filtering — the count is unread-total only.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { localizedNotificationTitle } from '@/lib/notifications/agentic-titles';
import { localizedNotificationBody } from '@/lib/notifications/agentic-bodies';
import type { localizedStockNotification } from '@/lib/notifications/stock-notifications';
import { Bell, CheckCheck } from 'lucide-react';

import { Popover } from '@/components/ui/popover';
import { EmptyState } from '@/components/ui/empty-state';
import { formatDateCompact } from '@inflect/ui/lib/format-date';
import { noteUnauthorized } from '@/lib/auth/session-expiry';
import { resolveNotificationHref } from '@/lib/notifications/notification-href';
import { MARK_NOTIFICATION_READ_REQUEST } from '@/lib/notifications/mark-read';
import { env } from '@/env-client';
import { NAV_BAR_SLOT_PRESS } from './nav-bar';
import { HIT_AREA_CLASS } from '@/components/ui/hit-area';

// ─── Types ─────────────────────────────────────────────────────────

interface NotificationRow {
    id: string;
    type: string;
    title: string;
    message: string;
    read: boolean;
    linkUrl: string | null;
    createdAt: string;
}

// ─── Polling ───────────────────────────────────────────────────────

/**
 * REST-poll cadence for the unread badge. 60s is frequent enough
 * that the count feels live without meaningfully loading the
 * endpoint. This interval IS the real-time mechanism today — a
 * future SSE / WebSocket roadmap would replace it.
 */
const NOTIFICATIONS_POLL_INTERVAL_MS = 60_000;

/**
 * 2026-05-27 (PR-C) — when the SSE channel is open and healthy,
 * the poll throttles to 5 minutes — coverage for the cross-pod
 * gap (a notification created on a pod whose bus subscribers
 * don't include this client will reach the bell within 5 min via
 * the fallback poll). When SSE errors, this drops back to the
 * original 60s.
 */
const NOTIFICATIONS_FALLBACK_POLL_INTERVAL_MS = 5 * 60_000;

// ─── Recipes ───────────────────────────────────────────────────────

// `HIT_AREA_CLASS`: a 22px `rounded-full` bell is a circle in a square —
// 14% of its box rendered as bell but did not answer to `:hover`. See
// `hit-area.ts` for the measurements.
//
// `pointer-coarse:min-h-11 min-w-11`: 22px is half of WCAG 2.5.5's 44 on a
// touch screen. The floor is the hamburger's and the avatar's, so the three
// controls of the bar answer a finger the same; on a mouse nothing moves.
const BELL_BUTTON_CLASS =
    `relative inline-flex items-center justify-center h-[22px] w-[22px] pointer-coarse:min-h-11 pointer-coarse:min-w-11 rounded-full text-content-muted transition-colors hover:bg-bg-muted/50 hover:text-content-emphasis focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] ${NAV_BAR_SLOT_PRESS} ${HIT_AREA_CLASS}`;

const BADGE_OVERLAY_CLASS =
    // Pill chip pinned to the bell's top-right corner. Negative
    // inset puts it slightly outside the bell's bounding box so
    // the bell glyph remains uncluttered. On a touch screen the box is
    // 44px with the 22px bell centred in it, so the chip moves in by the
    // 11px between them and stays on the bell, not in the box's corner.
    'absolute -top-0.5 -right-0.5 pointer-coarse:top-[9px] pointer-coarse:right-[9px] flex items-center justify-center min-w-[16px] h-[16px] px-1 rounded-full bg-bg-error-emphasis text-xs font-semibold text-content-inverted tabular-nums leading-none';

const ROW_CLASS =
    'flex flex-col gap-tight rounded-md px-2.5 py-2 transition-colors hover:bg-bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]';

const ROW_UNREAD_CLASS = 'bg-bg-subtle';

// ─── Helpers ───────────────────────────────────────────────────────

/**
 * Compact age: "5m", "2h", "3d", then "12 Mar" — in the reader's language
 * (`panels.bell.age.*`; "5 мин", "2 ч", "3 д" in Bulgarian). Avoids a
 * dependency on date-fns / dayjs: this is the only place in the bell that
 * needs date formatting.
 */
function formatRelativeTime(iso: string, t: (key: string, values?: Record<string, number>) => string): string {
    const then = new Date(iso).getTime();
    if (Number.isNaN(then)) return '';
    const diff = Date.now() - then;
    const minutes = Math.floor(diff / 60_000);
    if (minutes < 1) return t('age.now');
    if (minutes < 60) return t('age.minutes', { n: minutes });
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return t('age.hours', { n: hours });
    const days = Math.floor(hours / 24);
    if (days < 7) return t('age.days', { n: days });
    return formatDateCompact(iso);
}

/**
 * Where the bell reads from: the open workspace's notifications, or the
 * session's when no workspace is open. The list, the stream and mark-read all
 * hang off this one base, so they cannot disagree about whose notifications
 * they are.
 */
function notificationsUrlFor(tenantSlug: string | null, client: boolean): string {
    if (client && tenantSlug) return `/api/t/${encodeURIComponent(tenantSlug)}/client/notifications`;
    return tenantSlug
        ? `/api/t/${encodeURIComponent(tenantSlug)}/notifications`
        : '/api/notifications';
}

/**
 * The URL that marks one notification read. A client user's bell (Infleqt
 * Audit 3e) posts to `…/client/notifications/:id/read`: the client namespace
 * admits a write only at an exact template, and a PUT on the id is not one.
 */
function markReadUrl(notificationsUrl: string, id: string, client: boolean): string {
    return client ? `${notificationsUrl}/${id}/read` : `${notificationsUrl}/${id}`;
}

/**
 * Mark-read for each base: the workspace route takes `PUT` with an empty body
 * (the shape the inbox page sends), the flat route `PATCH`.
 */
function markReadRequest(tenantSlug: string | null, client = false): RequestInit {
    if (client) return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', credentials: 'same-origin' };
    return tenantSlug
        ? { ...MARK_NOTIFICATION_READ_REQUEST, credentials: 'same-origin' }
        : { method: 'PATCH', credentials: 'same-origin' };
}

// ─── Component ─────────────────────────────────────────────────────

export interface NotificationsBellProps {
    /**
     * A client user's bell, in the client frame (Infleqt Audit 3e): it reads
     * and marks its notifications inside the client namespace, the only part
     * of the workspace a Client reaches, and opens no stream.
     */
    client?: boolean;
}

export function NotificationsBell({ client = false }: NotificationsBellProps = {}) {
    const t = useTranslations('panels.bell');
    const tTitles = useTranslations('notificationTitles');
    const tBodies = useTranslations('notificationBodies');
    // The CURRENT workspace, from the URL rather than `useTenantHref`: the bell
    // is also mounted in the org chrome, which has no tenant context (and so
    // no workspace to resolve a legacy tenant path against).
    const params = useParams();
    const currentTenantSlug =
        typeof params?.tenantSlug === 'string' ? params.tenantSlug : null;
    const notificationsUrl = notificationsUrlFor(currentTenantSlug, client);
    const [open, setOpen] = useState(false);
    const [items, setItems] = useState<NotificationRow[] | null>(null);
    const [loading, setLoading] = useState(false);
    // A flag, not text (#4987): the sentence is the page's, translated.
    const [error, setError] = useState(false);
    // Distinct from `error`: this one is terminal and gets its own copy with a
    // way out, because "reload the page" is the only thing that helps.
    const [sessionExpired, setSessionExpired] = useState(false);

    const close = useCallback(() => setOpen(false), []);

    // The stock sentences' reader (assignment, task due, NIS2, …; #5929),
    // loaded once the bell mounts rather than with it: the bell is on every
    // page, so a static import would put its English templates into every
    // route's First Load JS. It arrives long before anybody opens the list;
    // until it does, a stock row is shown as stored.
    const [stock, setStock] = useState<{ read: typeof localizedStockNotification } | null>(null);
    useEffect(() => {
        let live = true;
        import('@/lib/notifications/stock-notifications')
            .then((m) => {
                if (live) setStock({ read: m.localizedStockNotification });
            })
            .catch(() => {
                /* A chunk that fails to load leaves rows as stored — still readable. */
            });
        return () => {
            live = false;
        };
    }, []);

    /**
     * Set once the endpoint has answered 401/403, and never cleared.
     *
     * A ref rather than state on purpose: the poll callback below closes over
     * it, and a state update would not be visible to the already-scheduled
     * interval — which is the exact shape of the bug this guards against.
     */
    const authFailedRef = useRef(false);

    const fetchList = useCallback(async () => {
        // Belt and braces with the interval teardown: `open` and
        // `visibilitychange` also call this, and both must stay quiet once the
        // session is gone.
        if (authFailedRef.current) return;

        setLoading(true);
        setError(false);
        try {
            const res = await fetch(notificationsUrl, {
                credentials: 'same-origin',
            });

            // AN EXPIRED SESSION IS TERMINAL, NOT A TRANSIENT FAILURE.
            //
            // This used to fall into the `!res.ok` throw below, which set the
            // error banner and left the 60s interval running — so a tab left
            // open past its JWT expiry re-requested `/api/notifications`,
            // failed 401, and logged a console error every 60 seconds for as
            // long as the tab stayed visible. Nothing ever told the user their
            // session had gone, and nothing ever stopped.
            //
            // Retrying cannot help: the 401 comes from `middleware.ts`, where
            // `getToken()` returned null for a missing, malformed or expired
            // cookie. None of those resolve by asking again — only signing in
            // does.
            if (res.status === 401 || res.status === 403) {
                authFailedRef.current = true;
                setSessionExpired(true);
                setItems(null);
                // #2222 — tell the rest of the app, not just this component.
                // The bell is one of many pollers and it is usually the FIRST
                // to notice (60s cadence against a 5-minute calendar badge and
                // a 30s canvas poll that swallows its own failures), so the
                // store it marks here is what stops the others.
                //
                // 401 ONLY through the shared predicate, even though BOTH arms
                // are terminal here. `/api/notifications` is a flat route with
                // no `requirePermission`, so its only reachable 403 is a
                // DEACTIVATED/REMOVED membership — terminal for the bell. That
                // reasoning is a property of THIS route's shape and does not
                // transfer to the tenant-scoped pollers the store also drives,
                // where a 403 is routinely a permission denial from a
                // correctly signed-in user.
                noteUnauthorized(res.status, notificationsUrl);
                return;
            }

            if (!res.ok) {
                setError(true);
                return;
            }
            const body = (await res.json()) as NotificationRow[];
            setItems(body);
        } catch {
            setError(true);
        } finally {
            setLoading(false);
        }
    }, [notificationsUrl]);

    // 2026-05-27 (PR-C) — SSE-first with REST poll as a fallback.
    // Primary signal: an EventSource subscription to
    // `/api/notifications/stream`. Each server-side notification
    // create emits an event; the bell prepends it to the list the
    // moment it lands — no 60s wait. The browser's EventSource
    // reconnects by itself, after a network blip and after the server
    // ends the stream, which it does from time to time on purpose. A
    // reader who may no longer listen is refused on the way back, and
    // EventSource does not retry a refusal.
    //
    // Fallback path: the original 60s REST poll stays in place but
    // throttled to ~5 minutes when SSE is healthy (so a cross-pod
    // notification — produced on a pod whose bus subscribers don't
    // include us — still reaches the bell within five minutes).
    // If the SSE connection errors (single-process bus on a
    // restart-friendly platform, or a corporate proxy stripping
    // text/event-stream), we drop back to the 60s cadence so the
    // user keeps seeing the unread count tick.
    useEffect(() => {
        void fetchList();

        let es: EventSource | null = null;
        // Assigned below, once the interval exists. Declared here so the SSE
        // handlers — created before it — can close over the binding.
        let onSseHealthChange: ((healthy: boolean) => void) | null = null;
        // typeof check — SSR + jsdom unit tests both lack EventSource.
        // Feature flag: NEXT_PUBLIC_NOTIFICATIONS_SSE=1 opts the
        // client into the SSE channel. Defaults OFF so the bell keeps
        // polling — the server-side bus + endpoint stay wired (so
        // future opt-in is one env-var flip), but E2E specs that wait
        // on `networkidle` aren't blocked by a long-lived stream that
        // never lets the page settle. Flip when the client integration
        // has been manually verified end-to-end (browser → bell →
        // event arriving inside <1s).
        const sseEnabled = env.NEXT_PUBLIC_NOTIFICATIONS_SSE === '1' && !client;
        if (sseEnabled && typeof EventSource !== 'undefined') {
            try {
                es = new EventSource(`${notificationsUrl}/stream`, {
                    withCredentials: true,
                });
                es.onopen = () => onSseHealthChange?.(true);
                es.onmessage = (msg) => {
                    try {
                        const event = JSON.parse(msg.data) as NotificationRow;
                        // Prepend if not already present (dedupe by id —
                        // the server includes the row id OR the dedupeKey
                        // as id so cross-channel duplicates collapse).
                        setItems((prev) => {
                            const list = prev ?? [];
                            if (list.some((n) => n.id === event.id)) return list;
                            return [event, ...list];
                        });
                    } catch {
                        // Malformed event — refetch to recover.
                        void fetchList();
                    }
                };
                es.onerror = () => onSseHealthChange?.(false);
            } catch {
                // Construction itself threw (a blocked scheme, a proxy that
                // refuses text/event-stream at connect time). There is no
                // stream and no health signal, so the poll simply stays at the
                // 60s cadence armed below — nothing to re-arm.
            }
        }

        // The cadence is re-armed when the stream's health CHANGES, rather than
        // read once here.
        //
        // Reading it once was a dead branch: the health flag is false at this
        // point in the effect ALWAYS, because `es.onopen` cannot have fired on
        // a socket opened microseconds earlier in the same synchronous block.
        // So `NOTIFICATIONS_FALLBACK_POLL_INTERVAL_MS` was unreachable and the
        // poll stayed at 60s even with SSE healthy — the opposite of what the
        // comment on that constant promises. Currently masked because
        // NEXT_PUBLIC_NOTIFICATIONS_SSE defaults off, so the only way to meet
        // it is to flip the flag and wonder why traffic did not drop 5x.
        //
        // There is no separate `sseHealthy` variable: the handlers call
        // `arm()` with the cadence they want and `arm()` owns the current
        // one. A flag read by nobody is how the dead branch above happened.
        let intervalId = 0;
        // The cadence currently armed. Zero is not a cadence any caller asks
        // for, so the first arm() below always installs a timer.
        let armedMs = 0;
        const poll = () => {
            // Stop the timer from inside itself. The auth failure can land on
            // any tick, and there is no outer signal to react to.
            if (authFailedRef.current) {
                window.clearInterval(intervalId);
                return;
            }
            if (typeof document !== 'undefined' && document.hidden) return;
            void fetchList();
        };
        /**
         * Install the poll at `ms` — or leave the running timer alone when it
         * is already at that cadence.
         *
         * The no-op is the load-bearing half, because both health handlers can
         * fire far more often than they change anything, and clearing and
         * reinstalling an interval discards its elapsed countdown. Repeat that
         * faster than the period and the timer never fires at all.
         *
         * WHAT THIS CLOSES — the two flat cases, which are the endpoints:
         *   • a stream that repeatedly fails to CONNECT. When the failure is
         *     network-level the browser retries on its own, every few seconds
         *     (its own ~3s, or the `retry:` the stream sent when it last
         *     opened), so `onerror` arrives about twenty times a minute, each
         *     one asking for 60s again. Without the no-op the 60s poll would never
         *     elapse — the fallback dead in a case it exists to cover.
         *   • a stream that connects and STAYS healthy, where a proxy
         *     recycling the connection re-fires `onopen` and would likewise
         *     restart the 5-minute countdown forever.
         *
         * WHAT IT DOES NOT CLOSE: a stream that ALTERNATES open→error→open.
         * Each transition is a genuine cadence change, so it still clears and
         * reinstalls, and a drop period between the reconnect backoff and 300s
         * keeps the poll itself from firing. The read on every re-open, below,
         * is what keeps the list current there.
         *
         * Note the asymmetry in the first bullet: only a network-level failure
         * retries. A non-200, or a proxy stripping `text/event-stream`, fails
         * the connection permanently with a SINGLE `error` and no retry — and
         * those are the two scenarios the comment above names as the reason
         * the fallback exists at all. So the twenty-a-minute case and the
         * motivating case are not the same case.
         */
        const arm = (ms: number) => {
            // Terminal auth failure outranks every cadence: `poll` clears the
            // interval from inside itself when it lands, and an SSE health
            // change arriving afterwards must not install a fresh one.
            if (authFailedRef.current) return;
            if (ms === armedMs) return;
            armedMs = ms;
            window.clearInterval(intervalId);
            intervalId = window.setInterval(poll, ms);
        };
        arm(NOTIFICATIONS_POLL_INTERVAL_MS);
        // Re-arm at the slower cadence once SSE actually reports healthy, and
        // back to 60s if it drops.
        let dropped = false;
        onSseHealthChange = (healthy: boolean) => {
            arm(
                healthy
                    ? NOTIFICATIONS_FALLBACK_POLL_INTERVAL_MS
                    : NOTIFICATIONS_POLL_INTERVAL_MS,
            );
            // A stream replays nothing, so what was published between two of
            // them reached nobody. Read the list once when it opens again.
            if (healthy && dropped) poll();
            dropped = !healthy;
        };

        const onVisibility = () => {
            if (authFailedRef.current) return;
            if (!document.hidden) void fetchList();
        };
        document.addEventListener('visibilitychange', onVisibility);
        return () => {
            window.clearInterval(intervalId);
            document.removeEventListener('visibilitychange', onVisibility);
            onSseHealthChange = null;
            if (es) es.close();
        };
    }, [fetchList, notificationsUrl, client]);

    // Opening the popover always pulls a fresh list — the user is
    // looking now, so show current data, not the last poll's.
    useEffect(() => {
        if (!open) return;

        void fetchList();
    }, [open, fetchList]);

    const unreadCount = items?.filter((n) => !n.read).length ?? 0;
    const hasItems = (items?.length ?? 0) > 0;

    const handleRowClick = useCallback(
        async (n: NotificationRow) => {
            // Optimistic local mark-as-read so the badge updates the
            // moment the user clicks.
            setItems((prev) =>
                prev
                    ? prev.map((x) => (x.id === n.id ? { ...x, read: true } : x))
                    : prev,
            );
            try {
                await fetch(markReadUrl(notificationsUrl, n.id, client), markReadRequest(currentTenantSlug, client));
            } catch {
                // Server-side mark failed; the local optimistic
                // update remains so the user perceives the row as
                // handled. Next fetch will reconcile if needed.
            }
        },
        [notificationsUrl, currentTenantSlug, client],
    );

    const handleMarkAllRead = useCallback(async () => {
        const unread = items?.filter((n) => !n.read) ?? [];
        if (unread.length === 0) return;
        setItems((prev) =>
            prev ? prev.map((x) => ({ ...x, read: true })) : prev,
        );
        await Promise.all(
            unread.map((n) =>
                fetch(markReadUrl(notificationsUrl, n.id, client), markReadRequest(currentTenantSlug, client)).catch(() => {}),
            ),
        );
    }, [items, notificationsUrl, currentTenantSlug, client]);

    return (
        <Popover
            openPopover={open}
            setOpenPopover={setOpen}
            align="end"
            side="bottom"
            sideOffset={8}
            popoverContentClassName="w-[340px] max-w-[calc(100vw-1rem)] p-1"
            content={
                <Popover.Menu aria-label={t('notifications')}>
                    {/* Header row — count + mark-all-read action */}
                    <div className="flex items-center justify-between px-2.5 py-1.5">
                        <span className="text-xs font-semibold uppercase tracking-widest text-content-subtle">
                            {t('notifications')}
                        </span>
                        {unreadCount > 0 && (
                            <button
                                type="button"
                                onClick={handleMarkAllRead}
                                className="inline-flex items-center gap-tight text-xs text-content-muted transition-colors hover:text-content-emphasis focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] rounded px-1"
                                data-testid="notifications-mark-all-read"
                            >
                                <CheckCheck
                                    className="h-3 w-3"
                                    aria-hidden="true"
                                />
                                {t('markAllRead')}
                            </button>
                        )}
                    </div>

                    <Popover.Separator />

                    {/* Content */}
                    <div
                        className="max-h-[400px] overflow-y-auto"
                        data-testid="notifications-list"
                    >
                        {/* Terminal, so it precedes every other branch: once
                            the session is gone there is nothing to load and
                            nothing to retry, and the only useful thing the
                            panel can do is say so and offer the way back. */}
                        {sessionExpired ? (
                            <div className="px-2.5 py-6 text-center text-xs text-content-muted">
                                <p>{t('sessionExpired')}</p>
                                <Link
                                    href="/login"
                                    className="mt-1 inline-block font-medium text-content-emphasis underline underline-offset-2"
                                >
                                    {t('sessionExpiredAction')}
                                </Link>
                            </div>
                        ) : loading && items === null ? (
                            <div className="px-2.5 py-6 text-center text-xs text-content-muted animate-pulse">
                                {t('loading')}
                            </div>
                        ) : error ? (
                            <div className="px-2.5 py-6 text-center text-xs text-content-error">
                                {t('loadFailed')}
                            </div>
                        ) : !hasItems ? (
                            <div className="py-4">
                                <EmptyState
                                    icon={Bell}
                                    title={t('allClear')}
                                    description={t('caughtUp')}
                                />
                            </div>
                        ) : (
                            items!.map((n) => {
                                const worded = stock?.read(n, tTitles, tBodies);
                                const row = (
                                    <>
                                        <div className="flex items-center justify-between gap-tight">
                                            <p className="min-w-0 flex-1 break-words text-sm font-medium text-content-emphasis">
                                                {worded?.title ?? localizedNotificationTitle(n.type, n.title, tTitles)}
                                            </p>
                                            <span className="flex-shrink-0 text-xs text-content-subtle tabular-nums">
                                                {formatRelativeTime(n.createdAt, t)}
                                            </span>
                                        </div>
                                        <p className="text-xs text-content-muted line-clamp-2">
                                            {worded?.message ?? localizedNotificationBody(n.type, n.message, tBodies)}
                                        </p>
                                    </>
                                );
                                const rowClasses = `${ROW_CLASS} ${n.read ? '' : ROW_UNREAD_CLASS}`;
                                const href = resolveNotificationHref(n.linkUrl, currentTenantSlug);
                                return href ? (
                                    <Link
                                        key={n.id}
                                        href={href}
                                        onClick={() => {
                                            close();

                                            void handleRowClick(n);
                                        }}
                                        className={rowClasses}
                                        data-testid={`notification-row-${n.id}`}
                                    >
                                        {row}
                                    </Link>
                                ) : (
                                    <button
                                        key={n.id}
                                        type="button"
                                        onClick={() => handleRowClick(n)}
                                        className={`${rowClasses} text-left`}
                                        data-testid={`notification-row-${n.id}`}
                                    >
                                        {row}
                                    </button>
                                );
                            })
                        )}
                    </div>

                    {/* The workspace's full inbox (#4643, owner decision): the
                        one place it is linked from. Only inside a workspace —
                        the inbox is a workspace page, which a client user's
                        bell never links to: a Client is refused it. */}
                    {currentTenantSlug && !sessionExpired && !client && (
                        <>
                            <Popover.Separator />
                            <Link
                                href={`/t/${currentTenantSlug}/notifications`}
                                onClick={close}
                                className="block rounded px-2.5 py-1.5 text-center text-xs font-medium text-content-muted transition-colors hover:text-content-emphasis focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
                                data-testid="notifications-view-all"
                            >
                                {t('viewAll')}
                            </Link>
                        </>
                    )}
                </Popover.Menu>
            }
        >
            <button
                type="button"
                className={BELL_BUTTON_CLASS}
                aria-label={
                    unreadCount > 0
                        ? t('unreadAria', { count: unreadCount })
                        : t('notifications')
                }
                aria-expanded={open}
                aria-haspopup="menu"
                data-testid="top-chrome-notifications-bell"
            >
                <Bell className="h-4 w-4" aria-hidden="true" />
                {unreadCount > 0 && (
                    <span
                        className={BADGE_OVERLAY_CLASS}
                        aria-hidden="true"
                        data-testid="notifications-unread-badge"
                    >
                        {unreadCount > 99 ? '99+' : unreadCount}
                    </span>
                )}
            </button>
        </Popover>
    );
}

