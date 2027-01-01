'use client';

/** The rates late interest is worked out at (Inflect Business P31): each half-year, where the rate was read and who recorded it. A rate is never changed; a correction is recorded beside it and is the one used. */
import { useState } from 'react';
import { formatDate } from '@inflect/ui/lib/format-date';
import { Button } from '@/components/ui/button';
import { ShadedRow } from '@/components/ui/shaded-row';
import { LATE_RATES_PATH, type LateRatesWire } from '@/lib/erp/collection-ui';
import { halfYearsWithoutRate } from '@/lib/erp/late-interest';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { RecordSheet, SheetSection } from '../_shared/RecordSheet';
import { useClosePeople } from '../close/use-people';
import { RecordRateModal } from './RecordRateModal';
import { useReceivableWords } from './use-receivable-words';

export function RatesSheet({ userId, today, onClose, onChanged }: { userId: string; today: string; onClose: () => void; onChanged: () => void }) {
    const { t, halfYear, rate } = useReceivableWords();
    const nameOf = useClosePeople(userId);
    const { data, error, mutate } = useTenantSWR<LateRatesWire>(LATE_RATES_PATH);
    const [recording, setRecording] = useState<string | null>(null);
    const missing = data ? halfYearsWithoutRate(data.rates, today)[0] : undefined;
    return (
        <>
            <RecordSheet id="erp-late-rates" title={t('erp.receivables.rates.title')} description={t('erp.receivables.rates.description')} failed={Boolean(error)} ready={Boolean(data)} onClose={onClose}>
                {data && (
                    <SheetSection
                        id="erp-late-rates-list"
                        title={t('erp.receivables.rates.list')}
                        hint={t('erp.receivables.rates.hint', { points: data.points })}
                        actions={
                            missing && data.can.record ? (
                                <Button variant="secondary" size="sm" id="erp-late-rates-record" onClick={() => setRecording(missing)}>
                                    {t('erp.receivables.rates.record')}
                                </Button>
                            ) : undefined
                        }
                    >
                        <ul className="space-y-tight">
                            {data.rates.map((r) => (
                                <ShadedRow as="li" key={r.fromDay} className="space-y-tight text-sm">
                                    <p className="flex flex-wrap items-baseline justify-between gap-compact">
                                        <span className="font-medium text-content-emphasis">{halfYear(r.fromDay)}</span>
                                        <span className="tabular-nums">{t('erp.receivables.rates.main', { rate: rate(r.mainRate) })}</span>
                                    </p>
                                    <p className="text-content-muted">
                                        {r.recordedByUserId === null
                                            ? t('erp.receivables.rates.carried', { day: formatDate(r.readOn) })
                                            : t('erp.receivables.rates.recordedBy', { person: nameOf(r.recordedByUserId, 'by'), day: formatDate(r.readOn) })}{' '}
                                        <a href={r.source} target="_blank" rel="noopener noreferrer" className="text-content-info hover:underline">{t('erp.receivables.interest.source')}</a>
                                    </p>
                                    {r.revision !== null && data.can.record && (
                                        <Button variant="ghost" size="sm" id={`erp-late-rates-correct-${r.fromDay}`} onClick={() => setRecording(r.fromDay)}>
                                            {t('erp.receivables.rates.correct')}
                                        </Button>
                                    )}
                                </ShadedRow>
                            ))}
                        </ul>
                    </SheetSection>
                )}
            </RecordSheet>
            {recording && (
                <RecordRateModal
                    fromDay={recording}
                    onClose={() => setRecording(null)}
                    onDone={() => {
                        setRecording(null);
                        void mutate();
                        onChanged();
                    }}
                />
            )}
        </>
    );
}
