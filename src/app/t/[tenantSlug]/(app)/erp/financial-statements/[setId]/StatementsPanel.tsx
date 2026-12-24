'use client';

/**
 * The four statements (Inflect Business P18.3), in whole thousands as they
 * are presented or in the exact figures behind them. It says where the
 * year before came from, which totals the rounding moved, and that nobody
 * with an accountant's standing has reviewed the layout yet.
 */
import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { statementLabel, statementThousands, type StatementSetWire } from '@/lib/erp/statements/statements-ui';
import { Section } from '../fields';
import { EquityTable } from './EquityTable';
import { StatementTable } from './StatementTable';
import { linesOf, STATEMENT_UNITS, type StatementUnit } from './set-ui';

export function StatementsPanel({ set, onLine }: { set: StatementSetWire; onLine: (line: string) => void }) {
    const t = useTranslations('modules.erp.financialStatements');
    const locale = useLocale();
    const [unit, setUnit] = useState<StatementUnit>('thousands');
    const { statements, comparatives } = set;
    const prior = String(set.fiscalYear - 1);
    const lines = linesOf(set);
    // A rounding names a line, or the two totals ("A=B") it made agree.
    const nameOf = (line: string) =>
        line
            .split('=')
            .map((code) => statementLabel(lines.get(code)?.label ?? { bg: code, en: code }, locale))
            .join(' = ');
    const table = { set, unit, onLine };
    return (
        <div className="space-y-section" id="erp-statement-statements">
            <div className="flex flex-wrap items-center justify-between gap-compact">
                <p className="min-w-0 text-sm text-content-muted">{t(unit === 'thousands' ? 'set.inThousands' : 'set.inExact', { currency: set.currency })}</p>
                <ToggleGroup
                    ariaLabel={t('set.unitLabel')}
                    options={STATEMENT_UNITS.map((value) => ({ value, label: t(`set.unit.${value}`) }))}
                    selected={unit}
                    selectAction={(value) => setUnit(value as StatementUnit)}
                />
            </div>
            {comparatives.source === 'NONE' ? (
                <InlineNotice variant="warning" id="erp-statement-no-prior">
                    {t('set.priorNone', { year: prior })}
                </InlineNotice>
            ) : (
                <p className="text-sm text-content-muted">
                    {t(comparatives.source === 'STATEMENTS' ? 'set.priorStatements' : 'set.priorFiled', { year: prior })}
                </p>
            )}
            <Section id="erp-statement-balance" title={t('component.BALANCE_SHEET')}>
                <StatementTable id="erp-statement-balance-table" lines={statements.balanceSheet} {...table} />
            </Section>
            <Section id="erp-statement-income" title={t('component.INCOME_STATEMENT')}>
                <StatementTable id="erp-statement-income-table" lines={statements.incomeStatement} {...table} />
            </Section>
            <Section
                id="erp-statement-cash"
                title={t('component.CASH_FLOW')}
                description={comparatives.source !== 'NONE' && !comparatives.cashFlowGiven ? t('set.cashNotGiven', { year: prior }) : undefined}
            >
                <StatementTable id="erp-statement-cash-table" lines={statements.cashFlow} cash {...table} />
            </Section>
            <Section id="erp-statement-equity" title={t('component.EQUITY_CHANGES')} description={t('set.equityExact', { currency: set.currency })}>
                <EquityTable equity={statements.equity} />
            </Section>
            {statements.roundings.length > 0 && (
                <Section id="erp-statement-roundings" title={t('set.roundings')} description={t('set.roundingsDesc')}>
                    <ul className="space-y-tight text-sm">
                        {statements.roundings.map((r) => (
                            <li key={r.line} className="flex flex-wrap justify-between gap-x-compact">
                                <span className="min-w-0 text-content-default">{nameOf(r.line)}</span>
                                <span className="tabular-nums text-content-muted">
                                    {t('set.rounded', { alone: statementThousands(r.roundedAlone, locale), shown: statementThousands(r.presented, locale) })}
                                </span>
                            </li>
                        ))}
                    </ul>
                </Section>
            )}
            {statements.notes.length > 0 && (
                <Section id="erp-statement-notes" title={t('set.notes')} description={t('set.notesDesc')}>
                    <ul className="list-disc space-y-tight pl-5 text-sm text-content-default">
                        {statements.notes.map((n) => (
                            <li key={n.code}>{statementLabel(n.label, locale)}</li>
                        ))}
                    </ul>
                </Section>
            )}
        </div>
    );
}
