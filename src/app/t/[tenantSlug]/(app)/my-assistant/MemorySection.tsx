'use client';

import { formatDate } from '@inflect/ui/lib/format-date';
import { useTranslations } from 'next-intl';
import { useState, type Dispatch, type SetStateAction } from 'react';

import type { MyAssistant } from '@/app-layer/usecases/assistant-profile';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorState } from '@/components/ui/error-state';
import { useToastWithUndo } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Heading } from '@/components/ui/typography';
import { apiGet } from '@/lib/api-client';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { saveBlob } from '@/lib/save-blob';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { AddMemoriesDialog } from './AddMemoriesDialog';
import { EditMemoryDialog } from './EditMemoryDialog';
import { MEMORIES, type MemoriesWire, type MemoryWire } from './memory-wire';
import { OwnSwitch } from './OwnSwitch';

/** What the assistant remembers about the person: read it, add to it, correct it, take it away. */
export function MemorySection({ mine, visits, onChange }: { mine: MyAssistant; visits: number; onChange: Dispatch<SetStateAction<MyAssistant>> }) {
    const t = useTranslations('assistant');
    const apiUrl = useTenantApiUrl();
    const triggerUndoToast = useToastWithUndo();
    // Another key once the assistant's window has closed over this page: something may have been remembered there.
    const path = visits === 0 ? MEMORIES : `${MEMORIES}?visit=${visits}`;
    const { data, error, mutate } = useTenantSWR<MemoriesWire>(path);
    const [adding, setAdding] = useState(false);
    const [editing, setEditing] = useState<MemoryWire | null>(null);
    const [asking, setAsking] = useState(false);
    const [failed, setFailed] = useState(false);

    const allowed = mine.available && mine.memoryAllowed;
    const canWrite = allowed && mine.usesMemory;
    const facts = data?.facts ?? [];

    async function refresh() {
        // Asked of the server here: with another part of the page shown nothing reads this list, and `mutate()` alone gives the old one.
        // A list that cannot be read is no reason to say that what was just done failed.
        const now = await mutate(() => apiGet<MemoriesWire>(apiUrl(path)), { revalidate: false }).catch(() => mutate());
        if (now) onChange((was) => ({ ...was, hasMemories: now.facts.length > 0 }));
    }

    const deleteOne = ({ id }: MemoryWire) => {
        setFailed(false);
        triggerUndoToast({
            // However the list is read again meanwhile, on another part of the page and back included.
            removedFrom: [
                {
                    key: (key: string) => key === apiUrl(MEMORIES) || key.startsWith(`${apiUrl(MEMORIES)}?`),
                    without: (list: MemoriesWire) => ({ ...list, facts: list.facts.filter((fact) => fact.id !== id) }),
                },
            ],
            message: t('mine.memory.deleted'),
            undoMessage: t('mine.memory.undo'),
            action: async () => {
                const res = await fetch(apiUrl(`${MEMORIES}/${id}`), { method: 'DELETE' });
                if (!res.ok) throw new Error('delete failed');
                await refresh();
            },
            onError: () => setFailed(true),
        });
    };

    async function deleteAll() {
        setFailed(false);
        const res = await fetch(apiUrl(MEMORIES), { method: 'DELETE' }).catch(() => null);
        if (res?.ok) await refresh();
        else setFailed(true);
    }

    return (
        <section className="max-w-3xl space-y-default" data-testid="my-assistant-memory">
            <div className="space-y-tight">
                <Heading level={2}>{t('mine.memory.heading')}</Heading>
                <p className="text-sm text-content-muted">{t('mine.memory.intro')}</p>
            </div>

            {allowed ? (
                <OwnSwitch mine={mine} onChange={onChange} field="usesMemory" title={t('mine.memory.switch')} description={t('mine.memory.switchDescription')} />
            ) : (
                <InlineNotice variant="info" data-testid="my-assistant-memory-off">
                    {t(mine.hasMemories ? 'mine.memory.offKept' : 'mine.memory.off')}
                </InlineNotice>
            )}
            {failed && <InlineNotice variant="error">{t('mine.memory.deleteFailed')}</InlineNotice>}

            {error ? (
                <ErrorState title={t('mine.memory.loadFailed')} onRetry={() => void mutate()} />
            ) : data === undefined ? null : (
                <>
                    <div className="flex flex-wrap items-center justify-between gap-tight">
                        <p className="text-sm text-content-muted">
                            {t('mine.memory.room', { count: facts.length, max: data.maxFacts, percent: Math.min(100, Math.ceil((data.chars / data.maxChars) * 100)) })}
                        </p>
                        <div className="flex flex-wrap gap-tight">
                            {facts.length > 0 && (
                                <Button
                                    type="button"
                                    variant="secondary"
                                    onClick={() => saveBlob(new Blob([`${facts.map((f) => f.text).join('\n')}\n`], { type: 'text/plain;charset=utf-8' }), 'assistant-memory.txt')}
                                >
                                    {t('mine.memory.download')}
                                </Button>
                            )}
                            {canWrite && (
                                <Button type="button" variant="secondary" onClick={() => setAdding(true)} data-testid="my-assistant-add-memories">
                                    {t('mine.memory.add')}
                                </Button>
                            )}
                        </div>
                    </div>
                    {facts.length === 0 ? (
                        <EmptyState size="sm" title={t('mine.memory.emptyTitle')} description={t(canWrite ? 'mine.memory.emptyDescription' : 'mine.memory.emptyDescriptionOff')} />
                    ) : (
                        <>
                            <ul className="space-y-compact" data-testid="my-assistant-memory-list">
                                {facts.map((fact) => (
                                    <ShadedRow as="li" key={fact.id} padding="lg" className="flex flex-wrap items-start justify-between gap-tight">
                                        <div className="min-w-0 flex-1 basis-60">
                                            <p className="break-words text-sm text-content-emphasis">{fact.text}</p>
                                            <p className="text-xs text-content-muted">{t(fact.learned ? 'mine.memory.learned' : 'mine.memory.written', { date: formatDate(fact.savedAt) })}</p>
                                        </div>
                                        <div className="flex shrink-0 gap-tight">
                                            {canWrite && (
                                                <Button type="button" variant="ghost" size="sm" aria-label={t('mine.memory.editNamed', { text: fact.text })} onClick={() => setEditing(fact)}>
                                                    {t('mine.memory.edit')}
                                                </Button>
                                            )}
                                            <Button type="button" variant="ghost" size="sm" aria-label={t('mine.memory.deleteNamed', { text: fact.text })} onClick={() => deleteOne(fact)}>
                                                {t('mine.memory.delete')}
                                            </Button>
                                        </div>
                                    </ShadedRow>
                                ))}
                            </ul>
                            <Button type="button" variant="secondary" onClick={() => setAsking(true)} data-testid="my-assistant-forget-all">
                                {t('mine.memory.deleteAll')}
                            </Button>
                        </>
                    )}
                </>
            )}

            <ConfirmDialog
                showModal={asking}
                setShowModal={setAsking}
                title={t('mine.memory.deleteAllTitle')}
                description={t('mine.memory.deleteAllBody')}
                tone="danger"
                confirmLabel={t('mine.memory.deleteAll')}
                cancelLabel={t('mine.memory.cancel')}
                onConfirm={deleteAll}
            />
            {adding && <AddMemoriesDialog onClose={() => setAdding(false)} onAdded={() => void refresh()} />}
            {editing !== null && <EditMemoryDialog memory={editing} onClose={() => setEditing(null)} onSaved={() => void refresh()} />}

            <p className="text-xs text-content-muted">{t('mine.memory.privacy')}</p>
        </section>
    );
}
