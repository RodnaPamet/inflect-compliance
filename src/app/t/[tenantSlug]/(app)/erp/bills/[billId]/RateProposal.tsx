'use client';

/**
 * The European Central Bank's rate for a bill in another currency: the last
 * one published by the day the tax became due. It is only offered; taking it
 * fills the two fields, which the approver may still change.
 */
import { useState } from 'react';
import { formatDate } from '@inflect/ui/lib/format-date';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { rateProposalPath, RATES_PATH, type RateProposalWire, type RateReadWire } from '@/lib/erp/checks/checks-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useDocAct } from '../../_shared/use-doc-act';
import { useErpT } from '../../_shared/use-erp-ui';

const REFUSALS = { ERP_ECB_RATES_OFF: 'erp.rates.refusal.off', ERP_ECB_RATES_JUST_READ: 'erp.rates.refusal.justRead' } as const;

export function RateProposal({ currency, day, taken, onTake }: {
    currency: string;
    day: string;
    /** The proposal is what the fields hold. */
    taken: boolean;
    onTake: (rate: { unitsPerEuro: string; rateDay: string }) => void;
}) {
    const t = useErpT();
    const [failed, setFailed] = useState<string | null>(null);
    const read = useTenantSWR<RateProposalWire>(day ? rateProposalPath(currency, day) : null);
    const act = useDocAct('ecb-rates', REFUSALS);
    if (!read.data) return null;
    const { proposal, can } = read.data;
    const fetchRates = async () => {
        setFailed(null);
        const answer = await act.send<RateReadWire>(RATES_PATH, {});
        if (answer?.outcome === 'FAILED') setFailed(t('erp.rates.failed'));
        void read.mutate();
    };
    if (!proposal && !can.read) return null;
    return (
        <div className="space-y-tight md:col-span-3" id="erp-bill-rate-proposal">
            {proposal ? (
                <p className="text-sm text-content-default">
                    {t('erp.rates.proposal', { rate: proposal.unitsPerEuro, currency, day: formatDate(proposal.rateDay) })}{' '}
                    <span className="text-content-muted">{t(`erp.rates.standing.${proposal.standing}`, { day: formatDate(proposal.day) })}</span>
                </p>
            ) : (
                <p className="text-sm text-content-muted">{t('erp.rates.noneHeld', { currency })}</p>
            )}
            <div className="flex flex-wrap items-center gap-compact">
                {proposal && proposal.standing !== 'READ_AGAIN' && (
                    <Button variant="secondary" size="sm" id="erp-bill-rate-take" disabled={taken} onClick={() => onTake(proposal)}>
                        {t(taken ? 'erp.rates.taken' : 'erp.rates.take')}
                    </Button>
                )}
                {can.read && (!proposal || proposal.standing === 'READ_AGAIN' || proposal.standing === 'DAY_MISSING') && (
                    <Button variant="secondary" size="sm" id="erp-bill-rate-read" loading={act.saving} onClick={() => void fetchRates()}>
                        {t('erp.rates.read')}
                    </Button>
                )}
            </div>
            <p className="text-xs text-content-muted">{t('erp.rates.note')}</p>
            {(act.error ?? failed) && (
                <InlineNotice variant="error" id="erp-bill-rate-refused">
                    {act.error ?? failed}
                </InlineNotice>
            )}
        </div>
    );
}
