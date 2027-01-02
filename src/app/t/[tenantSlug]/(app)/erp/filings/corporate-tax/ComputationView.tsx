'use client';

/**
 * From the accounting result to the tax due (Inflect Business P19): what
 * December still needs, what the checks found, every line of the return with
 * its source, the losses, and the advances.
 */
import { useTranslations } from 'next-intl';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { citComputed } from '@/lib/erp/cit/cit-ui';
import { AdvanceCheck, NextAdvances } from './CitAdvances';
import { CitFindings } from './CitFindings';
import { CitLosses } from './CitLosses';
import { CitRows } from './CitRows';
import type { CitPageProps } from './CorporateTaxClient';
import { EstimatePanel } from './EstimatePanel';
import { ExpenseTaxes } from './ExpenseTaxes';
import { Section } from './fields';
import { RulesNote } from './RulesNote';

export function ComputationView(page: CitPageProps) {
    const t = useTranslations('modules.erp.corporateTax');
    const { data, money, year } = page;
    const reading = citComputed(data);
    if (!reading) {
        return (
            <Section id="erp-cit-rows" title={t('rows.title')}>
                <InlineEmptyState title={t('rows.noRows')} description={t(data.reading.unavailable === 'ERP_FILING_NO_RULES' ? 'rows.noRulesHint' : 'rows.noRowsHint')} />
            </Section>
        );
    }
    const { computation } = reading;
    const proofs = new Map(data.entries.map((e) => [e.id, e.proofRef]));
    return (
        <div className="space-y-section">
            {reading.basis === 'PROVISIONAL' && <EstimatePanel {...page} />}
            <CitFindings {...page} findings={reading.findings} />
            <Section id="erp-cit-rows" title={t('rows.title')} description={t(`rows.${reading.basis}`)}>
                <CitRows rows={computation.rows} money={money} proofOf={(entryId) => proofs.get(entryId) ?? null} />
            </Section>
            <CitLosses losses={computation.losses} money={money} taxYear={Number(year)} />
            <ExpenseTaxes taxes={computation.expenseTaxes} money={money} />
            <AdvanceCheck check={computation.advanceCheck} money={money} />
            <NextAdvances next={computation.nextAdvances} money={money} nextYear={String(Number(year) + 1)} onState={page.canManage && data.facts ? () => page.open({ kind: 'facts', part: 'nextYear' }) : undefined} />
            {data.rules && <RulesNote rules={data.rules} />}
        </div>
    );
}
