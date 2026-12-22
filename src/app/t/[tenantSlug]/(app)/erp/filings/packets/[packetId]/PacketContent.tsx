'use client';

/** The figures a packet froze (Inflect Business P19), drawn by the page that works them out. */
import { useTranslations } from 'next-intl';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import type { FilingPacketWire } from '@/lib/erp/filing/filing-ui';
import { CitPacketContent } from '../../corporate-tax/CitPacketContent';
import { SaftPacketContent } from '../../saft/SaftPacketContent';

export function PacketContent({ packet, currency }: { packet: FilingPacketWire; currency: string }) {
    const t = useTranslations('modules');
    if (packet.packetStatus === 'BUILDING' || !packet.content) return <InlineEmptyState title={t('erp.filings.packet.noContent')} description={t('erp.filings.packet.noContentHint')} />;
    return packet.filingService === 'SAF_T' ? <SaftPacketContent content={packet.content} currency={currency} /> : <CitPacketContent content={packet.content} currency={currency} />;
}
