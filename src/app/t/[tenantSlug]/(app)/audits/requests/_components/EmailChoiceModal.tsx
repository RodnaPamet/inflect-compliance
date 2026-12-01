'use client';

/**
 * "Email the people asked?" — asked every time evidence requests are opened
 * (owner decision 10.6, 2026-12-01).
 *
 * Two explicit answers, Send email and Skip email; skipping suppresses only the
 * email, never the opening. Closing the dialog any other way (Back, Escape, the
 * backdrop) opens nothing. That is why it is not a ConfirmDialog, whose cancel
 * also fires on Escape and so could not tell Skip from changing your mind.
 */
import { useTranslations } from 'next-intl';

import { RequestDialog } from './RequestDialog';

export function EmailChoiceModal({
    open,
    count,
    busy,
    onChoose,
    onClose,
}: {
    open: boolean;
    /** How many requests this act opens. */
    count: number;
    busy?: boolean;
    onChoose: (notifyByEmail: boolean) => void;
    onClose: () => void;
}) {
    const t = useTranslations('audits');
    return (
        <RequestDialog
            open={open}
            idPrefix="evidence-request-email"
            title={t('evidenceRequests.email.title')}
            body={t('evidenceRequests.email.body', { count })}
            busy={busy}
            onClose={onClose}
            secondary={{ label: t('evidenceRequests.email.skip'), onClick: () => onChoose(false), id: 'evidence-request-email-skip' }}
            primary={{ label: t('evidenceRequests.email.send'), onClick: () => onChoose(true), id: 'evidence-request-email-send' }}
        />
    );
}
