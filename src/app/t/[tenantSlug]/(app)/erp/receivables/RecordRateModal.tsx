'use client';

/**
 * Record the European Central Bank's main refinancing rate for a half-year
 * Inflect does not carry (Inflect Business P31). A person reads it on the
 * bank's page; nothing is fetched, and Inflect adds the eight points itself.
 */
import { useState } from 'react';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { LATE_RATES_PATH } from '@/lib/erp/collection-ui';
import { LATE_INTEREST_POINTS, LATE_INTEREST_RATES, rateHundredths } from '@/lib/erp/late-interest';
import { ActModal } from '../_shared/ActModal';
import { useDocAct } from '../_shared/use-doc-act';
import { TextField } from '../filings/saft/fields';
import { useReceivableWords } from './use-receivable-words';

const PAGE = LATE_INTEREST_RATES[0].source;
const REFUSALS = { ERP_LATE_RATE_KNOWN: 'erp.receivables.refusal.rateKnown' } as const;

export function RecordRateModal({ fromDay, onClose, onDone }: { fromDay: string; onClose: () => void; onDone: () => void }) {
    const { t, halfYear } = useReceivableWords();
    const toast = useToast();
    const act = useDocAct('erp-late-rate', REFUSALS);
    const [rate, setRate] = useState('');
    const [source, setSource] = useState<string>(PAGE);
    const asSent = rate.trim().replace(',', '.');
    const readable = rateHundredths(asSent) !== null;
    const save = async () => {
        if (!(await act.send(LATE_RATES_PATH, { fromDay, mainRate: asSent, source: source.trim() }))) return;
        toast.success(t('erp.receivables.rates.done', { halfYear: halfYear(fromDay) }));
        onDone();
    };
    return (
        <ActModal
            id="erp-record-rate"
            title={t('erp.receivables.rates.recordTitle', { halfYear: halfYear(fromDay) })}
            description={t('erp.receivables.rates.recordHint')}
            confirm={t('erp.receivables.rates.record')}
            act={act}
            onConfirm={() => void save()}
            onClose={onClose}
            disabled={!readable || source.trim() === ''}
        >
            <InlineNotice variant="info">
                <a href={PAGE} target="_blank" rel="noopener noreferrer" className="text-content-info hover:underline">{t('erp.receivables.rates.openPage')}</a>
            </InlineNotice>
            <TextField
                id="erp-record-rate-value"
                label={t('erp.receivables.rates.value')}
                description={t('erp.receivables.rates.valueHint', { points: LATE_INTEREST_POINTS })}
                error={rate !== '' && !readable ? t('erp.receivables.rates.valueError') : undefined}
                value={rate}
                onChange={setRate}
                max={6}
            />
            <TextField id="erp-record-rate-source" label={t('erp.receivables.rates.source')} description={t('erp.receivables.rates.sourceHint')} value={source} onChange={setSource} max={300} />
        </ActModal>
    );
}
