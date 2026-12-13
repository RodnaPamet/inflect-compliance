'use client';

/**
 * A CRM record's timeline (Inflect Business P03.2b): what happened to a lead,
 * an account or a person, newest first, and the notes people left. The
 * timeline is append-only on the server, so nothing here edits or removes an
 * entry. A note is plain text, rendered as text.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { FormField } from '@/components/ui/form-field';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Textarea } from '@/components/ui/textarea';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { crmSend, type CrmTimelineRow } from './crm-ui';
import { useCrmT, useMemberName } from './use-crm-ui';

export function TimelinePanel({
    entries,
    capped,
    notePath,
    onNoteAdded,
}: {
    entries: CrmTimelineRow[];
    /** More entries exist than are shown. */
    capped: boolean;
    /** The API path a note is added through, or null when the caller may not add one. */
    notePath: string | null;
    onNoteAdded: () => void;
}) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const actorName = useMemberName(t('crm.common.unknownMember'));
    const [text, setText] = useState('');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function addNote() {
        if (!notePath || !text.trim()) return;
        setSaving(true);
        setError(null);
        const result = await crmSend(apiUrl(notePath), 'POST', { text: text.trim() }, t('crm.timeline.noteFailed'));
        setSaving(false);
        if (!result.ok) {
            setError(result.message);
            return;
        }
        setText('');
        onNoteAdded();
    }

    return (
        <div className="space-y-default" data-testid="crm-timeline">
            {notePath && (
                <Card className="space-y-compact">
                    <FormField label={t('crm.timeline.noteLabel')}>
                        <Textarea id="crm-timeline-note" value={text} onChange={(e) => setText(e.target.value)} rows={3} maxLength={10_000} />
                    </FormField>
                    {error && (
                        <p className="text-sm text-content-error" role="alert">
                            {error}
                        </p>
                    )}
                    <div className="flex justify-end">
                        <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => void addNote()}
                            disabled={saving || !text.trim()}
                            loading={saving}
                            id="crm-timeline-note-add"
                        >
                            {t('crm.timeline.addNote')}
                        </Button>
                    </div>
                </Card>
            )}
            {entries.length === 0 ? (
                <EmptyState title={t('crm.timeline.emptyTitle')} description={t('crm.timeline.emptyDesc')} />
            ) : (
                <ol className="space-y-compact" aria-label={t('crm.timeline.title')}>
                    {entries.map((e) => (
                        <ShadedRow as="li" key={e.id} data-testid={`crm-timeline-${e.kind}`}>
                            <div className="flex flex-wrap items-baseline justify-between gap-tight">
                                <span className="text-sm font-medium text-content-emphasis">{t(`crm.timeline.kind.${e.kind}`)}</span>
                                <span className="text-xs text-content-muted">{formatDateTime(e.createdAt)}</span>
                            </div>
                            {e.body && <p className="mt-tight whitespace-pre-wrap break-words text-sm text-content-default">{e.body}</p>}
                            {e.actorUserId && (
                                <p className="mt-tight text-xs text-content-muted">{t('crm.timeline.by', { name: actorName(e.actorUserId) ?? '' })}</p>
                            )}
                        </ShadedRow>
                    ))}
                </ol>
            )}
            {capped && <p className="text-xs text-content-muted">{t('crm.timeline.capped', { count: entries.length })}</p>}
        </div>
    );
}
