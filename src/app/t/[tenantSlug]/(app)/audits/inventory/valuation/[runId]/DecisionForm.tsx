'use client';

/**
 * What a difference is, in the auditor's judgement (Infleqt Audit 7c). When a colleague
 * decides about the item meanwhile, what was typed stays here and the form shows their
 * decision before it lets this one be saved.
 */
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup } from '@/components/ui/toggle-group';
import type { ResultRow, RunView } from '@/app-layer/usecases/audit-inventory-runs';
import { withoutSign } from '@/lib/audit-inventory/result-groups';
import { DECISION_NOTE_MAX } from '@/lib/audit-inventory/results';
import { VALUATION_DECISION_CODES, type RunDecisionCode } from '@/lib/audit-inventory/runs';
import { useUnsavedChangesWarning, useUnsavedNavigationGuard } from '@/lib/hooks/use-unsaved-changes-warning';

import { useValuationWords } from '../_components/valuation-ui';
import { useRunAct, type RunAt } from './use-run';

type Field = 'code' | 'explained' | 'note';
const REFUSED_AT: Record<string, Field> = { CODE_NEEDED: 'code', EXPLAINED_NEEDED: 'explained', EXPLAINED_TOO_MUCH: 'explained', AMOUNT_INVALID: 'explained', NOTE_NEEDED: 'note' };

export function DecisionForm({ row, at, onDecided, onTouched }: { row: ResultRow; at: RunAt; onDecided: (row: ResultRow) => void; onTouched: (touched: boolean) => void }) {
    const { t, tCount, tData, amount } = useValuationWords();
    const { act, busy, error, clear } = useRunAct(at);
    const { run } = at;
    const { currency } = run.list;
    /** How many decisions this person has seen. */
    const [read, setRead] = useState(row.decisions.length);
    const [code, setCode] = useState<RunDecisionCode | null>(null);
    const [part, setPart] = useState(false);
    const [explained, setExplained] = useState('');
    const [note, setNote] = useState('');
    const [missing, setMissing] = useState<Field | null>(null);
    const [touched, setTouched] = useState(false);
    useUnsavedChangesWarning(touched && !busy);
    useUnsavedNavigationGuard(touched && !busy, tCount('enter.leaveConfirm'));
    const touch = () => {
        setTouched(true);
        setMissing(null);
        clear();
        onTouched(true);
    };
    const about = withoutSign(row.about!);
    const all = amount(about, currency);
    const theirs = row.decisions.length > read ? row.decisions.at(-1) : undefined;
    const ended = row.canDecide && run.can.record ? null : t(run.closed ? 'refused.AUDIT_CLOSED' : run.setAside ? 'refused.RUN_SET_ASIDE' : 'refused.NOT_FIELDWORK');
    const changed = !busy && (ended !== null || theirs !== undefined);
    const refusedAt = error?.reason ? REFUSED_AT[error.reason] : undefined;
    const errorAt = (which: Field, said: string) => (missing === which ? said : refusedAt === which ? error!.text : undefined);

    async function save() {
        const lacks: Field | null = code === null ? 'code' : code !== 'ERROR' && part && explained.trim() === '' ? 'explained' : note.trim() === '' ? 'note' : null;
        setMissing(lacks);
        if (lacks) return;
        const done = await act<{ row: ResultRow; run: RunView }>('decisions', { outcome: row.outcome, rank: row.rank, after: read, code, explained: code === 'ERROR' ? null : part ? explained.trim() : about, note: note.trim() });
        if (done === null) return;
        at.onRun(done.run);
        onTouched(false);
        onDecided(done.row);
    }
    return (
        <form
            className="space-y-default"
            id="valuation-decision-form"
            noValidate
            onSubmit={(e) => {
                e.preventDefault();
                void save();
            }}
        >
            <FormField label={t('decide.whatIsIt', { amount: all })} required error={errorAt('code', tCount('results.chooseOne'))}>
                <RadioGroup id="valuation-decision-code" aria-label={t('lines.decision')} value={code ?? ''} onValueChange={(next) => (touch(), setCode(next as RunDecisionCode))} className="gap-0">
                    {VALUATION_DECISION_CODES.map((one) => (
                        <label key={one} htmlFor={`valuation-decision-${one}`} className="flex min-h-11 cursor-pointer items-center gap-compact text-sm text-content-default">
                            <RadioGroupItem value={one} id={`valuation-decision-${one}`} />
                            <span className="min-w-0">
                                {t(`decision.${one}`)}
                                {one === 'ERROR' && <span className="block text-xs text-content-muted">{t('decide.error')}</span>}
                            </span>
                        </label>
                    ))}
                </RadioGroup>
            </FormField>
            {code !== null && code !== 'ERROR' && (
                <>
                    <FormField label={tCount('results.explains')} description={tCount('results.explainsHint')}>
                        <ToggleGroup
                            size="sm"
                            ariaLabel={tCount('results.explains')}
                            options={[
                                { value: 'ALL', label: tCount('results.explainsAll', { quantity: all }) },
                                { value: 'PART', label: tCount('results.explainsPart') },
                            ]}
                            selected={part ? 'PART' : 'ALL'}
                            selectAction={(next) => (touch(), setPart(next === 'PART'))}
                        />
                    </FormField>
                    {part && (
                        <FormField label={t('decide.inAmount', { currency: currency ?? '' })} required error={errorAt('explained', t('refused.EXPLAINED_NEEDED'))}>
                            <Input id="valuation-decision-explained" inputMode="decimal" autoComplete="off" value={explained} onChange={(e) => (touch(), setExplained(e.target.value))} />
                        </FormField>
                    )}
                </>
            )}
            <FormField label={tCount('results.how')} description={tCount('results.howHint')} required error={errorAt('note', tCount('results.noteNeeded'))}>
                <Textarea id="valuation-decision-note" rows={3} maxLength={DECISION_NOTE_MAX} value={note} onChange={(e) => (touch(), setNote(e.target.value))} />
            </FormField>
            {error && !changed && !(refusedAt && (refusedAt !== 'explained' || part)) && (
                <InlineNotice variant="error" id="valuation-decision-error">
                    {error.text}
                </InlineNotice>
            )}
            {changed && (
                <InlineNotice variant="warning" id="valuation-decision-changed">
                    <div className="space-y-tight">
                        {ended !== null ? (
                            <p>
                                {ended} {t('decide.typedStays')}
                            </p>
                        ) : (
                            <>
                                <p>{t('decide.decidedWhile', { name: theirs!.by.name ?? tData('someone'), decision: t(`decision.${theirs!.code}`) })}</p>
                                <p className="whitespace-pre-line wrap-anywhere">{theirs!.note}</p>
                                <Button variant="secondary" size="sm" onClick={() => (clear(), setRead(row.decisions.length))} id="valuation-decision-read">
                                    {tCount('results.decideAllTheSame')}
                                </Button>
                            </>
                        )}
                    </div>
                </InlineNotice>
            )}
            <div className="flex flex-wrap gap-tight">
                <Button type="submit" variant="primary" loading={busy} disabled={busy || changed} id="valuation-decision-save">
                    {tCount('results.decide')}
                </Button>
            </div>
        </form>
    );
}
