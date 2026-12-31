'use client';

/**
 * A held file's two acts on its row (Islestone module A32c; Islestone's
 * `HeldFileActions.tsx` and `use-held-file-actions.ts`, sub-phase 4.4c, same
 * licensor; its owner decisions 462 and 520): "Check again" and "Allow this
 * file", each only where the server said so (`recheckable`, `allowable`).
 * Loaded on demand by `AttachmentList`: a held file is rare, so its buttons and
 * the owner's dialog stay out of every page's first load. Neither is a removal,
 * so neither goes through the undo toast.
 */
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { SettingsFormModal } from '@/components/pm/settings/SettingsFormModal';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import { Textarea } from '@/components/ui/textarea';
import { ApiClientError, pmSend } from '@/lib/pm/data/api-client';
import { ALLOW_REASON_MAX, ALLOW_REASON_MIN, type AttachmentData } from '@/lib/pm/files/attachments';

import { useFileUrls } from '../data/file-paths';

export function HeldFileActions({ attachment, onChanged }: { attachment: AttachmentData; /** The file changed, or will: read its list again. */ onChanged: () => void }) {
    const tHeld = useTranslations('modules.pm.workItems.attachments');
    const urls = useFileUrls();
    const toast = useToast();
    const [allowing, setAllowing] = useState(false);
    const [asking, setAsking] = useState(false);
    const [reason, setReason] = useState('');
    const name = attachment.fileName;
    const refusal = (err: unknown, fallback: string) => (err instanceof ApiClientError && err.reason ? err.reason : fallback);

    const recheck = async () => {
        setAsking(true);
        try {
            await pmSend('POST', urls.act(attachment.id, 'recheck'), {});
            toast.success(tHeld('recheckQueued', { name }));
            onChanged();
        } catch (err) {
            toast.error(refusal(err, tHeld('recheckFailed')));
        }
        setAsking(false);
    };
    const allow = async (): Promise<string | null> => {
        const said = reason.trim();
        if (said.length < ALLOW_REASON_MIN) return tHeld('allowReasonShort', { min: ALLOW_REASON_MIN });
        try {
            await pmSend('POST', urls.act(attachment.id, 'allow'), { reason: said });
        } catch (err) {
            return refusal(err, tHeld('allowFailed'));
        }
        toast.success(tHeld('allowedDone', { name }));
        onChanged();
        return null;
    };

    return (
        <>
            {attachment.recheckable && <Button variant="ghost" size="sm" text={tHeld('recheck')} aria-label={tHeld('recheckNamed', { name })} disabled={asking} onClick={() => void recheck()} />}
            {attachment.allowable && <Button variant="ghost" size="sm" text={tHeld('allow')} aria-label={tHeld('allowNamed', { name })} onClick={() => setAllowing(true)} />}
            <SettingsFormModal
                open={allowing}
                onOpenChange={(open) => {
                    setAllowing(open);
                    if (!open) setReason('');
                }}
                title={tHeld('allow')}
                description={tHeld('allowDescription', { name })}
                submitLabel={tHeld('allow')}
                onSubmit={allow}
            >
                <FormField label={tHeld('allowReason')} description={tHeld('allowReasonHint', { min: ALLOW_REASON_MIN })} required>
                    <Textarea id="pm-allow-file-reason" value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={ALLOW_REASON_MAX} />
                </FormField>
            </SettingsFormModal>
        </>
    );
}
