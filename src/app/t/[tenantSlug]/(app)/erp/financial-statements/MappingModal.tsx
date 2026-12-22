'use client';

/**
 * Changing where one account's movement is shown (Inflect Business P18.3).
 * The statements already prepared keep the mapping they were made with; the
 * next ones use this one. It names the revision on screen, so two people
 * changing one account do not overwrite each other.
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
export function mappingTakes(row: Pick<MappingRow, 'placement' | 'statementLine'>): { cash: boolean; equity: boolean } {
    const line = row.placement === 'LINE' ? (row.statementLine ?? '') : '';
    return { cash: line !== '' && !line.startsWith('BS.B.IV'), equity: line.startsWith('BS.C.') };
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
    const takes = mappingTakes(row);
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
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={confirm}
        >
            <InlineNotice variant="info">{t('mappings.lineInChart')}</InlineNotice>
            {takes.cash && (
                <ChoiceField id="erp-statements-mapping-cash" label={t('mappings.colCash')} options={options(catalogue.cashFlowLines)} value={cash} onChange={setCash} search />
            )}
            {takes.equity && (
                <ChoiceField id="erp-statements-mapping-equity" label={t('mappings.colEquity')} options={options(catalogue.equityColumns)} value={equity} onChange={setEquity} />
            )}
        </StatementFormModal>
    );
}
