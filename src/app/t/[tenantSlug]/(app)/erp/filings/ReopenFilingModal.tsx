'use client';

/**
 * Open a filing again that the register calls not required (Inflect Business
 * P19), because it was decided since that the company owes it. The register
 * asks that decision itself, so a filing nobody decided on stays as it is.
 */
import { useTranslations } from 'next-intl';
import type { CalendarRowWire } from '@/lib/erp/filing/filing-ui';
import { CloseFormModal } from '../close/CloseFormModal';
import { useFilingSend } from './use-filing-send';
import { useFilingPeriod } from './use-filing-words';

const STALE = ['ERP_FILING_STATE'];
export type ReopenableFiling = { id: string; version: number } & Pick<CalendarRowWire, 'service' | 'periodLabel'>;

export function ReopenFilingModal({ filing, onClose, onStale, onDone }: { filing: ReopenableFiling; onClose: () => void; onStale: () => void; onDone: () => void }) {
    const t = useTranslations('modules');
    const period = useFilingPeriod();
    const { saving, error, send } = useFilingSend(onStale, STALE);

    async function submit() {
        if (await send(`/erp/filings/${encodeURIComponent(filing.id)}/outcome`, { outcome: 'OPEN', expectedVersion: filing.version })) onDone();
    }

    return (
        <CloseFormModal
            id="erp-filing-reopen"
            title={t('erp.filings.reopen.title', { service: t(`erp.filings.service.${filing.service}`), period: period(filing.periodLabel, true) })}
            description={t('erp.filings.reopen.description')}
            confirmLabel={t('erp.filings.reopen.confirm')}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        />
    );
}
