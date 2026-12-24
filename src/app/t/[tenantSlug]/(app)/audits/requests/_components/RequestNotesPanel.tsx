'use client';
/**
 * The firm's notes on a request (Infleqt Audit 4Ue, #6448; owner decisions
 * 116-119), beside the description on the auditor's request page.
 *
 * A dated list, oldest first, each note with its author and time; the author
 * alone edits or deletes it. Firm only: the page renders this panel only when
 * the request read says the caller may see notes (`notesVisible`), and the
 * notes route asks again. Deleting gives a few seconds to undo (Epic 67).
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { ChevronDown } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Textarea } from '@/components/ui/textarea';
import { Heading } from '@/components/ui/typography';
import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { cn } from '@inflect/ui/lib/cn';

import { EVIDENCE_REQUESTS_ENDPOINT, refusalMessage, type RequestNoteRow, type RequestNotesPayload } from './request-types';
import { usePendingRemovals } from './use-pending-removals';

const NOTE_MAX = 4_000;

export function RequestNotesPanel({ requestId }: { requestId: string }) {
    const t = useTranslations('audits.evidenceRequests.notes');
    const toast = useToast();
    const triggerUndoToast = useToastWithUndo();
    const apiUrl = useTenantApiUrl();
    const base = `${EVIDENCE_REQUESTS_ENDPOINT}/${encodeURIComponent(requestId)}/notes`;
    const { data, error, isLoading, mutate } = useTenantSWR<RequestNotesPayload>(base);
    const [open, setOpen] = useState(true);
    const [draft, setDraft] = useState('');
    const [busy, setBusy] = useState(false);
    const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
    const [failure, setFailure] = useState<string | null>(null);

    const { hidden, ...removals } = usePendingRemovals(base);

    const notes = (data?.notes ?? []).filter((n) => !hidden.has(n.id));
    const writable = data?.writable ?? false;

    const send = async (url: string, method: 'POST' | 'PATCH', text: string): Promise<boolean> => {
        setBusy(true);
        setFailure(null);
        try {
            const res = await fetch(apiUrl(url), {
                method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ text }),
            });
            if (!res.ok) {
                setFailure(await refusalMessage(res, t('failed')));
                return false;
            }
            await mutate();
            return true;
        } catch {
            setFailure(t('failed'));
            return false;
        } finally {
            setBusy(false);
        }
    };

    const addNote = async () => {
        if (await send(base, 'POST', draft)) setDraft('');
    };

    const saveEdit = async () => {
        if (!editing) return;
        if (await send(`${base}/${encodeURIComponent(editing.id)}`, 'PATCH', editing.text)) setEditing(null);
    };

    const deleteNote = (note: RequestNoteRow) => {
        removals.begin(note.id);
        triggerUndoToast({
            message: t('deleted'),
            undoMessage: t('undo'),
            action: async () => {
                const res = await fetch(apiUrl(`${base}/${encodeURIComponent(note.id)}`), { method: 'DELETE' });
                if (!res.ok) throw new Error(await refusalMessage(res, t('failed')));
                // It stays hidden: a deleted note's id never comes back.
                await mutate();
            },
            undoAction: () => removals.show(note.id),
            onError: () => {
                removals.show(note.id);
                toast.error(t('failed'));
            },
        });
    };

    return (
        <section aria-labelledby="evidence-request-notes-heading" className="space-y-compact" data-testid="evidence-request-notes">
            <Heading level={3} as="h2" id="evidence-request-notes-heading">
                <button
                    type="button"
                    aria-expanded={open}
                    aria-controls="evidence-request-notes-body"
                    onClick={() => setOpen((v) => !v)}
                    className="flex min-h-6 items-center gap-compact rounded-sm text-left pointer-coarse:min-h-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                    <ChevronDown aria-hidden className={cn('size-4 shrink-0 text-content-muted transition-transform', !open && '-rotate-90')} />
                    {t('heading')}
                    {notes.length > 0 && (
                        <span className="rounded-full bg-bg-muted px-tight text-xs tabular-nums text-content-muted" data-note-count={notes.length}>
                            {notes.length}
                        </span>
                    )}
                </button>
            </Heading>
            {open && (
                <div id="evidence-request-notes-body" className="space-y-default text-sm">
                    <p className="text-xs text-content-muted">{t('firmOnly')}</p>
                    {error && <InlineNotice variant="error">{t('loadFailed')}</InlineNotice>}
                    {!error && !isLoading && notes.length === 0 && (
                        <p className="text-content-muted" id="evidence-request-notes-empty">
                            {t('empty')}
                        </p>
                    )}
                    {notes.length > 0 && (
                        <ul className="space-y-tight" id="evidence-request-notes-list">
                            {notes.map((note) => (
                                <ShadedRow as="li" padding="sm" key={note.id} data-note-id={note.id}>
                                    <div className="flex flex-wrap items-baseline gap-x-compact text-xs text-content-muted">
                                        <span className="font-medium text-content-emphasis">{note.authorName ?? t('someone')}</span>
                                        <span className="tabular-nums">{formatDateTime(note.createdAt)}</span>
                                        {note.editedAt && <span>{t('edited')}</span>}
                                    </div>
                                    {editing?.id === note.id ? (
                                        <div className="mt-tight space-y-tight">
                                            <FormField label={t('editLabel')}>
                                                <Textarea
                                                    id={`evidence-request-note-edit-${note.id}`}
                                                    value={editing.text}
                                                    maxLength={NOTE_MAX}
                                                    onChange={(e) => setEditing({ id: note.id, text: e.target.value })}
                                                    rows={3}
                                                />
                                            </FormField>
                                            <div className="flex flex-wrap gap-tight">
                                                <Button
                                                    size="sm"
                                                    variant="primary"
                                                    onClick={() => void saveEdit()}
                                                    disabled={busy || editing.text.trim() === ''}
                                                    id={`evidence-request-note-save-${note.id}`}
                                                >
                                                    {t('save')}
                                                </Button>
                                                <Button size="sm" variant="secondary" onClick={() => setEditing(null)} disabled={busy}>
                                                    {t('cancel')}
                                                </Button>
                                            </div>
                                        </div>
                                    ) : (
                                        <p className="mt-tight whitespace-pre-wrap text-content-default wrap-anywhere">{note.text}</p>
                                    )}
                                    {note.mine && writable && editing?.id !== note.id && (
                                        <div className="mt-tight flex flex-wrap gap-tight">
                                            <Button
                                                size="sm"
                                                variant="secondary"
                                                onClick={() => setEditing({ id: note.id, text: note.text })}
                                                id={`evidence-request-note-edit-button-${note.id}`}
                                            >
                                                {t('edit')}
                                            </Button>
                                            <Button
                                                size="sm"
                                                variant="secondary"
                                                onClick={() => deleteNote(note)}
                                                id={`evidence-request-note-delete-${note.id}`}
                                            >
                                                {t('delete')}
                                            </Button>
                                        </div>
                                    )}
                                </ShadedRow>
                            ))}
                        </ul>
                    )}
                    {failure && (
                        <InlineNotice variant="error" data-testid="evidence-request-notes-failure">
                            {failure}
                        </InlineNotice>
                    )}
                    {writable && (
                        <div className="space-y-tight">
                            <FormField label={t('addLabel')}>
                                <Textarea
                                    id="evidence-request-note-new"
                                    value={draft}
                                    maxLength={NOTE_MAX}
                                    onChange={(e) => setDraft(e.target.value)}
                                    placeholder={t('placeholder')}
                                    rows={3}
                                />
                            </FormField>
                            <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => void addNote()}
                                disabled={busy || draft.trim() === ''}
                                id="evidence-request-note-add"
                            >
                                {t('add')}
                            </Button>
                        </div>
                    )}
                    {data && !writable && <p className="text-xs text-content-muted">{t('readOnly')}</p>}
                </div>
            )}
        </section>
    );
}
