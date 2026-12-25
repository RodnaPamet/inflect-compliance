'use client';

/**
 * One agent's memories, in a side sheet (agent memory, Step 9; D-MEM-4).
 *
 * Read through `GET …/admin/agents/:agentId/memories`, which audits each read
 * (`AGENT_MEMORIES_READ`, ids and a count). The text is rendered as React text,
 * never as markdown or HTML: an agent wrote it from what a run saw, or a person
 * typed it (D-MEM-12), which the entry says.
 *
 * A holder of `agent_memory.manage` deletes one memory with the Epic 67 undo
 * toast (the DELETE is sent when the window closes; Undo shows the row again).
 * The sheet may be closed by then, so the hidden ids and a failure live in the
 * page (`MemoryClient`), and a failure also raises an error toast. The same
 * holder deletes every memory of the agent after typing the agent's name.
 * Nothing here edits a memory: D-MEM-4. Everybody who may read the sheet may
 * also download the memories in use as a CSV file; it is fetched, not opened as
 * a link, so a refusal is said in words.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Download, Plus } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { FormField } from '@/components/ui/form-field';
import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge, type StatusBadgeVariant } from '@/components/ui/status-badge';
import { Switch } from '@/components/ui/switch';
import { Book2 } from '@inflect/ui/components/ui/icons/glyphs';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { apiErrorMessage } from '@/lib/api-error';
import { saveBlob } from '@/lib/save-blob';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import {
    agentMemoriesPath,
    exportMemoriesPath,
    memoriesFileName,
    MEMORY_KIND_LABEL_KEY,
    MEMORY_LIVE_LIMIT,
    memoryAlreadyGone,
    wipeConfirmed,
    type AgentMemoriesWire,
    type AgentMemoryWire,
    type AgentWithMemoriesWire,
} from './memory-ui';

const STATE_VARIANT: Record<AgentMemoryWire['state'], StatusBadgeVariant> = {
    LIVE: 'success',
    SUPERSEDED: 'neutral',
    EXPIRED: 'neutral',
};

const STATE_LABEL_KEY = {
    LIVE: 'memory.state.LIVE',
    SUPERSEDED: 'memory.state.SUPERSEDED',
    EXPIRED: 'memory.state.EXPIRED',
} as const;

/** Read by a stored string, which a later build may widen. */
const CATEGORY_LABEL_KEY: Readonly<Record<string, (typeof MEMORY_KIND_LABEL_KEY)[keyof typeof MEMORY_KIND_LABEL_KEY]>> =
    MEMORY_KIND_LABEL_KEY;

type Load =
    | { kind: 'loading' }
    | { kind: 'error'; message: string }
    | { kind: 'ready'; data: AgentMemoriesWire };

export function AgentMemorySheet({
    tenantSlug,
    agent,
    canManage,
    hidden,
    onHide,
    onUnhide,
    deleted,
    onDeleted,
    failure,
    onFailure,
    onClose,
    onChanged,
    onAddFacts,
    readAgain,
}: {
    tenantSlug: string;
    agent: AgentWithMemoriesWire;
    canManage: boolean;
    /** Memories deleted on screen, kept by the page so a reopened sheet leaves them out too. */
    hidden: ReadonlySet<string>;
    onHide: (memoryId: string) => void;
    onUnhide: (memoryId: string) => void;
    /** The hidden ones the server has deleted; any other may still be undone. */
    deleted: ReadonlySet<string>;
    onDeleted: (memoryId: string) => void;
    /** Why this agent's last delete failed, kept by the page. */
    failure: string | null;
    onFailure: (agentId: string, message: string | null) => void;
    onClose: () => void;
    /** A delete committed: the index reads its counts again. */
    onChanged: () => void;
    /** Open the starting facts dialog on this agent; null when it cannot be given any. */
    onAddFacts: (() => void) | null;
    /** Changes when facts were added to this agent: the sheet reads once more. */
    readAgain: number;
}) {
    const t = useTranslations('agents');
    const tCommon = useTranslations('common');
    const apiUrl = useTenantApiUrl();
    const triggerUndoToast = useToastWithUndo();
    const toast = useToast();
    const [history, setHistory] = useState(false);
    const [load, setLoad] = useState<Load>({ kind: 'loading' });
    const [wiping, setWiping] = useState(false);
    const [typed, setTyped] = useState('');
    const [wipeBusy, setWipeBusy] = useState(false);
    const [wipeError, setWipeError] = useState<string | null>(null);
    const [exporting, setExporting] = useState(false);

    // Sets state only after the request answers; the caller that changes what
    // is read (the history switch) shows the loading state itself. An answer
    // that is not the newest request's is dropped, so a slow one never replaces
    // the view that was asked for after it.
    const newestRead = useRef(0);
    const read = useCallback(async () => {
        const mine = ++newestRead.current;
        try {
            const res = await fetch(apiUrl(agentMemoriesPath(agent.agentId, history)));
            const body = await res.json().catch(() => null);
            if (mine !== newestRead.current) return;
            if (!res.ok) {
                setLoad({ kind: 'error', message: apiErrorMessage(body, t('memory.sheet.readFailed')) });
                return;
            }
            setLoad({ kind: 'ready', data: body as AgentMemoriesWire });
        } catch {
            if (mine !== newestRead.current) return;
            setLoad({ kind: 'error', message: t('memory.sheet.readFailed') });
        }
    }, [agent.agentId, apiUrl, history, t]);

    useEffect(() => {
        // The read sets state only once the request answers (after an await),
        // never synchronously in this effect.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        void read();
    }, [read, readAgain]);

    const deleteMemory = (memory: AgentMemoryWire) => {
        onFailure(agent.agentId, null);
        onHide(memory.id);
        triggerUndoToast({
            message: t('memory.sheet.deletedToast'),
            undoMessage: t('memory.sheet.undo'),
            action: async () => {
                const res = await fetch(
                    apiUrl(`${agentMemoriesPath(agent.agentId, false)}/${encodeURIComponent(memory.id)}`),
                    { method: 'DELETE' },
                ).catch(() => null);
                if (!res?.ok) {
                    const body = await res?.json().catch(() => null);
                    // Somebody deleted it first, "Delete all" included: it is gone.
                    if (!memoryAlreadyGone(body)) {
                        throw new Error(apiErrorMessage(body, t('memory.sheet.deleteFailed')));
                    }
                }
                onDeleted(memory.id);
                onChanged();
            },
            undoAction: () => onUnhide(memory.id),
            onError: (error) => {
                const message = error instanceof Error ? error.message : t('memory.sheet.deleteFailed');
                onUnhide(memory.id);
                onFailure(agent.agentId, message);
                // The sheet may be closed, or on another agent: the toast names this one.
                toast.error(t('memory.deleteFailedToast', { name: agent.name }), { description: message });
            },
        });
    };

    const exportMemories = async () => {
        setExporting(true);
        try {
            const res = await fetch(apiUrl(exportMemoriesPath(agent.agentId)));
            if (!res.ok) {
                toast.error(apiErrorMessage(await res.json().catch(() => null), t('memory.export.failed')));
                return;
            }
            saveBlob(await res.blob(), memoriesFileName(agent.name, new Date()));
        } catch {
            toast.error(t('memory.export.failed'));
        } finally {
            setExporting(false);
        }
    };

    const closeWipe = () => {
        if (wipeBusy) return;
        setWiping(false);
        setTyped('');
        setWipeError(null);
    };

    const wipe = async () => {
        if (!wipeConfirmed(typed, agent.name) || wipeBusy) return;
        setWipeBusy(true);
        setWipeError(null);
        try {
            const res = await fetch(apiUrl(agentMemoriesPath(agent.agentId, false)), { method: 'DELETE' });
            const body = await res.json().catch(() => null);
            if (!res.ok) {
                setWipeError(apiErrorMessage(body, t('memory.sheet.wipeFailed')));
                return;
            }
            setWiping(false);
            setTyped('');
            toast.success(t('memory.wipedToast', { name: agent.name, count: body?.deleted ?? agent.total }));
            onChanged();
            onClose();
        } catch {
            setWipeError(t('memory.sheet.wipeFailed'));
        } finally {
            setWipeBusy(false);
        }
    };

    const memories = load.kind === 'ready' ? load.data.memories.filter((m) => !hidden.has(m.id)) : [];
    /**
     * The file holds what the server holds, so it waits for a delete that may
     * still be undone. The rows on screen are newer than the index's count.
     */
    const canExport =
        load.kind !== 'loading' &&
        (agent.live > 0 || memories.some((m) => m.state === 'LIVE')) &&
        !(load.kind === 'ready' && load.data.memories.some((m) => hidden.has(m.id) && !deleted.has(m.id)));
    const title = t('memory.sheet.title', { name: agent.name });
    /** Replaced or expired memories the agent still holds, which the live view leaves out. */
    const notInUse = Math.max(0, agent.total - agent.live);

    return (
        <Sheet open onOpenChange={(next) => !next && !wipeBusy && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={t('memory.sheet.description')} />
            <Sheet.Body>
                <div className="space-y-default" data-testid="agent-memory-sheet">
                    <div className="flex flex-wrap items-center justify-between gap-compact">
                        <label className="flex items-center gap-compact text-sm text-content-default">
                            <Switch
                                checked={history}
                                onCheckedChange={(next: boolean) => {
                                    setLoad({ kind: 'loading' });
                                    setHistory(next);
                                }}
                                data-testid="agent-memory-history"
                                aria-label={t('memory.sheet.showHistory')}
                            />
                            {t('memory.sheet.showHistory')}
                        </label>
                        <Link
                            href={`/t/${tenantSlug}/agents/${agent.agentId}`}
                            className="text-sm text-content-link hover:underline"
                        >
                            {t('memory.sheet.openAgent')}
                        </Link>
                    </div>

                    {failure && (
                        <InlineNotice variant="error" icon={null} data-testid="agent-memory-delete-failed">
                            {failure}
                        </InlineNotice>
                    )}
                    {agent.live >= MEMORY_LIVE_LIMIT && (
                        <InlineNotice variant="warning" icon={null} data-testid="agent-memory-full">
                            {t('memory.sheet.full')}
                        </InlineNotice>
                    )}

                    {load.kind === 'loading' && (
                        <p className="text-sm text-content-muted" data-testid="agent-memory-loading">
                            {t('memory.sheet.loading')}
                        </p>
                    )}
                    {load.kind === 'error' && (
                        <InlineNotice variant="error" icon={null} data-testid="agent-memory-error">
                            {load.message}
                        </InlineNotice>
                    )}
                    {load.kind === 'ready' && load.data.truncated && (
                        <InlineNotice variant="warning" icon={null} data-testid="agent-memory-truncated">
                            {t('memory.sheet.truncated')}
                        </InlineNotice>
                    )}
                    {load.kind === 'ready' && memories.length === 0 && (
                        <EmptyState
                            icon={Book2}
                            title={t('memory.sheet.emptyTitle')}
                            description={
                                history
                                    ? t('memory.sheet.emptyHistoryDesc')
                                    : notInUse > 0
                                      ? t('memory.sheet.emptyLiveDesc', { count: notInUse })
                                      : t('memory.sheet.emptyDesc')
                            }
                        />
                    )}

                    {memories.length > 0 && (
                        <ul className="space-y-default" data-testid="agent-memory-list">
                            {memories.map((m) => (
                                <ShadedRow
                                    as="li"
                                    key={m.id}
                                    padding="none"
                                    className="space-y-compact p-default"
                                    data-testid={`agent-memory-${m.id}`}
                                >
                                    <div className="flex flex-wrap items-center gap-compact">
                                        <StatusBadge variant={STATE_VARIANT[m.state]} size="sm">
                                            {t(STATE_LABEL_KEY[m.state])}
                                        </StatusBadge>
                                        <StatusBadge variant="info" size="sm">
                                            {CATEGORY_LABEL_KEY[m.category] ? t(CATEGORY_LABEL_KEY[m.category]) : m.category}
                                        </StatusBadge>
                                    </div>
                                    {/* Plain text: an agent or a person wrote it. */}
                                    <p
                                        id={`agent-memory-text-${m.id}`}
                                        className="whitespace-pre-wrap break-words text-sm text-content-default"
                                    >
                                        {m.text}
                                    </p>
                                    <dl className="grid grid-cols-1 gap-x-default gap-y-tight text-xs text-content-muted sm:grid-cols-2">
                                        <div>
                                            <dt className="inline">{t('memory.sheet.remembered')}: </dt>
                                            <dd className="inline">{formatDateTime(m.createdAt)}</dd>
                                        </div>
                                        <div>
                                            <dt className="inline">{t('memory.sheet.expires')}: </dt>
                                            <dd className="inline">{formatDate(m.expiresAt)}</dd>
                                        </div>
                                        {m.subjectUserId !== null && (
                                            <div>
                                                <dt className="inline">{t('memory.sheet.about')}: </dt>
                                                <dd className="inline">
                                                    {m.subjectName ??
                                                        t(m.subjectIsMember ? 'memory.sheet.unnamedMember' : 'memory.sheet.formerMember')}
                                                </dd>
                                            </div>
                                        )}
                                        {m.addedByUserId !== null && (
                                            <div>
                                                <dt className="inline">{t('memory.sheet.addedBy')}: </dt>
                                                <dd className="inline">
                                                    {m.addedByName ??
                                                        t(m.addedByIsMember ? 'memory.sheet.unnamedMember' : 'memory.sheet.formerMember')}
                                                </dd>
                                            </div>
                                        )}
                                        {m.sourceRunId !== null && (
                                            <div>
                                                <dt className="inline">{t('memory.sheet.source')}: </dt>
                                                <dd className="inline">
                                                    <Link
                                                        href={`/t/${tenantSlug}/agents/runs/${m.sourceRunId}`}
                                                        className="text-content-link hover:underline"
                                                    >
                                                        {t('memory.sheet.sourceRun')}
                                                    </Link>
                                                </dd>
                                            </div>
                                        )}
                                    </dl>
                                    {canManage && (
                                        <div className="flex justify-end">
                                            <Button
                                                type="button"
                                                variant="ghost"
                                                size="sm"
                                                onClick={() => deleteMemory(m)}
                                                // Every button reads "Delete": the text says which memory.
                                                aria-describedby={`agent-memory-text-${m.id}`}
                                                data-testid={`agent-memory-delete-${m.id}`}
                                                text={t('memory.sheet.delete')}
                                            />
                                        </div>
                                    )}
                                </ShadedRow>
                            ))}
                        </ul>
                    )}
                </div>
            </Sheet.Body>
            <Sheet.Footer className="flex-wrap">
                <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    icon={<Download />}
                    onClick={() => void exportMemories()}
                    disabled={!canExport}
                    loading={exporting}
                    data-testid="agent-memory-export"
                    text={t('memory.export.open')}
                />
                {canManage && onAddFacts && (
                    <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        icon={<Plus />}
                        onClick={onAddFacts}
                        data-testid="agent-memory-add-facts"
                        text={t('memory.startingFacts.open')}
                    />
                )}
                {canManage && (
                    <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        onClick={() => setWiping(true)}
                        // The agent's own count, not the view's: replaced and
                        // expired memories are deleted too.
                        disabled={agent.total === 0}
                        data-testid="agent-memory-wipe-open"
                        text={t('memory.sheet.wipeOpen')}
                    />
                )}
            </Sheet.Footer>

            <Modal showModal={wiping} setShowModal={(o) => (o ? setWiping(true) : closeWipe())}>
                <Modal.Header title={t('memory.wipe.title', { name: agent.name })} />
                <Modal.Body>
                    <div className="space-y-default" data-testid="agent-memory-wipe-modal">
                        <p className="text-sm text-content-default">{t('memory.wipe.body')}</p>
                        <FormField label={t('memory.wipe.typeToConfirm', { name: agent.name })} required>
                            <Input
                                value={typed}
                                onChange={(e) => setTyped(e.target.value)}
                                autoComplete="off"
                                autoFocus
                                placeholder={agent.name}
                                data-testid="agent-memory-wipe-input"
                            />
                        </FormField>
                        {wipeError && (
                            <InlineNotice variant="error" icon={null}>
                                {wipeError}
                            </InlineNotice>
                        )}
                    </div>
                </Modal.Body>
                <Modal.Footer>
                    <Button type="button" variant="ghost" size="sm" onClick={closeWipe} text={tCommon('cancel')} />
                    <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        disabled={!wipeConfirmed(typed, agent.name) || wipeBusy}
                        onClick={() => void wipe()}
                        data-testid="agent-memory-wipe-commit"
                        text={t('memory.wipe.confirm')}
                    />
                </Modal.Footer>
            </Modal>
        </Sheet>
    );
}
