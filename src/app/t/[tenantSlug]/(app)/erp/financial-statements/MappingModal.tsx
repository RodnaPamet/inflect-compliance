'use client';

/**
 * Changing where one account is shown (Inflect Business P18.3). The line is
 * the account's own setting in the chart, and its cash flow line and kind of
 * equity follow from it, so a new line is saved by itself and the rest is
 * chosen after it. The statements already prepared keep what they were made
 * with; the next ones use this. Each save names the version or revision on
 * screen, so two people changing one account do not overwrite each other.
 */
import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import { statementLabel, statementsRoot, type CatalogueWire, type MappingRow } from '@/lib/erp/statements/statements-ui';
import { ChoiceField } from './fields';
import { StatementFormModal } from './StatementFormModal';
import { useStatementSend } from './use-statement-send';

const USUAL = 'USUAL';

/** What the server lets a person choose for the account: cash is where it starts, so cash accounts take no line of their own. */
function mappingTakes(row: Pick<MappingRow, 'placement' | 'statementLine'>): { cash: boolean; equity: boolean } {
    const line = row.placement === 'LINE' ? (row.statementLine ?? '') : '';
    return { cash: line !== '' && !line.startsWith('BS.B.IV'), equity: line.startsWith('BS.C.') };
}

/** The lines an account may be on. A label said under two totals carries its total's name. */
export function accountLineOptions(lines: Readonly<CatalogueWire['lines']>, locale: string): Array<{ value: string; label: string }> {
    const labelOf = new Map(lines.map((l) => [l.code, statementLabel(l.label, locale)]));
    const takes = lines.filter((l) => l.kind === 'LEAF' && l.statement !== 'CASH_FLOW');
    return takes.map((l) => {
        const own = labelOf.get(l.code) ?? '';
        const parent = l.parent ? labelOf.get(l.parent) : undefined;
        const shared = takes.some((o) => o.code !== l.code && labelOf.get(o.code) === own);
        return { value: l.code, label: shared && parent ? `${parent}: ${own}` : own };
    });
}

export function MappingModal({
    bookId,
    row,
    catalogue,
    onClose,
    onDone,
    onStale,
}: {
    bookId: string;
    row: MappingRow;
    catalogue: CatalogueWire;
    onClose: () => void;
    onDone: (message: string) => void;
    onStale: () => void;
}) {
    const t = useTranslations('modules.erp.financialStatements');
    const locale = useLocale();
    const current = row.placement === 'LINE' ? (row.statementLine ?? '') : '';
    const [line, setLine] = useState(current);
    const moved = line !== current;
    const takes = moved ? { cash: false, equity: false } : mappingTakes(row);
    const [cash, setCash] = useState(row.cashFlowSet && row.cashFlowLine ? row.cashFlowLine : USUAL);
    const [equity, setEquity] = useState(row.equitySet && row.equityColumn ? row.equityColumn : USUAL);
    const { saving, error, send } = useStatementSend({ onStale });
    const options = (codes: readonly string[]) => [
        { value: USUAL, label: t('mappings.useUsual') },
        ...codes.map((code) => {
            const line = catalogue.lines.find((l) => l.code === code);
            return { value: code, label: line ? statementLabel(line.label, locale) : t('mappings.unknownLine') };
        }),
    ];
    const confirm = async () => {
        if (moved) {
            const changed = await send(`/erp/accounts/${row.accountId}`, { expectedVersion: row.accountVersion, statementLine: line }, 'PATCH');
            if (changed) onDone(t('mappings.saved', { account: row.accountCode }));
            return;
        }
        const answer = await send(`${statementsRoot(bookId)}/mappings`, {
            accountCode: row.accountCode,
            cashFlowLine: takes.cash && cash !== USUAL ? cash : null,
            equityColumn: takes.equity && equity !== USUAL ? equity : null,
            expectedRevision: row.revision,
        });
        if (answer) onDone(t('mappings.saved', { account: row.accountCode }));
    };
    return (
        <StatementFormModal
            id="erp-statements-mapping-form"
            title={t('mappings.formTitle', { account: `${row.accountCode} ${row.label}` })}
            description={t('mappings.formDesc')}
            confirmLabel={t('mappings.save')}
            disabled={line === ''}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={confirm}
        >
            <ChoiceField id="erp-statements-mapping-line" label={t('mappings.colLine')} options={accountLineOptions(catalogue.lines, locale)} value={line} onChange={setLine} search />
            {moved && line !== '' && <InlineNotice variant="info">{t('mappings.restFollows')}</InlineNotice>}
            {takes.cash && (
                <ChoiceField id="erp-statements-mapping-cash" label={t('mappings.colCash')} options={options(catalogue.cashFlowLines)} value={cash} onChange={setCash} search />
            )}
            {takes.equity && (
                <ChoiceField id="erp-statements-mapping-equity" label={t('mappings.colEquity')} options={options(catalogue.equityColumns)} value={equity} onChange={setEquity} />
            )}
        </StatementFormModal>
    );
}
