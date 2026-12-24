'use client';

/**
 * What the checks found (Inflect Business P18.3). A check that fails says
 * what to do about it, names the accounts, months or lines it is about, and
 * holds the statements back from approval. Below them: the accounts no
 * statement line takes, and the opening balances that do not continue the
 * year before.
 */
import { useMemo } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { DataTable, createColumns } from '@/components/ui/table';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { STATEMENT_CHECKS, statementCodeKey, statementExact, statementLabel, UNMAPPED_REASONS, type StatementCheckRow, type StatementSetWire } from '@/lib/erp/statements/statements-ui';
import { Section } from '../fields';
import { linesOf } from './set-ui';

type UnmappedRow = StatementSetWire['unmapped'][number];

/** How many names a check lists before it says how many more there are. */
const NAMED = 20;

export function ChecksPanel({ set }: { set: StatementSetWire }) {
    const t = useTranslations('modules.erp.financialStatements');
    const locale = useLocale();
    const lines = useMemo(() => linesOf(set), [set]);
    const nameOf = (line: string) => statementLabel(lines.get(line)?.label ?? { bg: line, en: line }, locale);
    const failing = set.checks.filter((c) => !c.passes);
    const ordered = [...failing, ...set.checks.filter((c) => c.passes)];
    const about = (c: StatementCheckRow) => {
        const all = c.about ?? [];
        if (c.check === 'OPENING_TRACE' && all.includes('NO_PRIOR_YEAR')) return t('checks.priorYearMissing', { year: String(set.fiscalYear - 1) });
        if (all.length === 0) return null;
        const list = all.slice(0, NAMED).map((a) => (c.check === 'OPENING_TRACE' ? nameOf(a) : a)).join(', ');
        return all.length > NAMED ? t('checks.aboutMore', { list, count: all.length - NAMED }) : t('checks.about', { list });
    };

    const columns = useMemo(
        () =>
            createColumns<UnmappedRow>([
                {
                    id: 'account',
                    header: t('mappings.colAccount'),
                    accessorFn: (r) => r.code,
                    cell: ({ row }) => (
                        <span className="block whitespace-normal">
                            <span className="font-mono text-content-emphasis">{row.original.code}</span> {row.original.label}
                        </span>
                    ),
                },
                {
                    id: 'why',
                    header: t('checks.colWhy'),
                    accessorFn: (r) => r.why,
                    cell: ({ row }) => <span className="block whitespace-normal">{t(`unmappedWhy.${statementCodeKey(UNMAPPED_REASONS, row.original.why)}`)}</span>,
                },
                { id: 'opening', header: t('checks.colOpening'), accessorFn: (r) => r.openingMinor, cell: ({ row }) => <span className="tabular-nums">{statementExact(row.original.openingMinor, locale)}</span> },
                { id: 'closing', header: t('checks.colClosing'), accessorFn: (r) => r.closingMinor, cell: ({ row }) => <span className="tabular-nums">{statementExact(row.original.closingMinor, locale)}</span> },
            ]),
        [t, locale],
    );

    const openings = set.comparatives.openingDifferences;
    return (
        <div className="space-y-section" id="erp-statement-checks">
            <InlineNotice variant={failing.length > 0 ? 'warning' : 'success'} id="erp-statement-checks-summary">
                {failing.length > 0 ? t('checks.failing', { count: failing.length }) : t('checks.allPass')}
            </InlineNotice>
            <ul className="space-y-compact text-sm">
                {ordered.map((c) => {
                    const code = statementCodeKey(STATEMENT_CHECKS, c.check);
                    const names = c.passes ? null : about(c);
                    return (
                        <ShadedRow as="li" key={c.check} className="space-y-tight" data-testid={`erp-statement-check-${c.check}`}>
                            <div className="flex flex-wrap items-center justify-between gap-compact">
                                <span className="min-w-0 font-medium text-content-emphasis">{t(`check.${code}`)}</span>
                                <StatusBadge variant={c.passes ? 'success' : 'warning'}>{t(c.passes ? 'checks.passes' : 'checks.fails')}</StatusBadge>
                            </div>
                            {!c.passes && <p className="text-content-default">{t(`checkHelp.${code}`)}</p>}
                            {!c.passes && c.leftMinor != null && c.rightMinor != null && (
                                <p className="tabular-nums text-content-muted">
                                    {t('checks.figures', { left: statementExact(c.leftMinor, locale), right: statementExact(c.rightMinor, locale), currency: set.currency })}
                                </p>
                            )}
                            {names && <p className="break-words text-content-muted">{names}</p>}
                        </ShadedRow>
                    );
                })}
            </ul>
            {set.unmapped.length > 0 && (
                <Section id="erp-statement-unmapped" title={t('checks.unmapped')} description={t('checks.unmappedDesc', { currency: set.currency })}>
                    <DataTable
                        data-testid="erp-statement-unmapped-table"
                        data={set.unmapped}
                        columns={columns}
                        getRowId={(r) => r.accountId}
                        selectionEnabled={false}
                        resourceName={(plural) => t(plural ? 'mappings.resourcePlural' : 'mappings.resource')}
                    />
                </Section>
            )}
            {openings.length > 0 && (
                <Section id="erp-statement-openings" title={t('checks.openings')} description={t('checks.openingsDesc', { year: String(set.fiscalYear - 1), currency: set.currency })}>
                    <ul className="space-y-compact text-sm">
                        {openings.map((d) => (
                            <ShadedRow as="li" key={d.line} className="flex flex-wrap justify-between gap-x-compact">
                                <span className="min-w-0 text-content-default">{nameOf(d.line)}</span>
                                <span className="tabular-nums text-content-muted">
                                    {t('checks.openingFigures', { prior: statementExact(d.priorMinor, locale), opening: statementExact(d.openingMinor, locale) })}
                                </span>
                            </ShadedRow>
                        ))}
                    </ul>
                </Section>
            )}
        </div>
    );
}
