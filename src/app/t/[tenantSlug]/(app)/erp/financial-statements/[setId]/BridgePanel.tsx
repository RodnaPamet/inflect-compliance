'use client';

/**
 * Where the year before comes from (Inflect Business P18.3): the final
 * statements approved here, or the figures filed for that year, and, when
 * those were filed in another currency, each line's way to the figure shown:
 * filed, converted by itself, and what adding up the converted lines moved.
 */
import { useMemo } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { DataTable, createColumns } from '@/components/ui/table';
import { InlineNotice } from '@/components/ui/inline-notice';
import { statementExact, statementLabel, type StatementSetWire } from '@/lib/erp/statements/statements-ui';
import { Fact, Section } from '../fields';
import { linesOf } from './set-ui';

type BridgeRow = StatementSetWire['bridge'][number];

export function BridgePanel({ set }: { set: StatementSetWire }) {
    const t = useTranslations('modules.erp.financialStatements');
    const locale = useLocale();
    const { comparatives, bridge } = set;
    const year = String(set.fiscalYear - 1);
    const lines = useMemo(() => linesOf(set), [set]);
    const columns = useMemo(() => {
        const money = (minor: string) => <span className="tabular-nums">{statementExact(minor, locale)}</span>;
        const filed = comparatives.filedCurrency ?? '';
        return createColumns<BridgeRow>([
            {
                id: 'line',
                header: t('set.colLine'),
                accessorFn: (r) => r.line,
                cell: ({ row }) => <span className="block whitespace-normal text-content-emphasis">{statementLabel(lines.get(row.original.line)?.label ?? { bg: row.original.line, en: row.original.line }, locale)}</span>,
            },
            { id: 'filed', header: t('bridge.colFiled', { currency: filed }), accessorFn: (r) => r.filedMinor, cell: ({ row }) => money(row.original.filedMinor) },
            { id: 'converted', header: t('bridge.colConverted', { currency: set.currency }), accessorFn: (r) => r.convertedMinor, cell: ({ row }) => money(row.original.convertedMinor) },
            { id: 'shown', header: t('bridge.colShown', { currency: set.currency }), accessorFn: (r) => r.shownMinor, cell: ({ row }) => money(row.original.shownMinor) },
            { id: 'adjustment', header: t('bridge.colAdjustment'), accessorFn: (r) => r.adjustmentMinor, cell: ({ row }) => money(row.original.adjustmentMinor) },
        ]);
    }, [t, locale, lines, comparatives.filedCurrency, set.currency]);

    if (comparatives.source === 'NONE') {
        return (
            <Section id="erp-statement-prior" title={t('bridge.title', { year })}>
                <InlineNotice variant="warning">{t('bridge.none', { year })}</InlineNotice>
            </Section>
        );
    }
    return (
        <div className="space-y-section">
            <Section id="erp-statement-prior" title={t('bridge.title', { year })}>
                <dl className="grid grid-cols-1 gap-default sm:grid-cols-3">
                    <Fact label={t('bridge.source')} value={t(`bridge.from.${comparatives.source}`)} />
                    {comparatives.filedCurrency && <Fact label={t('bridge.currency')} value={comparatives.filedCurrency} />}
                    {comparatives.statedIn && <Fact label={t('prior.statedIn')} value={t(comparatives.statedIn === 'THOUSANDS' ? 'statedIn.THOUSANDS' : 'statedIn.EXACT')} />}
                </dl>
            </Section>
            <Section
                id="erp-statement-bridge"
                title={t('bridge.converted')}
                description={bridge.length === 0 ? t('bridge.same') : t('bridge.description', { filed: comparatives.filedCurrency ?? '', currency: set.currency })}
            >
                {bridge.length > 0 && (
                    <DataTable
                        data-testid="erp-statement-bridge-table"
                        data={bridge}
                        columns={columns}
                        getRowId={(r) => r.line}
                        selectionEnabled={false}
                        resourceName={(plural) => t(plural ? 'set.linePlural' : 'set.line')}
                    />
                )}
            </Section>
        </div>
    );
}
