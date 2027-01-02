'use client';

/**
 * The PM Inbox (Islestone module A12f; Islestone's `InboxView.tsx`, sub-phase
 * 2.7c, same licensor; its owner decision 134): what happened to the person in
 * the module, as the tabs Unread, All and Done, optionally of one kind, which
 * the address carries, so "Mentioned you" is a list of its own that can be
 * linked. Each row can be opened, marked read or unread, and marked Done (or,
 * on the Done tab, moved back). Keyboard, while focus is in the list: J and K
 * move, E marks Done, U toggles read, Enter opens.
 *
 * A row shows what the bell stored, worded in the reader's language: titles
 * and names, never a description or a comment.
 */
import { usePathname, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useMemo, useRef, useState } from 'react';

import { formatDateTime } from '@inflect/ui/lib/format-date';
import { useIsGuest } from '@/components/guest/guest-view';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { TextLink } from '@/components/ui/text-link';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { useKeyboardShortcut } from '@/lib/hooks/use-keyboard-shortcut';
import { INBOX_COUNT_CAP, INBOX_VIEWS, type InboxRowData, type InboxView as View } from '@/lib/modules/pm/inbox';
import { GUEST_PREFERENCE_TYPES, PREFERENCE_TYPES, type PreferenceType } from '@/lib/modules/pm/notification-preferences';
import { localizedStockNotification } from '@/lib/notifications/stock-notifications';
import { useTenantHref } from '@/lib/tenant-context-provider';

import { useInbox } from './use-inbox';

const EVERY_KIND = '';
/** The count as shown: the server counts at most `INBOX_COUNT_CAP`. */
const shownCount = (n: number) => (n >= INBOX_COUNT_CAP ? `${INBOX_COUNT_CAP - 1}+` : String(n));

export function InboxView({ title, initialType }: { title: string; initialType: PreferenceType | null }) {
    const t = useTranslations('modules.pm.inbox');
    const tTitles = useTranslations('notificationTitles');
    const tBodies = useTranslations('notificationBodies');
    const router = useRouter();
    const pathname = usePathname();
    const guest = useIsGuest();
    const tenantHref = useTenantHref();
    const [view, setView] = useState<View>('unread');
    const [type, setType] = useState<PreferenceType | null>(initialType);
    const inbox = useInbox(view, type);
    const [selectedId, setSelectedId] = useState<string | null>(null);

    const rows = useMemo(
        () => inbox.rows.map((row) => ({ row, words: localizedStockNotification(row, tTitles as never, tBodies as never) ?? { title: row.title, message: row.message } })),
        [inbox.rows, tTitles, tBodies],
    );
    const selectedIndex = rows.findIndex(({ row }) => row.id === selectedId);
    // A selection that left the view (Done, another tab) is no selection.
    const selected = rows[selectedIndex]?.row;

    const kinds = useMemo<ComboboxOption[]>(() => [{ value: EVERY_KIND, label: t('kindFilter.all') }, ...PREFERENCE_TYPES.filter((x) => !guest || GUEST_PREFERENCE_TYPES.has(x)).map((x) => ({ value: x, label: t(`types.${x}`) }))], [t, guest]);
    const chooseKind = (next: PreferenceType | null) => {
        setType(next);
        setSelectedId(null);
        router.replace(next ? `${pathname}?type=${next}` : (pathname ?? ''), { scroll: false });
    };

    const open = (row: InboxRowData) => {
        if (!row.read) void inbox.setRead(row, true);
        if (row.linkUrl) router.push(row.linkUrl);
    };
    const move = (step: number) => {
        const next = rows[selectedIndex < 0 ? 0 : Math.min(rows.length - 1, Math.max(0, selectedIndex + step))]?.row;
        if (!next) return;
        setSelectedId(next.id);
        document.getElementById(`pm-inbox-row-${next.id}`)?.focus();
    };

    // Single keys fire only while focus is in the list (WCAG 2.1.4).
    const listRef = useRef<HTMLElement>(null);
    useKeyboardShortcut('j', () => move(1), { description: t('shortcuts.next'), within: listRef });
    useKeyboardShortcut('k', () => move(-1), { description: t('shortcuts.previous'), within: listRef });
    useKeyboardShortcut('e', () => selected && inbox.setDone(selected, view !== 'done'), { description: t('shortcuts.done'), within: listRef });
    useKeyboardShortcut('u', () => selected && view !== 'done' && void inbox.setRead(selected, !selected.read), { description: t('shortcuts.toggleRead'), within: listRef });

    const viewLabel = (v: View) => (v === 'unread' && inbox.unreadCount > 0 ? `${t('views.unread')} (${shownCount(inbox.unreadCount)})` : t(`views.${v}`));

    return (
        <DashboardLayout
            header={{
                title,
                description: t('description'),
                actions: (
                    <div className="flex flex-wrap items-center gap-default">
                        {view !== 'done' && inbox.unreadCount > 0 && <Button variant="secondary" text={t('markAllRead')} onClick={() => void inbox.markAllRead()} />}
                        <TextLink href={tenantHref('/pm/inbox/notification-preferences')} tone="underline" className="text-sm text-content-emphasis">
                            {t('preferencesLink')}
                        </TextLink>
                    </div>
                ),
            }}
            data-testid="pm-inbox-page"
        >
            <div className="flex flex-wrap items-center gap-default">
                <ToggleGroup
                    ariaLabel={t('views.label')}
                    options={INBOX_VIEWS.map((v) => ({ value: v, label: viewLabel(v) }))}
                    selected={view}
                    selectAction={(v) => {
                        setView(v as View);
                        setSelectedId(null);
                    }}
                />
                <div className="w-64 max-w-full">
                    <Combobox
                        id="pm-inbox-kind"
                        selected={kinds.find((o) => o.value === (type ?? EVERY_KIND)) ?? null}
                        setSelected={(o) => o && chooseKind((o.value || null) as PreferenceType | null)}
                        options={kinds}
                        caret
                        hideSearch
                        buttonProps={{ 'aria-label': t('kindFilter.label') }}
                    />
                </div>
                <span className="sr-only" aria-live="polite">
                    {t('unreadCount', { count: shownCount(inbox.unreadCount) })}
                </span>
            </div>
            <section ref={listRef} aria-label={t('listLabel')} className="space-y-tight">
                {inbox.loadError && (
                    <p role="alert" className="text-sm text-content-error">
                        {inbox.loadError}
                    </p>
                )}
                {!inbox.loadError && inbox.loaded && rows.length === 0 && !inbox.hasMore && <p className="text-sm text-content-muted">{t(`empty.${view}`)}</p>}
                {rows.length > 0 && (
                    <>
                        <p className="text-xs text-content-muted">{t('keyboardHint')}</p>
                        <ul className="divide-y divide-border-subtle rounded-md border border-border-subtle" data-testid="pm-inbox-list">
                            {rows.map(({ row, words }) => (
                                <li
                                    key={row.id}
                                    className={`flex flex-wrap items-start gap-default px-default py-tight ${row.id === selected?.id ? 'bg-bg-muted' : ''}`}
                                    data-testid="pm-inbox-row"
                                    data-read={row.read ? 'true' : 'false'}
                                >
                                    <button
                                        id={`pm-inbox-row-${row.id}`}
                                        type="button"
                                        className="min-w-0 flex-1 basis-64 text-left"
                                        aria-current={row.id === selected?.id ? 'true' : undefined}
                                        onFocus={() => setSelectedId(row.id)}
                                        onClick={() => open(row)}
                                    >
                                        <span className={`block text-sm ${row.read ? 'text-content-default' : 'font-semibold text-content-emphasis'}`}>
                                            {!row.read && <span className="sr-only">{t('unreadMark')}: </span>}
                                            {words.title}
                                        </span>
                                        <span className="block break-words text-sm text-content-muted">{words.message}</span>
                                        <span className="block text-xs text-content-muted">{formatDateTime(row.createdAt)}</span>
                                    </button>
                                    <div className="flex flex-wrap gap-tight">
                                        {view !== 'done' && (
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                text={row.read ? t('markUnread') : t('markRead')}
                                                aria-label={t(row.read ? 'markUnreadNamed' : 'markReadNamed', { title: words.message })}
                                                onClick={() => void inbox.setRead(row, !row.read)}
                                            />
                                        )}
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            text={view === 'done' ? t('restore') : t('done')}
                                            aria-label={t(view === 'done' ? 'restoreNamed' : 'doneNamed', { title: words.message })}
                                            onClick={() => inbox.setDone(row, view !== 'done')}
                                        />
                                    </div>
                                </li>
                            ))}
                        </ul>
                    </>
                )}
                {inbox.hasMore && <Button variant="secondary" text={t('loadMore')} onClick={inbox.loadMore} />}
            </section>
        </DashboardLayout>
    );
}
