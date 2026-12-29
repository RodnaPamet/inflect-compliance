'use client';

/**
 * What a difference is, in the auditor's judgement (Infleqt Audit 7b-2). It speaks of the
 * difference on the screen; another one is decided anew. When a colleague does something
 * to the line meanwhile, what was typed stays here and the form says what happened.
 */
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup } from '@/components/ui/toggle-group';
import type { ResultLine } from '@/app-layer/usecases/audit-inventory-count-results';
import { wayOf, withoutSign } from '@/lib/audit-inventory/result-groups';
import { DECISION_CODES_OFFERED, DECISION_NOTE_MAX, type DecisionCode } from '@/lib/audit-inventory/results';
import { useUnsavedChangesWarning, useUnsavedNavigationGuard } from '@/lib/hooks/use-unsaved-changes-warning';

import { useCountWords } from '../../_components/count-ui';
import { useAct, type ResultsAt } from './use-act';

type Missing = 'code' | 'explained' | 'note';

export function DecisionForm({ line, at, onDecided, onTouched }: { line: ResultLine; at: ResultsAt; onDecided: () => void; onTouched: (touched: boolean) => void }) {
    const { t, tData, pieces } = useCountWords();
    const { act, busy, error } = useAct(at);
    /** What this person is looking at while they write. */
    const [about, setAbout] = useState(line.difference!);
    const [read, setRead] = useState(line.decisions.length);
    const [code, setCode] = useState<DecisionCode | null>(null);
    const [part, setPart] = useState(false);
    const [explained, setExplained] = useState('');
    const [note, setNote] = useState('');
    const [missing, setMissing] = useState<Missing | null>(null);
    const [touched, setTouched] = useState(false);
    useUnsavedChangesWarning(touched && !busy);
    useUnsavedNavigationGuard(touched && !busy, t('enter.leaveConfirm'));
    const touch = () => {
        setTouched(true);
        setMissing(null);
        onTouched(true);
    };
    const { results } = at;
    const theirs = line.decisions.length > read ? line.decisions.at(-1) : undefined;
    const isAnother = line.difference !== null && line.difference !== about;
    /** Why there is nothing to decide any more. */
    const ended = line.canDecide ? null
        : results.closed ? t('refused.AUDIT_CLOSED')
          : results.count.setAside ? t('refused.COUNT_SET_ASIDE')
            : line.state === 'TO_COUNT' ? t('results.nothingToDecide.TO_COUNT')
              : t(line.state === 'NOT_COUNTED' ? 'refused.COUNT_LINE_NOT_COUNTED' : 'refused.NO_DIFFERENCE');
    const changed = !busy && (ended !== null || isAnother || theirs !== undefined);
    const readIt = () => {
        setRead(line.decisions.length);
        if (!isAnother) return;
        setAbout(line.difference!);
        setPart(false);
        setExplained('');
    };
    const all = pieces(withoutSign(about), line.unit);

    async function save() {
        const lacks: Missing | null = code === null ? 'code' : code !== 'ERROR' && part && explained.trim() === '' ? 'explained' : note.trim() === '' ? 'note' : null;
        setMissing(lacks);
        if (lacks) return;
        const done = await act('decisions', { lineId: line.id, about, after: read, code, explained: code === 'ERROR' ? null : part ? explained.trim() : withoutSign(about), note: note.trim() });
        if (!done) return;
        onTouched(false);
        onDecided();
    }
    return (
        <form
            className="space-y-default"
            id="count-decision-form"
            noValidate
            onSubmit={(e) => {
                e.preventDefault();
                void save();
            }}
        >
            <FormField label={t('results.whatIsIt', { difference: `${all}, ${t(`results.way.${wayOf(about)}`)}` })} required error={missing === 'code' ? t('results.chooseOne') : undefined}>
                <RadioGroup id="count-decision-code" aria-label={t('results.decisionColumn')} value={code ?? ''} onValueChange={(next) => (touch(), setCode(next as DecisionCode))} className="gap-0">
                    {DECISION_CODES_OFFERED.map((one) => (
                        <label key={one} htmlFor={`count-decision-${one}`} className="flex min-h-11 cursor-pointer items-center gap-compact text-sm text-content-default">
                            <RadioGroupItem value={one} id={`count-decision-${one}`} />
                            {t(`results.decision.${one}`)}
                        </label>
                    ))}
                </RadioGroup>
            </FormField>
            <p className="text-xs text-content-muted">{t('results.correctedByClient')}</p>
            {code !== null && code !== 'ERROR' && (
                <>
                    <FormField label={t('results.explains')} description={t('results.explainsHint')}>
                        <ToggleGroup
                            size="sm"
                            ariaLabel={t('results.explains')}
                            options={[
                                { value: 'ALL', label: t('results.explainsAll', { quantity: all }) },
                                { value: 'PART', label: t('results.explainsPart') },
                            ]}
                            selected={part ? 'PART' : 'ALL'}
                            selectAction={(next) => (touch(), setPart(next === 'PART'))}
                        />
                    </FormField>
                    {part && (
                        <FormField label={line.unit ? t('results.howMuchIn', { unit: line.unit }) : t('results.howMuch')} required error={missing === 'explained' ? t('refused.EXPLAINED_NEEDED') : undefined}>
                            <Input id="count-decision-explained" inputMode="decimal" autoComplete="off" value={explained} onChange={(e) => (touch(), setExplained(e.target.value))} />
                        </FormField>
                    )}
                </>
            )}
            <FormField label={t('results.how')} description={t('results.howHint')} required error={missing === 'note' ? t('results.noteNeeded') : undefined}>
                <Textarea id="count-decision-note" rows={3} maxLength={DECISION_NOTE_MAX} value={note} onChange={(e) => (touch(), setNote(e.target.value))} />
            </FormField>
            {error && !changed && (
                <InlineNotice variant="error" id="count-decision-error">
                    {error}
                </InlineNotice>
            )}
            {changed && (
                <InlineNotice variant="warning" id="count-decision-changed">
                    <div className="space-y-tight">
                        {ended !== null ? (
                            <p>
                                {ended} {t('results.typedStays')}
                            </p>
                        ) : (
                            <>
                                {theirs && (
                                    <p>
                                        {t('results.decidedWhile', { name: theirs.by.name ?? tData('someone'), decision: t(`results.decision.${theirs.code}`) })}
                                    </p>
                                )}
                                {isAnother && <p>{t('results.changedWhile', { before: all, now: pieces(line.difference!, line.unit) })}</p>}
                                <Button variant="secondary" size="sm" onClick={readIt}>
                                    {t(isAnother ? 'results.decideNew' : 'results.decideAllTheSame')}
                                </Button>
                            </>
                        )}
                    </div>
                </InlineNotice>
            )}
            <div className="flex flex-wrap gap-tight">
                <Button type="submit" variant="primary" loading={busy} disabled={busy || changed} id="count-decision-save">
                    {t('results.decide')}
                </Button>
            </div>
        </form>
    );
}
