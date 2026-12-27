'use client';

/**
 * Approve a packet (Inflect Business P19). The approval names the content on
 * screen by its checksum and every warning by its name: one that was not
 * accepted is not approved with the rest.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Checkbox } from '@/components/ui/checkbox';
import { InlineNotice } from '@/components/ui/inline-notice';
import { filingPacketPath, packetWarnings, type FilingPacketWire } from '@/lib/erp/filing/filing-ui';
import { findingKey } from '@/lib/erp/filing/finding-ui';
import { CloseFormModal } from '../../../close/CloseFormModal';
import { useFilingSend } from '../../use-filing-send';

const STALE = ['ERP_FILING_PACKET_STATE', 'ERP_FILING_CONTENT_CHANGED'];

export function PacketApproveModal({ packet, own, onClose, onStale, onDone }: { packet: FilingPacketWire; own: boolean; onClose: () => void; onStale: () => void; onDone: () => void }) {
    const t = useTranslations('modules');
    const { saving, error, setError, send } = useFilingSend(onStale, STALE);
    const warnings = packetWarnings(packet);
    const [accepted, setAccepted] = useState<readonly string[]>([]);

    async function submit() {
        if (accepted.length < warnings.length) return setError(t('erp.filings.need.warnings'));
        const body = { decision: 'APPROVE', expectedVersion: packet.version, contentHash: packet.contentHash, acceptedWarnings: warnings };
        if (await send(`${filingPacketPath(packet.id)}/decision`, body)) onDone();
    }

    return (
        <CloseFormModal
            id="erp-packet-approve-form"
            title={t('erp.filings.packet.confirm.approve.title')}
            description={t('erp.filings.packet.confirm.approve.description')}
            confirmLabel={t('erp.filings.packet.step.approve')}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            {own && <InlineNotice variant="warning">{t('erp.filings.alone')}</InlineNotice>}
            {warnings.length > 0 && (
                <div role="group" aria-labelledby="erp-packet-accept-title" className="space-y-compact">
                    <p id="erp-packet-accept-title" className="text-sm font-medium text-content-emphasis">
                        {t('erp.filings.packet.acceptWarnings')}
                    </p>
                    {warnings.map((code) => (
                        <label key={code} className="flex items-start gap-compact text-sm text-content-default" htmlFor={`erp-packet-accept-${code}`}>
                            <Checkbox
                                id={`erp-packet-accept-${code}`}
                                checked={accepted.includes(code)}
                                onCheckedChange={(on) => setAccepted((all) => (on === true ? [...all, code] : all.filter((c) => c !== code)))}
                            />
                            <span>{t(`erp.filings.finding.${findingKey(code)}`)}</span>
                        </label>
                    ))}
                </div>
            )}
        </CloseFormModal>
    );
}
