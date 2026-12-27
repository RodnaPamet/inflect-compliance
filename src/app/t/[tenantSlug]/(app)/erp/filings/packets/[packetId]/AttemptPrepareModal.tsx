'use client';

/**
 * Prepare the submission of an approved packet (Inflect Business P19): under
 * which power of attorney, and who answers for it. Nothing is sent. A file
 * НАП asked for has no day in the law, so its day is asked for first.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import type { FilingPacketDetailWire, NapAuthorityWire } from '@/lib/erp/filing/filing-ui';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import { formatDate } from '@inflect/ui/lib/format-date';
import { CloseFormModal } from '../../../close/CloseFormModal';
import { ChoiceField, DayField } from '../../../tax/fields';
import { useFilingSend } from '../../use-filing-send';
import { OwnerField } from './OwnerField';

export function AttemptPrepareModal({
    detail,
    authorities,
    userId,
    onClose,
    onStale,
    onDone,
}: {
    detail: FilingPacketDetailWire;
    authorities: readonly NapAuthorityWire[];
    userId: string;
    onClose: () => void;
    onStale: () => void;
    onDone: () => void;
}) {
    const t = useTranslations('modules');
    const { saving, error, setError, send } = useFilingSend(onStale);
    const [commandId, setCommandId] = useState(() => newErpCommandId('attempt'));
    const [authorityId, setAuthorityId] = useState(authorities.length === 1 ? authorities[0].id : '');
    const [ownerUserId, setOwnerUserId] = useState<string | null>(userId || null);
    const [deadline, setDeadline] = useState('');
    const asksDay = detail.deadline === null && detail.filing === null;
    // Another choice is another submission, so it takes an id of its own.
    const change = <T,>(set: (value: T) => void) => (value: T) => {
        set(value);
        setCommandId(newErpCommandId('attempt'));
    };

    async function submit() {
        if (!authorityId) return setError(t('erp.filings.need.authority'));
        if (!ownerUserId) return setError(t('erp.filings.need.owner'));
        const { bookId, filingService: service, periodLabel, id: packetId } = detail.packet;
        if (asksDay) {
            if (!deadline) return setError(t('erp.filings.need.deadline'));
            // Repeating it for the same period returns the obligation already kept.
            if (!(await send('/erp/filings', { bookId, service, periodLabel, deadline }))) return;
        }
        if (await send('/erp/filings/attempts', { packetId, authorityId, ownerUserId, commandId })) onDone();
    }

    return (
        <CloseFormModal
            id="erp-attempt-prepare"
            title={t('erp.filings.attempt.prepareTitle')}
            description={t('erp.filings.attempt.prepareDescription')}
            confirmLabel={t('erp.filings.packet.step.prepareAttempt')}
            disabled={authorities.length === 0}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            {authorities.length === 0 ? (
                <InlineNotice variant="warning" id="erp-attempt-no-authority">
                    {t('erp.filings.attempt.authorityMissing')}
                </InlineNotice>
            ) : (
                <ChoiceField
                    id="erp-attempt-authority"
                    label={t('erp.filings.attempt.authority')}
                    description={t('erp.filings.attempt.authorityHint')}
                    options={authorities.map((a) => ({ value: a.id, label: `${a.representativeRef} (${formatDate(a.validTo)})` }))}
                    value={authorityId}
                    onChange={change(setAuthorityId)}
                />
            )}
            <OwnerField id="erp-attempt-owner" value={ownerUserId} onChange={change(setOwnerUserId)} />
            {asksDay && <DayField id="erp-attempt-deadline" label={t('erp.filings.attempt.deadline')} description={t('erp.filings.attempt.deadlineHint')} value={deadline} onChange={setDeadline} />}
        </CloseFormModal>
    );
}
