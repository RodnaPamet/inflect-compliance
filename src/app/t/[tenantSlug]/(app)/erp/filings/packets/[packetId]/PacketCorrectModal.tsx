'use client';

/**
 * Prepare the version that corrects a settled packet (Inflect Business P19).
 * The settled one is never changed; the new one names it, and the page moves
 * to it once it is written.
 */
import { useCallback, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { FilingPacketWire } from '@/lib/erp/filing/filing-ui';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import { CloseFormModal } from '../../../close/CloseFormModal';
import { BuildProgress } from '../BuildProgress';
import { usePacketBuild } from '../use-packet-build';

export function PacketCorrectModal({ packet, onClose, onDone }: { packet: FilingPacketWire; onClose: () => void; onDone: (packetId: string) => void }) {
    const t = useTranslations('modules');
    const [commandId] = useState(() => newErpCommandId('packet'));
    const build = usePacketBuild(useCallback((made) => made && onDone(made.id), [onDone]));
    const { bookId, filingService: service, periodLabel } = packet;
    const refused = packet.settledOutcome === 'REJECTED';
    return (
        <CloseFormModal
            id="erp-packet-correct-form"
            title={t('erp.filings.packet.confirm.correct.title')}
            description={t(refused ? 'erp.filings.packet.confirm.correct.afterRejection' : 'erp.filings.packet.confirm.correct.description')}
            confirmLabel={t('erp.filings.packet.step.correct')}
            saving={build.building}
            error={build.error}
            onClose={onClose}
            onConfirm={() => void build.run('/erp/filings/packets', { bookId, service, periodLabel, correctsPacketId: packet.id, commandId })}
        >
            {build.building && <BuildProgress steps={build.steps} />}
        </CloseFormModal>
    );
}
