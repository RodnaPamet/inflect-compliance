'use client';

/**
 * Propose a closing entry (Inflect Business P18). A person writes the lines of
 * an accrual, a prepayment, a tax charge or another entry; a remeasurement and
 * the year-end transfer are computed by the server from the books. Nothing
 * posts here: a second person approves it first.
 */
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import { adjustmentKindsOf, balancesToRemeasure, closeBase, dayAfterMonth, isCloseRef, isReversingKind, type CloseRunWire } from '@/lib/erp/close/close-ui';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import { CloseFormModal } from '../CloseFormModal';
import { ChoiceField, DayField, EvidenceField } from '../fields';
import { useCloseSend } from '../use-close-send';
import { blankEntryLine, EntryLinesEditor, entryLinesBody, entryLinesReady, type EntryLine } from './EntryLinesEditor';
import { blankRemeasurement, RemeasurementFields, remeasurementBody, remeasurementReady } from './RemeasurementFields';
import { accountOption, useCloseAccounts } from './use-close-accounts';

export function ProposeEntryModal({ run, onClose, onStale, onDone }: { run: CloseRunWire; onClose: () => void; onStale: () => void; onDone: () => void }) {
    const t = useTranslations('modules');
    const [commandId] = useState(() => newErpCommandId('close-entry'));
    const open = useMemo(() => balancesToRemeasure(run), [run]);
    const openKinds = useMemo(() => [...new Set(open.map((b) => b.kind))], [open]);
    const { accounts, loading, failed, truncated } = useCloseAccounts(run.bookId, 'NONE');
    const [kind, setKind] = useState('');
    const [lines, setLines] = useState<EntryLine[]>(() => [blankEntryLine(1, 'DEBIT'), blankEntryLine(2, 'CREDIT')]);
    const [reversesOn, setReversesOn] = useState(() => dayAfterMonth(run.periodCode));
    const [fx, setFx] = useState(() => blankRemeasurement([...new Set(open.map((b) => b.currency))]));
    const [resultAccount, setResultAccount] = useState('');
    const [evidence, setEvidence] = useState('');
    const { saving, error, send } = useCloseSend(onStale);

    const written = kind !== '' && kind !== 'FX_REMEASUREMENT' && kind !== 'CLOSING_TRANSFER';
    const filled = written
        ? entryLinesReady(lines, accounts) && (!isReversingKind(kind) || reversesOn >= dayAfterMonth(run.periodCode))
        : kind === 'FX_REMEASUREMENT'
          ? remeasurementReady(fx, openKinds)
          : kind === 'CLOSING_TRANSFER' && resultAccount !== '';

    async function submit() {
        const content = written
            ? { lines: entryLinesBody(lines, accounts), ...(isReversingKind(kind) ? { reversesOn } : {}) }
            : kind === 'FX_REMEASUREMENT'
              ? { remeasurement: remeasurementBody(fx) }
              : { resultAccountCode: resultAccount };
        const done = await send(`${closeBase(run.bookId)}/runs/${run.id}/adjustments`, { adjustmentKind: kind, ...content, evidenceReference: evidence.trim(), commandId });
        if (done) onDone();
    }

    return (
        <CloseFormModal
            id="erp-close-entry"
            title={t('erp.close.propose.title', { month: run.periodCode })}
            description={t('erp.close.propose.description')}
            confirmLabel={t('erp.close.propose.confirm')}
            disabled={!filled || !isCloseRef(evidence)}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            <ChoiceField
                id="erp-close-entry-kind"
                label={t('erp.close.propose.kind')}
                description={kind ? t(`erp.close.adjustmentKindHint.${kind}`) : undefined}
                options={adjustmentKindsOf(run.periodCode).map((k) => ({ value: k, label: t(`erp.close.adjustmentKind.${k}`) }))}
                value={kind}
                onChange={setKind}
            />
            {(failed || truncated || (!loading && accounts.length === 0)) && (
                <InlineNotice variant={failed ? 'error' : 'warning'} id="erp-close-entry-accounts">
                    {t(failed ? 'erp.close.accountsFailed' : truncated ? 'erp.close.accountsTruncated' : 'erp.close.propose.noAccounts')}
                </InlineNotice>
            )}
            {written && <EntryLinesEditor bookId={run.bookId} currency={run.currency} accounts={accounts} lines={lines} onChange={setLines} />}
            {written && isReversingKind(kind) && (
                <DayField
                    id="erp-close-entry-reverses"
                    label={t('erp.close.propose.reversesOn')}
                    description={t('erp.close.propose.reversesHint')}
                    value={reversesOn}
                    onChange={setReversesOn}
                    before={dayAfterMonth(run.periodCode)}
                />
            )}
            {kind === 'FX_REMEASUREMENT' && <RemeasurementFields currency={run.currency} kinds={openKinds} accounts={accounts} form={fx} onChange={setFx} />}
            {kind === 'CLOSING_TRANSFER' && (
                <ChoiceField
                    id="erp-close-entry-result"
                    search
                    label={t('erp.close.propose.resultAccount')}
                    description={t('erp.close.propose.resultHint')}
                    options={accounts.filter((a) => a.statementLine?.startsWith('BS.')).map(accountOption)}
                    value={resultAccount}
                    onChange={setResultAccount}
                />
            )}
            {kind && <EvidenceField id="erp-close-entry-evidence" value={evidence} onChange={setEvidence} />}
        </CloseFormModal>
    );
}
