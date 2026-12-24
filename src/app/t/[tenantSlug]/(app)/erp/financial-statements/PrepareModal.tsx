'use client';

/**
 * Preparing the year's statements (Inflect Business P18.3): provisional from
 * the books as they stand, or final once the year is closed. It says first
 * what would refuse it, so nobody sends a request that cannot succeed.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import { STATEMENT_BASES_UI, statementsRoot, type ProfilesWire, type StatementSetWire } from '@/lib/erp/statements/statements-ui';
import { ChoiceField } from './fields';
import { StatementFormModal } from './StatementFormModal';
import type { StatementScope } from './StatementsClient';
import { useStatementSend } from './use-statement-send';

export function PrepareModal({
    scope,
    profiles,
    onClose,
    onDone,
    onStale,
}: {
    scope: StatementScope;
    profiles: ProfilesWire | null;
    onClose: () => void;
    onDone: (setId: string) => void;
    onStale: () => void;
}) {
    const t = useTranslations('modules.erp.financialStatements');
    const [commandId] = useState(() => newErpCommandId('statements'));
    const [basis, setBasis] = useState('PROVISIONAL');
    const { saving, error, setError, send } = useStatementSend({ onStale });

    const approved = profiles?.items.find((p) => p.profileStatus === 'APPROVED') ?? null;
    const held = !approved
        ? profiles?.items.some((p) => p.profileStatus === 'PROPOSED')
            ? t('prepare.profileWaiting', { year: scope.year })
            : t('prepare.profileMissing', { year: scope.year })
        : approved.framework === 'NAS'
          ? null
          : t('prepare.ifrs');

    const confirm = async () => {
        const answer = await send<Pick<StatementSetWire, 'id'>>(`${statementsRoot(scope.bookId)}/sets`, { commandId, fiscalYear: Number(scope.year), basis });
        if (answer) onDone(answer.id);
    };
    return (
        <StatementFormModal
            id="erp-statements-prepare"
            title={t('prepare.title', { year: scope.year })}
            description={t('prepare.description')}
            confirmLabel={t('prepare.confirm')}
            disabled={held !== null}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={confirm}
        >
            {held && (
                <InlineNotice variant="warning" id="erp-statements-prepare-held">
                    {held}
                </InlineNotice>
            )}
            <ChoiceField
                id="erp-statements-prepare-basis"
                label={t('prepare.basis')}
                description={basis === 'FINAL' ? t('prepare.finalDesc') : t('prepare.provisionalDesc')}
                options={STATEMENT_BASES_UI.map((value) => ({ value, label: t(`basis.${value}`) }))}
                value={basis}
                onChange={(value) => {
                    setBasis(value);
                    setError(null);
                }}
            />
        </StatementFormModal>
    );
}
