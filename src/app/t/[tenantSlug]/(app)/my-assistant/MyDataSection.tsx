'use client';

import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useSWRConfig } from 'swr';

import type { MyAssistant } from '@/app-layer/usecases/assistant-profile';
import { SettingRow } from '@/components/layout/SettingRow';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Heading } from '@/components/ui/typography';
import { saveBlob } from '@/lib/save-blob';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { copyText, keepsSomething, readEverything } from './my-copy';

/** All of it at once: a copy to keep, and the end of it. */
export function MyDataSection({ mine, onChange }: { mine: MyAssistant; onChange: (mine: MyAssistant) => void }) {
    const t = useTranslations('assistant');
    const apiUrl = useTenantApiUrl();
    const { mutate } = useSWRConfig();
    const [busy, setBusy] = useState(false);
    const [asking, setAsking] = useState(false);
    const [failed, setFailed] = useState<'download' | 'delete' | null>(null);

    async function download() {
        setBusy(true);
        setFailed(null);
        try {
            const { facts, turns } = await readEverything(apiUrl);
            const text = copyText(mine.instructions, facts, turns, {
                title: t('mine.data.copy.title', { date: formatDate(new Date()) }),
                instructions: t('mine.tabs.instructions'),
                memory: t('mine.tabs.memory'),
                chats: t('mine.tabs.chats'),
                nothing: t('mine.data.copy.nothing'),
                you: t('mine.data.copy.you'),
                assistant: t('mine.data.copy.assistant'),
                byAgent: t('mine.data.copy.byAgent'),
                closed: t('mine.data.copy.closed'),
                unnamed: t('mine.data.copy.unnamed'),
                when: formatDateTime,
            });
            saveBlob(new Blob([text], { type: 'text/plain;charset=utf-8' }), 'my-assistant.txt');
        } catch {
            setFailed('download');
        }
        setBusy(false);
    }

    async function deleteEverything() {
        setFailed(null);
        const res = await fetch(apiUrl('/assistant/profile'), { method: 'DELETE' }).catch(() => null);
        const now = res?.ok ? ((await res.json().catch(() => null)) as MyAssistant | null) : null;
        if (now === null) return setFailed('delete');
        // The other parts would show what they last read until they read again.
        await mutate((key) => typeof key === 'string' && key.includes('/assistant/'), undefined, { revalidate: false });
        onChange(now);
    }

    return (
        <section className="max-w-3xl space-y-default" data-testid="my-assistant-data">
            <div className="space-y-tight">
                <Heading level={2}>{t('mine.data.heading')}</Heading>
                <p className="text-sm text-content-muted">{t('mine.data.intro')}</p>
            </div>
            {failed !== null && <InlineNotice variant="error">{t(failed === 'download' ? 'mine.data.downloadFailed' : 'mine.data.deleteFailed')}</InlineNotice>}
            {keepsSomething(mine) ? (
                <>
                    <ShadedRow padding="xl">
                        <SettingRow
                            title={<span className="text-sm font-medium text-content-emphasis">{t('mine.data.downloadTitle')}</span>}
                            description={t('mine.data.downloadDescription')}
                            control={
                                <Button type="button" variant="secondary" disabled={busy} onClick={() => void download()} data-testid="my-assistant-download-all">
                                    {t(busy ? 'mine.data.preparing' : 'mine.data.download')}
                                </Button>
                            }
                        />
                    </ShadedRow>
                    <ShadedRow padding="xl">
                        <SettingRow
                            title={<span className="text-sm font-medium text-content-emphasis">{t('mine.data.deleteTitle')}</span>}
                            description={t('mine.data.deleteDescription')}
                            control={
                                <Button type="button" variant="secondary" disabled={busy} onClick={() => setAsking(true)} data-testid="my-assistant-delete-everything">
                                    {t('mine.data.delete')}
                                </Button>
                            }
                        />
                    </ShadedRow>
                </>
            ) : (
                <EmptyState size="sm" title={t('mine.data.emptyTitle')} description={t('mine.data.emptyDescription')} />
            )}
            <ConfirmDialog
                showModal={asking}
                setShowModal={setAsking}
                title={t('mine.data.confirmTitle')}
                description={t('mine.data.confirmBody')}
                tone="danger"
                confirmLabel={t('mine.data.delete')}
                cancelLabel={t('mine.data.cancel')}
                onConfirm={deleteEverything}
            />
            <p className="text-xs text-content-muted">{t('mine.data.privacy')}</p>
        </section>
    );
}
