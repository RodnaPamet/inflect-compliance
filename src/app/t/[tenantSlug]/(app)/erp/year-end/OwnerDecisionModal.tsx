'use client';

/** Records what the owner's signed decision says (Inflect Business P35.3): where the whole profit goes, or how the whole loss is covered. */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import { statementSha } from '@/lib/erp/statements/statements-ui';
import { checkAllocations } from '@/lib/erp/year-end/rules';
import { typedMinor, yearEndRoot } from '@/lib/erp/year-end/year-end-ui';
import { DayField, isPaper, NO_PAPER, PaperFields } from '../financial-statements/fields';
import { StatementFormModal } from '../financial-statements/StatementFormModal';
import { useYearEndSend } from './use-year-end-send';
import type { DialogProps } from './YearEndDialogs';

export function OwnerDecisionModal({ bookId, year, data, today, money, onClose, onDone, onStale, onReread }: DialogProps) {
    const t = useTranslations('modules.erp.yearEnd');
    const [commandId] = useState(() => newErpCommandId('owner-decision'));
    const [decidedOn, setDecidedOn] = useState('');
    const [amounts, setAmounts] = useState<Record<string, string>>({});
    const [paper, setPaper] = useState(NO_PAPER);
    const { saving, error, send } = useYearEndSend({ onStale, onReread });
    const result = data.ownerDecision.result;
    if (!result) return null;
    const first = `${Number(year) + 1}-01-01`;
    const given = result.places.flatMap((code) => {
        const text = amounts[code]?.trim() ?? '';
        const minor = typedMinor(text);
        return text === '' || minor === '0' ? [] : [{ code, minor: minor ?? 'wrong' }];
    });
    const check = checkAllocations(BigInt(result.minor), given);
    const complete = 'ok' in check;
    const save = async () => {
        if (!('ok' in check)) return;
        const answer = await send(`${yearEndRoot(bookId)}/owner-decisions`, {
            commandId, fiscalYear: Number(year), decidedOn, allocations: check.ok, proof: { evidenceReference: paper.ref.trim(), sha256: statementSha(paper.sha) },
        });
        if (answer) onDone(t('decision.recorded'));
    };
    return (
        <StatementFormModal
            id="erp-year-end-decision-form"
            title={t('decision.formTitle', { year })}
            description={t('decision.formDesc')}
            confirmLabel={t('decision.confirm')}
            disabled={!complete || decidedOn === '' || !isPaper(paper)}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void save()}
        >
            <DayField id="erp-year-end-decided-on" label={t('decision.day')} value={decidedOn} onChange={setDecidedOn} from={result.from > first ? result.from : first} to={today} />
            {result.places.length === 0 ? (
                <p className="text-sm text-content-muted">{t('decision.nothingToPlace')}</p>
            ) : (
                <>
                    <p className={complete ? 'text-sm text-content-muted' : 'text-sm text-content-warning'} id="erp-year-end-decision-left" aria-live="polite">
                        {complete
                            ? t('decision.allPlaced', { total: money(result.minor.replace('-', '')) })
                            : t('decision.left', { total: money(result.minor.replace('-', '')), left: money('leftMinor' in check ? check.leftMinor : '0') })}
                    </p>
                    {result.places.map((code) => {
                        const text = amounts[code] ?? '';
                        return (
                            <FormField key={code} label={t(`allocation.${code}`)} description={t(`allocationHint.${code}`)} error={text.trim() !== '' && typedMinor(text) === null ? t('badAmount') : undefined}>
                                <Input id={`erp-year-end-allocation-${code}`} inputMode="decimal" value={text} maxLength={20} onChange={(e) => setAmounts((had) => ({ ...had, [code]: e.target.value }))} />
                            </FormField>
                        );
                    })}
                </>
            )}
            <PaperFields id="erp-year-end-decision-paper" title={t('decision.paper')} value={paper} onChange={setPaper} />
        </StatementFormModal>
    );
}
