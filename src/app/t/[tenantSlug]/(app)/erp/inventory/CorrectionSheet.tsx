'use client';

/** One correction: why, who prepared it, its lines, and the second person's decision (Inflect Business P25.2c). */
import { useState } from 'react';
import Link from 'next/link';
import { StatusBadge } from '@/components/ui/status-badge';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { STOCK_DECISION_TONE } from '@/lib/erp/inventory-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { Facts, RecordSheet, SheetSection } from '../_shared/RecordSheet';
import type { CorrectionDetail } from '../_shared/stock-types';
import { useErpT, useMemberName } from '../_shared/use-erp-ui';
import { DecisionButtons } from './DecisionButtons';
import { DecisionModal, type Decision } from './DecisionModal';
import { PreparedLines } from './PreparedLines';

export function CorrectionSheet({ correctionId, warehouseCode, writesActive, onClose, onChanged }: {
    correctionId: string;
    warehouseCode: (id: string) => string;
    writesActive: boolean;
    onClose: () => void;
    onChanged: () => void;
}) {
    const t = useErpT();
    const { tenantSlug } = useTenantContext();
    const memberName = useMemberName(t('erp.inventory.formerMember'));
    const read = useTenantSWR<CorrectionDetail>(`/erp/inventory/corrections/${correctionId}`);
    const [decision, setDecision] = useState<Decision | null>(null);
    const c = read.data;
    return (
        <RecordSheet
            id="erp-inventory-correction"
            title={c ? t('erp.inventory.correctionNamed', { number: c.correctionNumber }) : t('erp.inventory.correctionHeading')}
            description={c ? t(`erp.inventory.correctionReason.${c.reasonCode}`) : undefined}
            failed={Boolean(read.error)}
            ready={Boolean(c)}
            onClose={onClose}
        >
            {c && (
                <>
                    <div className="flex flex-wrap items-center justify-between gap-compact">
                        <StatusBadge variant={STOCK_DECISION_TONE[c.status]}>{t(`erp.inventory.decisionStatus.${c.status}`)}</StatusBadge>
                        <DecisionButtons id="erp-inventory-correction" can={c.can} writesActive={writesActive} onDecide={setDecision} />
                    </div>
                    {c.status === 'PREPARED' && !c.can.approve && <p className="text-sm text-content-muted">{t('erp.inventory.secondPersonRule')}</p>}
                    <Facts
                        rows={[
                            [t('erp.inventory.warehouse'), warehouseCode(c.warehouseId)],
                            [t('erp.inventory.happened'), formatDateTime(c.occurredAt)],
                            [t('erp.inventory.supportRef'), c.supportRef],
                            [t('erp.inventory.preparedBy'), memberName(c.preparedByUserId)],
                            [t('erp.inventory.preparedAt'), formatDateTime(c.preparedAt)],
                            ...(c.decidedAt ? ([[t('erp.inventory.decidedBy'), memberName(c.decidedByUserId)], [t('erp.inventory.decidedAt'), formatDateTime(c.decidedAt)]] as const) : []),
                            ...(c.movementId
                                ? ([[
                                      t('erp.inventory.movementHeading'),
                                      <Link key="movement" href={`/t/${tenantSlug}/erp/inventory?view=movements&open=${c.movementId}`} className="text-content-emphasis hover:underline">
                                          {t('erp.inventory.openMovement')}
                                      </Link>,
                                  ]] as const)
                                : []),
                        ]}
                    />
                    <SheetSection id="erp-inventory-correction-lines" title={t('erp.inventory.lines')} hint={t('erp.inventory.correctionLinesHint')}>
                        <PreparedLines warehouseId={c.warehouseId} lines={c.lines} />
                    </SheetSection>
                    {decision && (
                        <DecisionModal
                            key={decision}
                            kind="correction"
                            path={`/erp/inventory/corrections/${c.id}/decision`}
                            decision={decision}
                            contentHash={c.contentHash}
                            onClose={() => setDecision(null)}
                            onStale={() => void read.mutate()}
                            onDone={() => {
                                setDecision(null);
                                void read.mutate();
                                onChanged();
                            }}
                        />
                    )}
                </>
            )}
        </RecordSheet>
    );
}
