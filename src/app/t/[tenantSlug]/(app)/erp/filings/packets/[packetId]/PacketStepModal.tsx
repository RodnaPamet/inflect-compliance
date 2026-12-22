'use client';

/** Send a packet for approval, return it, or withdraw it (Inflect Business P19), saying what each does. */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ERP_PACKET_WITHDRAW_CODES } from '@/lib/erp/filing/contract';
import { filingPacketPath, type FilingPacketWire } from '@/lib/erp/filing/filing-ui';
import { CloseFormModal } from '../../../close/CloseFormModal';
import { ChoiceField } from '../../../tax/fields';
import { useFilingSend } from '../../use-filing-send';

const STALE = ['ERP_FILING_PACKET_STATE'];

export function PacketStepModal({
    packet,
    step,
    onClose,
    onStale,
    onDone,
}: {
    packet: FilingPacketWire;
    step: 'submit' | 'returnToPreparer' | 'withdraw';
    onClose: () => void;
    onStale: () => void;
    onDone: () => void;
}) {
    const t = useTranslations('modules');
    const { saving, error, setError, send } = useFilingSend(onStale, STALE);
    const [code, setCode] = useState('');

    async function submit() {
        if (step === 'withdraw' && !code) return setError(t('erp.filings.need.reason'));
        const expectedVersion = packet.version;
        const [path, body] =
            step === 'submit' ? ['submit', { expectedVersion }] : step === 'withdraw' ? ['withdraw', { expectedVersion, code }] : ['decision', { decision: 'RETURN', expectedVersion }];
        if (await send(`${filingPacketPath(packet.id)}/${path}`, body)) onDone();
    }

    return (
        <CloseFormModal
            id="erp-packet-step"
            title={t(`erp.filings.packet.confirm.${step}.title`)}
            description={t(`erp.filings.packet.confirm.${step}.description`)}
            confirmLabel={t(`erp.filings.packet.step.${step}`)}
            destructive={step === 'withdraw'}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            {step === 'submit' && packet.warningCount > 0 && <InlineNotice variant="warning">{t('erp.filings.packet.confirm.warnings', { count: packet.warningCodes.length })}</InlineNotice>}
            {step === 'withdraw' && (
                <ChoiceField
                    id="erp-packet-withdraw-code"
                    label={t('erp.filings.reason')}
                    options={ERP_PACKET_WITHDRAW_CODES.map((c) => ({ value: c, label: t(`erp.filings.withdrawCode.${c}`) }))}
                    value={code}
                    onChange={setCode}
                />
            )}
        </CloseFormModal>
    );
}
