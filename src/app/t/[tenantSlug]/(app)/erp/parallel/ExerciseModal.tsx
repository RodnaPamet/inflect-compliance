'use client';

/**
 * Record an exercise that was run (Inflect Business P27.2): which one, how it
 * went, when, and what was measured. One that did not work is recorded too.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { isCloseRef } from '@/lib/erp/close/close-ui';
import { ERP_DRILL_OUTCOMES, type ErpDrillKind, type ErpDrillOutcome } from '@/lib/erp/cutover/drills';
import { DRILL_KINDS_IN_ORDER, DRILL_MEASURES, drillMoment, drillsPath, isLaterThanNow, wholeInput, type DrillMeasure } from '@/lib/erp/cutover/parallel-ui';
import { CloseFormModal } from '../close/CloseFormModal';
import { ChoiceField, DayTimeField } from '../tax/fields';
import { ReferenceField } from './ReferenceField';
import { useCommandId } from './use-command-id';
import { useParallelSend } from './use-parallel-send';

export function ExerciseModal({ bookId, onClose, onDone }: { bookId: string; onClose: () => void; onDone: () => void }) {
    const t = useTranslations('modules');
    const [kind, setKind] = useState<ErpDrillKind | ''>('');
    const [outcome, setOutcome] = useState<ErpDrillOutcome | ''>('');
    const [start, setStart] = useState({ day: '', time: '' });
    const [finish, setFinish] = useState({ day: '', time: '' });
    const [typed, setTyped] = useState<Partial<Record<DrillMeasure, string>>>({});
    const [reference, setReference] = useState('');
    const { saving, error, setError, send } = useParallelSend(onClose);

    const asked: readonly DrillMeasure[] = kind ? DRILL_MEASURES[kind] : [];
    const measured = asked.map((code) => [code, wholeInput(typed[code] ?? '')] as const);
    const startedAt = drillMoment(start.day, start.time);
    const finishedAt = drillMoment(finish.day, finish.time);
    const backwards = startedAt !== null && finishedAt !== null && finishedAt < startedAt;
    const input = { drillKind: kind, outcome, startedAt, finishedAt, measures: Object.fromEntries(measured), evidenceReference: reference.trim() };
    const commandId = useCommandId(input, 'exercise');
    const ready = kind !== '' && outcome !== '' && startedAt !== null && finishedAt !== null && !backwards && measured.every(([, n]) => n !== null) && isCloseRef(reference);

    async function submit() {
        if (finishedAt !== null && isLaterThanNow(finishedAt)) return setError(t('erp.parallel.record.future'));
        if (await send(drillsPath(bookId), { ...input, commandId: commandId() })) onDone();
    }

    return (
        <CloseFormModal
            id="erp-exercise-form"
            title={t('erp.parallel.record.title')}
            description={t('erp.parallel.record.description')}
            confirmLabel={t('erp.parallel.record.confirm')}
            disabled={!ready}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            <ChoiceField
                id="erp-exercise-kind"
                label={t('erp.parallel.exercises.colExercise')}
                description={kind ? t(`erp.parallel.exercise.${kind}.about`) : undefined}
                options={DRILL_KINDS_IN_ORDER.map((k) => ({ value: k, label: t(`erp.parallel.exercise.${k}.name`) }))}
                value={kind}
                onChange={(next) => setKind(DRILL_KINDS_IN_ORDER.find((k) => k === next) ?? '')}
            />
            <ChoiceField
                id="erp-exercise-outcome"
                label={t('erp.parallel.record.outcome')}
                options={ERP_DRILL_OUTCOMES.map((o) => ({ value: o, label: t(`erp.parallel.outcome.${o}`) }))}
                value={outcome}
                onChange={(next) => setOutcome(ERP_DRILL_OUTCOMES.find((o) => o === next) ?? '')}
            />
            <DayTimeField id="erp-exercise-start" dayLabel={t('erp.parallel.record.started')} day={start.day} time={start.time} onDay={(day) => setStart((s) => ({ ...s, day }))} onTime={(time) => setStart((s) => ({ ...s, time }))} />
            <DayTimeField id="erp-exercise-finish" dayLabel={t('erp.parallel.record.finished')} day={finish.day} time={finish.time} onDay={(day) => setFinish((s) => ({ ...s, day }))} onTime={(time) => setFinish((s) => ({ ...s, time }))} />
            {backwards && (
                <p className="text-sm text-content-error" role="alert">
                    {t('erp.parallel.record.backwards')}
                </p>
            )}
            {asked.map((code) => {
                const value = typed[code] ?? '';
                return (
                    <FormField key={code} label={t(`erp.parallel.measure.${code}`)} required error={value.trim() !== '' && wholeInput(value) === null ? t('erp.parallel.record.whole') : undefined}>
                        <Input id={`erp-exercise-${code}`} inputMode="numeric" autoComplete="off" value={value} onChange={(e) => setTyped((s) => ({ ...s, [code]: e.target.value }))} />
                    </FormField>
                );
            })}
            <ReferenceField id="erp-exercise-document" value={reference} onChange={setReference} />
        </CloseFormModal>
    );
}
