'use client';

/**
 * Accept or decline a decision that waits (Inflect Business P17), as a
 * second person unless the book's owner lets one do both. Accepting one about a month already filed says how the
 * correction is made: in the month it was found, by replacing the return
 * before its deadline, or by a written notice.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import { TAX_CORRECTION_BASES, taxDiscoveryPeriods, type TaxEntryRow } from '@/lib/erp/tax-ui';
import { ChoiceField } from './fields';
import { TaxFormModal } from './TaxFormModal';
import { useTaxSend } from './use-tax-send';

export function EntryDecisionModal({
    entry,
    outcome,
    own,
    periods,
    today,
    reported,
    onClose,
    onStale,
    onDone,
}: {
    entry: TaxEntryRow;
    outcome: 'ACCEPT' | 'DECLINE';
    /** The person deciding also recorded it. */
    own: boolean;
    periods: readonly string[];
    today: string;
    /** The document is in the filed return already, so it is corrected there. */
    reported: boolean;
    onClose: () => void;
    onStale: () => void;
    onDone: () => void;
}) {
    const t = useTranslations('modules');
    const { saving, error, setError, send } = useTaxSend(onStale);
    const [basis, setBasis] = useState('');
    const [reportIn, setReportIn] = useState('');
    const accepts = outcome === 'ACCEPT';
    const corrects = accepts && entry.holdCode === 'PERIOD_FILED';
    const months = taxDiscoveryPeriods(periods, entry, today);
    // Only a document the filed return missed moves to a later month.
    const bases = TAX_CORRECTION_BASES.filter((b) => b !== 'DISCOVERY_PERIOD' || (!reported && !entry.exclusionCode && months.length > 0));

    async function submit() {
        if (corrects && !basis) {
            setError(t('erp.tax.need.correctionBasis'));
            return;
        }
        if (corrects && basis === 'DISCOVERY_PERIOD' && !reportIn) {
            setError(t('erp.tax.need.discoveryPeriod'));
            return;
        }
        const done = await send(`/erp/tax/entries/${entry.id}/decision`, {
            expectedVersion: entry.version,
            outcome,
            ...(corrects ? { correctionBasis: basis } : {}),
            ...(corrects && basis === 'DISCOVERY_PERIOD' ? { periodCode: reportIn } : {}),
        });
        if (done) onDone();
    }

    return (
        <TaxFormModal
            id="erp-tax-entry-decision"
            title={t(accepts ? 'erp.tax.decide.acceptTitle' : 'erp.tax.decide.declineTitle', { number: entry.documentNumber })}
            description={t(accepts ? 'erp.tax.decide.acceptDescription' : 'erp.tax.decide.declineDescription')}
            confirmLabel={t(accepts ? 'erp.tax.entry.accept' : 'erp.tax.entry.decline')}
            destructive={!accepts}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            {own && <InlineNotice variant="warning">{t('erp.tax.decide.own')}</InlineNotice>}
            {corrects && (
                <ChoiceField
                    id="erp-tax-decision-basis"
                    label={t('erp.tax.decide.basis')}
                    description={basis ? t(`erp.tax.decide.basisHint.${basis}`) : t('erp.tax.decide.basisHintNone', { period: entry.periodCode })}
                    options={bases.map((b) => ({ value: b, label: t(`erp.tax.correction.${b}`) }))}
                    value={basis}
                    onChange={setBasis}
                />
            )}
            {corrects && basis === 'DISCOVERY_PERIOD' && (
                <ChoiceField
                    id="erp-tax-decision-period"
                    label={t('erp.tax.decide.reportIn')}
                    options={months.map((p) => ({ value: p, label: p }))}
                    value={reportIn}
                    onChange={setReportIn}
                />
            )}
        </TaxFormModal>
    );
}
