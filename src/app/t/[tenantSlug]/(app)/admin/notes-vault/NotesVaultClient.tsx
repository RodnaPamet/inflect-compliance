'use client';

/**
 * The notes vault page. What the vault holds comes first, then an import that
 * was left open, then the steps of a new one, which are offered only while
 * document search covers notes. Deleting the vault, and cancelling an import,
 * are offered whether or not it does.
 */
import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';

import { PageHeader } from '@/components/layout/PageHeader';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantHref } from '@/lib/tenant-context-provider';

import { CancelImport } from './CancelImport';
import { ImportFlow } from './ImportFlow';
import { NOT_SEARCHABLE_KEY, type VaultView } from './notes-vault-ui';
import { VaultCard } from './VaultCard';

const ASK_AGAIN_MS = 5_000;
/** How long the page asks whether search has read the notes. The work goes on without it. */
const ASK_FOR_MS = 5 * 60_000;

export function NotesVaultClient({ initial }: { readonly initial: VaultView }) {
    const t = useTranslations('admin');
    const tenantHref = useTenantHref();
    const [running, setRunning] = useState<string | null>(null);
    /** Imports this page ran or cancelled. Until the vault is read again it can still call one of them open. */
    const [own, setOwn] = useState<readonly string[]>([]);
    /** `focus`: the button that led here is gone, so the keyboard goes on from the sentence. */
    const [notice, setNotice] = useState<{ readonly text: string; readonly focus: boolean } | null>(null);
    const noticeBox = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (notice?.focus) noticeBox.current?.focus();
    }, [notice]);
    /** A deleted vault takes the result of the last import off the page. */
    const [deletions, setDeletions] = useState(0);
    const { data, error, mutate } = useTenantSWR<VaultView>('/admin/notes-vault', { fallbackData: initial, revalidateOnMount: false });
    const { search, vault } = data ?? initial;

    const reading = search.searchable && vault !== null && vault.openImport === null && vault.indexed < vault.notes;
    const finishedAt = vault?.lastImport?.finishedAt;
    const [slow, setSlow] = useState(false);
    useEffect(() => {
        if (!reading) return;
        const asking = setInterval(() => {
            if (!document.hidden) void mutate();
        }, ASK_AGAIN_MS);
        const enough = setTimeout(() => {
            clearInterval(asking);
            setSlow(true);
        }, ASK_FOR_MS);
        return () => {
            clearInterval(asking);
            clearTimeout(enough);
            setSlow(false);
        };
    }, [reading, finishedAt, mutate]);

    const changed = async (sentence: string | null) => {
        setNotice(sentence === null ? null : { text: sentence, focus: false });
        await mutate();
    };
    const left = vault?.openImport && !own.includes(vault.openImport.importId) ? vault.openImport : null;

    return (
        <div className="space-y-section" data-testid="admin-notes-vault">
            <PageHeader
                breadcrumbs={[
                    { label: t('crumb.dashboard'), href: tenantHref('/dashboard') },
                    { label: t('crumb.admin'), href: tenantHref('/admin') },
                    { label: t('notesVault.title') },
                ]}
                back={{ smart: true }}
                title={t('notesVault.title')}
                description={t('notesVault.description')}
            />

            {notice !== null && (
                <div ref={noticeBox} tabIndex={-1} className="outline-none">
                    <InlineNotice variant="success" onDismiss={() => setNotice(null)} data-testid="notes-vault-notice">
                        {notice.text}
                    </InlineNotice>
                </div>
            )}
            {error && (
                <InlineNotice variant="warning" data-testid="notes-vault-stale">
                    <span className="flex flex-wrap items-center gap-compact">
                        {t('notesVault.stale')}
                        <Button variant="secondary" size="sm" onClick={() => void mutate()}>
                            {t('notesVault.again')}
                        </Button>
                    </span>
                </InlineNotice>
            )}
            {!search.searchable && (
                <InlineNotice variant="info" title={t('notesVault.closed.title')} data-testid="notes-vault-closed">
                    {t(NOT_SEARCHABLE_KEY[search.why])}
                </InlineNotice>
            )}

            <VaultCard
                view={{ search, vault }}
                reading={reading}
                slow={slow}
                mayDelete={running === null}
                onDeleted={async () => {
                    setDeletions((n) => n + 1);
                    setNotice({ text: t('notesVault.delete.done'), focus: true });
                    await mutate({ search, vault: null });
                }}
            />

            {left && (
                <InlineNotice variant="warning" title={t('notesVault.open.title')} data-testid="notes-vault-open-import">
                    <div className="space-y-default">
                        <p>
                            {t('notesVault.open.progress', { received: left.received, expected: left.expected })}{' '}
                            {left.startedAt !== null && t('notesVault.open.startedAt', { date: formatDateTime(left.startedAt) })}{' '}
                            {left.stored > 0 && t('notesVault.open.stored', { count: left.stored })}
                        </p>
                        <p>
                            {t('notesVault.open.cannotContinue')}{' '}
                            {t(search.searchable ? 'notesVault.open.cancelOrReplace' : 'notesVault.open.cancelOnly')}
                        </p>
                        <CancelImport
                            importId={left.importId}
                            onStopped={async (sentence) => {
                                setOwn([...own, left.importId]);
                                setNotice({ text: sentence, focus: true });
                                await mutate();
                            }}
                        />
                    </div>
                </InlineNotice>
            )}

            {(search.searchable || running !== null) && (
                <ImportFlow
                    key={deletions}
                    heldNotes={vault?.notes ?? 0}
                    onRunning={(importId) => {
                        setRunning(importId);
                        if (importId !== null) setOwn((ids) => [...ids, importId]);
                    }}
                    onChanged={changed}
                />
            )}
        </div>
    );
}
