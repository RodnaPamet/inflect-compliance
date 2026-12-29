'use client';

import { formatDate } from '@inflect/ui/lib/format-date';
import { useTranslations } from 'next-intl';
import { useState, type Dispatch, type SetStateAction } from 'react';

import type { MyAssistant } from '@/app-layer/usecases/assistant-profile';
import { useAssistantOpen } from '@/components/assistant/assistant-open-context';
import { SettingRow } from '@/components/layout/SettingRow';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorState } from '@/components/ui/error-state';
import { FormField } from '@/components/ui/form-field';
import { useToastWithUndo } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

const CHATS = '/assistant/chats';

/** A chat as the list has it (`ChatListItem`), with its time as text. */
interface ChatWire {
    readonly id: string;
    readonly title: string;
    readonly lastTurnAt: string;
    readonly turnCount: number;
    readonly mayOpen: boolean;
    readonly excerpt?: string;
}

interface ChatListWire {
    readonly chats: readonly ChatWire[];
    readonly next?: string;
    readonly complete: boolean;
}

/**
 * The person's saved chats: find one, open it in the assistant's window, take one
 * or all away. `visits` counts how often that window has closed over this page: a
 * chat held there is in the list afterwards.
 */
export function ChatsSection({ mine, visits, onChange }: { mine: MyAssistant; visits: number; onChange: Dispatch<SetStateAction<MyAssistant>> }) {
    const t = useTranslations('assistant');
    const apiUrl = useTenantApiUrl();
    const [typed, setTyped] = useState('');
    const [query, setQuery] = useState('');
    const [asking, setAsking] = useState(false);
    const [failed, setFailed] = useState<'switchFailed' | 'deleteFailed' | null>(null);
    const [switching, setSwitching] = useState(false);
    const allowed = mine.available && mine.chatsAllowed;

    async function setSaves(savesChats: boolean) {
        setSwitching(true);
        setFailed(null);
        const res = await fetch(apiUrl('/assistant/profile'), {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ savesChats }),
        }).catch(() => null);
        const saved = res?.ok ? ((await res.json().catch(() => null)) as MyAssistant | null) : null;
        if (saved === null) setFailed('switchFailed');
        else onChange(saved);
        setSwitching(false);
    }

    async function deleteAll() {
        setFailed(null);
        const res = await fetch(apiUrl(CHATS), { method: 'DELETE' }).catch(() => null);
        if (!res?.ok) setFailed('deleteFailed');
        else onChange((now) => ({ ...now, hasChats: false }));
    }

    return (
        <section className="max-w-3xl space-y-default" data-testid="my-assistant-chats">
            <div className="space-y-tight">
                <Heading level={2}>{t('mine.chats.heading')}</Heading>
                <p className="text-sm text-content-muted">{t('mine.chats.intro', { days: mine.chatKeepDays })}</p>
            </div>

            {allowed ? (
                <ShadedRow padding="xl">
                    <SettingRow
                        title={<span className="text-sm font-medium text-content-emphasis">{t('mine.chats.switch')}</span>}
                        titleAdornment={<StatusBadge variant={mine.savesChats ? 'success' : 'neutral'}>{t(mine.savesChats ? 'mine.chats.on' : 'mine.chats.offState')}</StatusBadge>}
                        description={t('mine.chats.switchDescription')}
                        control={
                            <Button variant="secondary" disabled={switching} onClick={() => void setSaves(!mine.savesChats)} data-testid="my-assistant-saves-toggle">
                                {t(mine.savesChats ? 'mine.chats.turnOff' : 'mine.chats.turnOn')}
                            </Button>
                        }
                    />
                </ShadedRow>
            ) : (
                <InlineNotice variant="info" data-testid="my-assistant-chats-off">
                    {t(mine.hasChats ? 'mine.chats.offKept' : 'mine.chats.off')}
                </InlineNotice>
            )}

            {failed !== null && <InlineNotice variant="error">{t(`mine.chats.${failed}`)}</InlineNotice>}

            {mine.hasChats ? (
                <>
                    <form
                        className="flex flex-wrap items-end gap-tight"
                        onSubmit={(e) => {
                            e.preventDefault();
                            setQuery(typed.trim());
                        }}
                    >
                        <FormField label={t('mine.chats.searchLabel')} className="min-w-0 flex-1">
                            <Input id="assistant-chat-search" type="search" value={typed} maxLength={200} onChange={(e) => setTyped(e.target.value)} placeholder={t('mine.chats.searchPlaceholder')} />
                        </FormField>
                        <Button type="submit" variant="secondary">
                            {t('mine.chats.search')}
                        </Button>
                        {query !== '' && (
                            <Button
                                type="button"
                                variant="ghost"
                                onClick={() => {
                                    setTyped('');
                                    setQuery('');
                                }}
                            >
                                {t('mine.chats.clear')}
                            </Button>
                        )}
                    </form>
                    <ChatRows key={`${visits} ${query}`} query={query} onFailed={() => setFailed('deleteFailed')} />
                    <Button type="button" variant="secondary" onClick={() => setAsking(true)} data-testid="my-assistant-delete-all">
                        {t('mine.chats.deleteAll')}
                    </Button>
                    <ConfirmDialog
                        showModal={asking}
                        setShowModal={setAsking}
                        title={t('mine.chats.deleteAllTitle')}
                        description={t('mine.chats.deleteAllBody')}
                        tone="danger"
                        confirmLabel={t('mine.chats.deleteAll')}
                        cancelLabel={t('mine.chats.cancel')}
                        onConfirm={deleteAll}
                    />
                </>
            ) : (
                allowed && <EmptyState size="sm" title={t('mine.chats.emptyTitle')} description={t('mine.chats.emptyDescription')} />
            )}

            <p className="text-xs text-content-muted">{t('mine.chats.privacy')}</p>
        </section>
    );
}

/** The rows for one search, or the whole list for none. Remounted for another. */
function ChatRows({ query, onFailed }: { query: string; onFailed: () => void }) {
    const t = useTranslations('assistant');
    const apiUrl = useTenantApiUrl();
    const triggerUndoToast = useToastWithUndo();
    const { available, openChat } = useAssistantOpen();
    const { data: first, error, mutate } = useTenantSWR<ChatListWire>(query === '' ? CHATS : `${CHATS}?q=${encodeURIComponent(query)}`);
    // The pages after the first, and the place they were read from.
    const [later, setLater] = useState<{ readonly from: string | undefined; readonly pages: readonly ChatListWire[] }>({ from: undefined, pages: [] });
    const [reading, setReading] = useState(false);
    const [gone, setGone] = useState<ReadonlySet<string>>(new Set());

    if (error) return <ErrorState title={t('mine.chats.loadFailed')} onRetry={() => void mutate()} />;
    if (!first) return null;
    // The first page is read again by itself. Once it ends elsewhere, the others would leave a chat out between them.
    const pages = [first, ...(later.from === first.next ? later.pages : [])];
    const next = pages.at(-1)?.next;
    const chats = [...new Map(pages.flatMap((p) => p.chats).map((c) => [c.id, c])).values()].filter((c) => !gone.has(c.id));

    async function more(after: string) {
        setReading(true);
        const res = await fetch(apiUrl(`${CHATS}?after=${encodeURIComponent(after)}`)).catch(() => null);
        const page = res?.ok ? ((await res.json().catch(() => null)) as ChatListWire | null) : null;
        if (page !== null) setLater({ from: first?.next, pages: [...pages.slice(1), page] });
        setReading(false);
    }

    const show = (id: string) => setGone((ids) => new Set([...ids].filter((g) => g !== id)));
    const deleteChat = (id: string) => {
        setGone((ids) => new Set([...ids, id]));
        triggerUndoToast({
            // However the rows are read again meanwhile: another search, or none.
            removedFrom: [
                {
                    key: (key: string) => key === apiUrl(CHATS) || key.startsWith(`${apiUrl(CHATS)}?`),
                    without: (list: ChatListWire) => ({ ...list, chats: list.chats.filter((c) => c.id !== id) }),
                },
            ],
            message: t('mine.chats.deleted'),
            undoMessage: t('mine.chats.undo'),
            action: async () => {
                const res = await fetch(apiUrl(`${CHATS}/${id}`), { method: 'DELETE' });
                if (!res.ok) throw new Error('delete failed');
            },
            undoAction: () => show(id),
            onError: () => {
                show(id);
                onFailed();
            },
        });
    };

    return (
        <div className="space-y-compact">
            {!first.complete && <InlineNotice variant="info">{t('mine.chats.partial')}</InlineNotice>}
            {chats.length === 0 ? (
                <EmptyState size="sm" title={t(query === '' ? 'mine.chats.emptyTitle' : 'mine.chats.noneTitle')} description={t(query === '' ? 'mine.chats.emptyDescription' : 'mine.chats.noneDescription')} />
            ) : (
                <ul className="space-y-compact" data-testid="my-assistant-chat-list">
                    {chats.map((chat) => (
                        <ShadedRow as="li" key={chat.id} padding="lg" className="flex flex-wrap items-start justify-between gap-tight">
                            <div className="min-w-0 flex-1 basis-60">
                                <p className="break-words text-sm font-medium text-content-emphasis">{chat.title}</p>
                                <p className="text-xs text-content-muted">
                                    {formatDate(chat.lastTurnAt)} · {t('mine.chats.count', { count: chat.turnCount })}
                                </p>
                                {chat.excerpt && chat.excerpt !== chat.title && <p className="mt-1 break-words text-sm text-content-default">{chat.excerpt}</p>}
                                {!chat.mayOpen && <p className="mt-1 text-xs text-content-muted">{t('mine.chats.closed')}</p>}
                            </div>
                            <div className="flex shrink-0 gap-tight">
                                {chat.mayOpen && available && (
                                    <Button type="button" variant="secondary" size="sm" aria-label={`${t('mine.chats.open')}: ${chat.title}`} onClick={() => openChat(chat.id)}>
                                        {t('mine.chats.open')}
                                    </Button>
                                )}
                                <Button type="button" variant="ghost" size="sm" aria-label={t('mine.chats.deleteNamed', { title: chat.title })} onClick={() => deleteChat(chat.id)}>
                                    {t('mine.chats.delete')}
                                </Button>
                            </div>
                        </ShadedRow>
                    ))}
                </ul>
            )}
            {next !== undefined && (
                <Button type="button" variant="secondary" disabled={reading} onClick={() => void more(next)}>
                    {t('mine.chats.more')}
                </Button>
            )}
        </div>
    );
}
