'use client';

/**
 * Log how an approved offer was presented (Inflect Business P06.3c): the
 * channel, when, to whom and a note, and for a customer link which one. The
 * first entry on an approved revision is also its PRESENT decision, made by
 * the server in the same step; later entries add to the log.
 *
 * Nothing is sent from here: the log records what the seller did themselves.
 * The entry names the content hash of the revision on screen and one command
 * id per opening, so a stale page is refused and a retry logs once.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Textarea } from '@/components/ui/textarea';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { crmSend } from '@/lib/crm/send';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useCrmT } from '../_shared/use-crm-ui';
import { instantOf, newQuoteCommandId, nowFields, QUOTE_PRESENTATION_CHANNEL_VALUES, type QuoteLinkWire } from './quote-ui';

interface Draft {
    channel: string | null;
    day: string;
    time: string;
    presentedToName: string;
    note: string;
    linkId: string | null;
}

function freshDraft(): Draft {
    const now = nowFields();
    return { channel: null, day: now.day, time: now.time, presentedToName: '', note: '', linkId: null };
}

/** The entry as the API takes it, or the key of what is missing. */
export function presentationBody(
    draft: Draft,
    expectedHash: string,
    commandId: string,
): { ok: true; body: Record<string, unknown> } | { ok: false; missing: 'channel' | 'time' } {
    if (!draft.channel) return { ok: false, missing: 'channel' };
    const presentedAt = instantOf(draft.day, draft.time);
    if (!presentedAt) return { ok: false, missing: 'time' };
    return {
        ok: true,
        body: {
            commandId,
            expectedHash,
            channel: draft.channel,
            presentedAt,
            ...(draft.presentedToName.trim() ? { presentedToName: draft.presentedToName.trim() } : {}),
            ...(draft.note.trim() ? { note: draft.note.trim() } : {}),
            ...(draft.channel === 'LINK' && draft.linkId ? { linkId: draft.linkId } : {}),
        },
    };
}

export function QuotePresentationModal({
    revision,
    liveLinks,
    open,
    onClose,
    onDone,
}: {
    revision: { id: string; contentHash: string };
    /** The revision's customer links still live, for an entry made through one. */
    liveLinks: readonly QuoteLinkWire[];
    open: boolean;
    onClose: () => void;
    onDone: () => void;
}) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const [draft, setDraft] = useState<Draft>(freshDraft);
    const [commandId, setCommandId] = useState<string>(() => newQuoteCommandId('crm-quote-present'));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [wasOpen, setWasOpen] = useState(false);

    if (open && !wasOpen) {
        setWasOpen(true);
        setDraft(freshDraft());
        setCommandId(newQuoteCommandId('crm-quote-present'));
        setError(null);
    }
    if (!open && wasOpen) setWasOpen(false);

    const channelOptions: ComboboxOption[] = QUOTE_PRESENTATION_CHANNEL_VALUES.map((c) => ({ value: c, label: t(`crm.quotes.channel.${c}`) }));
    const linkOptions: ComboboxOption[] = liveLinks.map((l) => ({
        value: l.id,
        label: t('crm.quotes.presentation.linkOption', { language: t(`crm.quotes.locale.${l.locale}`), made: formatDateTime(l.createdAt) }),
    }));

    async function submit() {
        const built = presentationBody(draft, revision.contentHash, commandId);
        if (!built.ok) {
            setError(t(`crm.quotes.presentation.need.${built.missing}`));
            return;
        }
        setSaving(true);
        setError(null);
        const result = await crmSend(apiUrl(`/crm/quote-revisions/${revision.id}/presentations`), 'POST', built.body, t('crm.quotes.presentation.failed'));
        setSaving(false);
        if (!result.ok) {
            setError(result.message);
            return;
        }
        onDone();
    }

    const title = t('crm.quotes.presentation.title');
    const description = t('crm.quotes.presentation.description');
    return (
        <Modal
            showModal={open}
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={title}
            description={description}
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="space-y-default">
                    <FormField label={t('crm.quotes.field.channel')} required>
                        <Combobox
                            hideSearch
                            id="crm-quote-presentation-channel"
                            options={channelOptions}
                            selected={channelOptions.find((o) => o.value === draft.channel) ?? null}
                            setSelected={(o) => setDraft((d) => ({ ...d, channel: o?.value ?? null }))}
                            matchTriggerWidth
                            buttonProps={{ className: 'w-full' }}
                            caret
                        />
                    </FormField>
                    {draft.channel === 'LINK' && linkOptions.length > 0 && (
                        <FormField label={t('crm.quotes.field.link')}>
                            <Combobox
                                hideSearch
                                id="crm-quote-presentation-link"
                                options={linkOptions}
                                selected={linkOptions.find((o) => o.value === draft.linkId) ?? null}
                                setSelected={(o) => setDraft((d) => ({ ...d, linkId: o?.value ?? null }))}
                                matchTriggerWidth
                                buttonProps={{ className: 'w-full' }}
                                caret
                            />
                        </FormField>
                    )}
                    <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                        <FormField label={t('crm.quotes.field.presentedOn')} required>
                            <DatePicker
                                id="crm-quote-presentation-day"
                                className="w-full"
                                align="start"
                                value={parseYMD(draft.day)}
                                onChange={(next) => setDraft((d) => ({ ...d, day: toYMD(next) ?? '' }))}
                            />
                        </FormField>
                        <FormField label={t('crm.quotes.field.presentedAt')} required>
                            <Input
                                id="crm-quote-presentation-time"
                                type="time"
                                value={draft.time}
                                onChange={(e) => setDraft((d) => ({ ...d, time: e.target.value }))}
                            />
                        </FormField>
                    </div>
                    <FormField label={t('crm.quotes.field.presentedTo')}>
                        <Input
                            id="crm-quote-presentation-to"
                            value={draft.presentedToName}
                            onChange={(e) => setDraft((d) => ({ ...d, presentedToName: e.target.value }))}
                            maxLength={200}
                        />
                    </FormField>
                    <FormField label={t('crm.quotes.field.note')}>
                        <Textarea
                            id="crm-quote-presentation-note"
                            value={draft.note}
                            onChange={(e) => setDraft((d) => ({ ...d, note: e.target.value }))}
                            rows={3}
                            maxLength={2000}
                        />
                    </FormField>
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="crm-quote-presentation-error">
                            {error}
                        </p>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('crm.common.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="crm-quote-presentation-confirm">
                        {t('crm.quotes.presentation.confirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
