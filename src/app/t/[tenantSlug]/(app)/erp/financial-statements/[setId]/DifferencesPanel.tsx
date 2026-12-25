'use client';

/** What this revision changed against the one before it (Inflect Business P18.3), line by line. */
import { useMemo } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { DataTable, createColumns } from '@/components/ui/table';
import { statementExact, statementLabel, type StatementSetWire } from '@/lib/erp/statements/statements-ui';
import { Section } from '../fields';
import { linesOf } from './set-ui';

type ChangeRow = StatementSetWire['differences'][number];

export function DifferencesPanel({ set, onLine }: { set: StatementSetWire; onLine: (line: string) => void }) {
    const t = useTranslations('modules.erp.financialStatements');
    const locale = useLocale();
    const lines = useMemo(() => linesOf(set), [set]);
    const columns = useMemo(() => {
        const money = (minor: string | number) => <span className="tabular-nums">{statementExact(minor, locale)}</span>;
        return createColumns<ChangeRow>([
            {
                id: 'line',
                header: t('set.colLine'),
                accessorFn: (r) => r.line,
                cell: ({ row }) => <span className="block whitespace-normal text-content-emphasis">{statementLabel(lines.get(row.original.line)?.label ?? { bg: row.original.line, en: row.original.line }, locale)}</span>,
            },
            { id: 'before', header: t('changes.colBefore'), accessorFn: (r) => r.priorMinor, cell: ({ row }) => money(row.original.priorMinor) },
            { id: 'now', header: t('changes.colNow'), accessorFn: (r) => r.minor, cell: ({ row }) => money(row.original.minor) },
            { id: 'change', header: t('changes.colChange'), accessorFn: (r) => r.changeMinor, cell: ({ row }) => money(row.original.changeMinor) },
        ]);
    }, [t, locale, lines]);
    const first = set.revision === 1;
    return (
        <Section
            id="erp-statement-changes"
            title={t('changes.title')}
            description={first ? t('changes.first') : set.differences.length === 0 ? t('changes.same', { revision: set.revision - 1 }) : t('changes.description', { revision: set.revision - 1, currency: set.currency })}
        >
            {set.differences.length > 0 && (
                <DataTable
                    data-testid="erp-statement-changes-table"
                    data={set.differences}
                    columns={columns}
                    getRowId={(r) => r.line}
                    selectionEnabled={false}
                    onRowClick={(row) => lines.has(row.original.line) && onLine(row.original.line)}
                    resourceName={(plural) => t(plural ? 'set.linePlural' : 'set.line')}
                />
            )}
        </Section>
    );
}
