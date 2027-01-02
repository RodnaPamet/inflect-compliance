'use client';

/** States the yearly count, or that the company is small enough to owe none (Inflect Business P35.3). Every area is answered; none is assumed. */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import { statementSha } from '@/lib/erp/statements/statements-ui';
import { INVENTORY_AREAS, INVENTORY_KINDS, INVENTORY_OUTCOMES, type InventoryArea } from '@/lib/erp/year-end/rules';
import { typedMinor, yearEndRoot } from '@/lib/erp/year-end/year-end-ui';
import { ChoiceField, DayField, isPaper, NO_PAPER, PaperFields } from '../financial-statements/fields';
import { StatementFormModal } from '../financial-statements/StatementFormModal';
import { useYearEndSend } from './use-year-end-send';
import type { DialogProps } from './YearEndDialogs';

type Answer = { outcome: string; amount: string };
const BLANK: Answer = { outcome: '', amount: '' };
const signedAmount = (text: string) => {
    const minor = typedMinor(text, true);
    return minor === null || minor === '0' ? null : minor;
};

export function InventoryModal({ bookId, year, data, today, onClose, onDone, onStale, onReread }: DialogProps) {
    const t = useTranslations('modules.erp.yearEnd');
    const [commandId] = useState(() => newErpCommandId('year-count'));
    const [kind, setKind] = useState('');
    const [countedOn, setCountedOn] = useState('');
    const [answers, setAnswers] = useState<Partial<Record<InventoryArea, Answer>>>({});
    const [paper, setPaper] = useState(NO_PAPER);
    const { saving, error, send } = useYearEndSend({ onStale, onReread });
    const answerOf = (area: InventoryArea) => answers[area] ?? BLANK;
    const change = (area: InventoryArea, next: Partial<Answer>) => setAnswers((had) => ({ ...had, [area]: { ...(had[area] ?? BLANK), ...next } }));
    const answered = (area: InventoryArea) => answerOf(area).outcome !== '' && (answerOf(area).outcome !== 'ADJUSTED' || signedAmount(answerOf(area).amount) !== null);
    const ready = isPaper(paper) && (kind === 'EXEMPT_SMALL' || (kind === 'COUNTED' && countedOn !== '' && INVENTORY_AREAS.every(answered)));

    const save = async () => {
        const proof = { evidenceReference: paper.ref.trim(), sha256: statementSha(paper.sha) };
        const shared = { commandId, fiscalYear: Number(year), proof };
        const answer = await send(
            `${yearEndRoot(bookId)}/inventories`,
            kind === 'COUNTED'
                ? {
                      ...shared, kind, countedOn,
                      areas: INVENTORY_AREAS.map((area) => ({ area, outcome: answerOf(area).outcome, ...(answerOf(area).outcome === 'ADJUSTED' ? { adjustedMinor: signedAmount(answerOf(area).amount) } : {}) })),
                  }
                : { ...shared, kind },
        );
        if (answer) onDone(t('inventory.stated'));
    };
    return (
        <StatementFormModal
            id="erp-year-end-inventory-form"
            title={t('inventory.formTitle', { year })}
            description={t('inventory.formDesc')}
            confirmLabel={t('inventory.confirm')}
            disabled={!ready}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void save()}
        >
            <ChoiceField
                id="erp-year-end-inventory-kind"
                label={t('inventory.kind')}
                // The exemption is offered where the statements show the sales it rests on.
                options={INVENTORY_KINDS.filter((k) => k === 'COUNTED' || data.inventory.exempt === true).map((k) => ({ value: k, label: t(`inventory.kindOf.${k}`) }))}
                value={kind}
                onChange={setKind}
            />
            {kind === 'COUNTED' && (
                <>
                    <DayField id="erp-year-end-inventory-day" label={t('inventory.day')} description={t('inventory.dayDesc')} value={countedOn} onChange={setCountedOn} from={`${year}-01-01`} to={today} />
                    {INVENTORY_AREAS.map((area) => (
                        <div key={area} className="grid grid-cols-1 gap-compact sm:grid-cols-2">
                            <ChoiceField
                                id={`erp-year-end-area-${area}`}
                                label={t(`area.${area}`)}
                                options={INVENTORY_OUTCOMES.map((o) => ({ value: o, label: t(`outcome.${o}`) }))}
                                value={answerOf(area).outcome}
                                onChange={(outcome) => change(area, { outcome })}
                            />
                            {answerOf(area).outcome === 'ADJUSTED' && (
                                <FormField
                                    label={t('inventory.adjusted')}
                                    description={t('inventory.adjustedDesc')}
                                    error={answerOf(area).amount.trim() !== '' && signedAmount(answerOf(area).amount) === null ? t('badAmount') : undefined}
                                    required
                                >
                                    <Input id={`erp-year-end-adjusted-${area}`} value={answerOf(area).amount} maxLength={20} onChange={(e) => change(area, { amount: e.target.value })} />
                                </FormField>
                            )}
                        </div>
                    ))}
                </>
            )}
            {kind !== '' && <PaperFields id="erp-year-end-inventory-paper" title={t(kind === 'COUNTED' ? 'inventory.paperCounted' : 'inventory.paperExempt')} value={paper} onChange={setPaper} />}
        </StatementFormModal>
    );
}
