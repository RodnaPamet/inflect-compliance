'use client';

/** One protocol under чл. 117: its facts, its PDF in both languages, and voiding it. */
import { useState } from 'react';
import { useLocale } from 'next-intl';
import { formatDate } from '@inflect/ui/lib/format-date';
import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { PROTOCOL_STATUS_VARIANT, protocolPath, protocolPdfPath, type ProtocolStatus, type ProtocolWire } from '@/lib/erp/bills-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { Facts } from '../../_shared/RecordSheet';
import { useErpT } from '../../_shared/use-erp-ui';
import { salesMoneyText } from '../../sales-orders/sales-orders-ui';
import { VoidProtocolModal } from './VoidProtocolModal';

export type ProtocolDetail = ProtocolWire & { can: { void: boolean } };

export function ProtocolPanel({ protocolId, onChanged }: { protocolId: string; onChanged: () => void }) {
    const t = useErpT();
    const locale = useLocale();
    const apiUrl = useTenantApiUrl();
    const read = useTenantSWR<ProtocolDetail>(protocolPath(protocolId));
    const [voiding, setVoiding] = useState(false);
    const p = read.data;
    if (!p) {
        return read.error ? (
            <InlineNotice variant="error" id="erp-protocol-error">
                {t('erp.inventory.loadFailed')}
            </InlineNotice>
        ) : (
            <p className="text-sm text-content-muted">{t('erp.inventory.loading')}</p>
        );
    }
    const status = p.protocolStatus as ProtocolStatus;
    const again = () => {
        setVoiding(false);
        void read.mutate();
        onChanged();
    };
    return (
        <div className="space-y-default">
            <Facts
                id="erp-protocol-facts"
                rows={[
                    [t('erp.bills.protocol.number'), p.documentNumber],
                    [
                        t('erp.bills.col.status'),
                        <StatusBadge key="status" variant={PROTOCOL_STATUS_VARIANT[status]} size="sm">
                            {t(`erp.bills.protocolStatus.${status}`)}
                        </StatusBadge>,
                    ],
                    ...(p.voidCode ? [[t('erp.bills.protocol.voidReason'), t(`erp.bills.protocol.voidCode.${p.voidCode}`)] as const] : []),
                    [t('erp.bills.protocol.day'), formatDate(p.protocolDay)],
                    [t('erp.bills.protocol.taxPointDay'), formatDate(p.taxPointDay)],
                    [t('erp.bills.col.supplier'), p.supplier.legalName],
                    [t('erp.bills.protocol.supply'), p.supplyLabel],
                    [t('erp.bills.protocol.ground'), t(`erp.bills.protocol.groundName.${p.groundCode}`)],
                    [t('erp.bills.protocol.base'), salesMoneyText(p.baseMinor, p.currency, locale)],
                    [t('erp.bills.protocol.tax'), salesMoneyText(p.vatMinor, p.currency, locale)],
                ]}
            />
            <div className="flex flex-wrap gap-compact">
                {(['bg', 'en'] as const).map((lang) => (
                    <a key={lang} href={apiUrl(protocolPdfPath(p.id, lang))} target="_blank" rel="noopener noreferrer" className={buttonVariants({ variant: 'secondary', size: 'sm' })} id={`erp-protocol-pdf-${lang}`}>
                        {t(`erp.bills.protocol.pdf.${lang}`)}
                    </a>
                ))}
                {p.can.void && (
                    <Button variant="destructive" size="sm" onClick={() => setVoiding(true)} id="erp-protocol-void">
                        {t('erp.bills.protocol.void')}
                    </Button>
                )}
            </div>
            {voiding && <VoidProtocolModal protocol={p} onClose={() => setVoiding(false)} onDone={again} onStale={again} />}
        </div>
    );
}
