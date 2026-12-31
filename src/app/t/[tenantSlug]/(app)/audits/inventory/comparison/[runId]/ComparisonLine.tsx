'use client';

/**
 * One line of a comparison, beside the list (Infleqt Audit 7e): what was counted on which
 * day, how it was brought to the list's day and by what, and what the auditor decides of
 * the difference. A decision speaks of the difference in quantity: how much of it is no
 * error, and why.
 */
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Sheet } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { Heading } from '@/components/ui/typography';
import type { ComparisonResultRow, ComparisonRunView } from '@/app-layer/usecases/audit-inventory-comparison';
import { COMPARISON_DECISION_CODES, type ComparisonDecisionCode, type ComparisonOutcome } from '@/lib/audit-inventory/count-comparison';
import { DECISION_NOTE_MAX } from '@/lib/audit-inventory/results';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useUnsavedChangesWarning, useUnsavedNavigationGuard } from '@/lib/hooks/use-unsaved-changes-warning';

import { itemsOfPath } from '../../valuation/_components/valuation-ui';
import { useRunAct } from '../../valuation/[runId]/use-run';
import { useComparisonWords } from '../_components/comparison-ui';

export interface OpenComparisonLine {
    outcome: ComparisonOutcome;
    rank: number;
}
export interface ComparisonAt {
    run: ComparisonRunView;
    onRun: (next: ComparisonRunView) => void;
    readAgain: () => void;
}

type Field = 'code' | 'explained' | 'note';
const REFUSED_AT: Record<string, Field> = { CODE_NEEDED: 'code', EXPLAINED_NEEDED: 'explained', EXPLAINED_TOO_MUCH: 'explained', AMOUNT_INVALID: 'explained', NOTE_NEEDED: 'note' };

/** How the line was brought to the list's day, one sentence each. */
export function rolledSaid(row: ComparisonResultRow, run: ComparisonRunView, words: ReturnType<typeof useComparisonWords>): string[] {
    const { t, day, pieces } = words;
    const said: string[] = [];
    if (row.counted !== null) said.push(t('line.counted', { quantity: pieces(row.counted, row.unit) }));
    if (row.adjusted !== null && row.edgeOn !== null) said.push(t('line.atEdge', { quantity: pieces(row.adjusted, row.unit), day: day(row.edgeOn) }));
    if (row.moved !== null) said.push(t('line.moved', { quantity: words.signed(row.moved, row.unit), day: day(run.list.day) }));
    if (row.comparedBy !== null) said.push(t(`by.${row.comparedBy}`));
    if (row.atListDay !== null) said.push(t('line.atListDay', { quantity: pieces(row.atListDay, row.unit), day: day(run.list.day) }));
    if (row.listQuantity !== null) said.push(t('line.inList', { quantity: pieces(row.listQuantity, row.unit) }));
    return said;
}

function DecisionForm({ row, at, onDecided, onTouched }: { row: ComparisonResultRow; at: ComparisonAt; onDecided: (row: ComparisonResultRow) => void; onTouched: (touched: boolean) => void }) {
    const words = useComparisonWords();
    const { t, tCount, tData, pieces } = words;
    const { act, busy, error, clear } = useRunAct({ run: at.run, readAgain: at.readAgain, refusal: words.refusal });
    const { run } = at;
    const [read, setRead] = useState(row.decisions.length);
    const [code, setCode] = useState<ComparisonDecisionCode | null>(null);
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
    const about = row.about!;
    const all = words.signed(about, row.unit);
    const theirs = row.decisions.length > read ? row.decisions.at(-1) : undefined;
    const ended = row.canDecide && run.can.record ? null : t(run.closed ? 'refused.AUDIT_CLOSED' : run.setAside ? 'refused.RUN_SET_ASIDE' : 'refused.NOT_FIELDWORK');
    const changed = !busy && (ended !== null || theirs !== undefined);
    const refusedAt = error?.reason ? REFUSED_AT[error.reason] : undefined;
    const errorAt = (which: Field, said: string) => (missing === which ? said : refusedAt === which ? error!.text : undefined);

    async function save() {
        const lacks: Field | null = code === null ? 'code' : code !== 'ERROR' && part && explained.trim() === '' ? 'explained' : note.trim() === '' ? 'note' : null;
        setMissing(lacks);
        if (lacks) return;
        const done = await act<{ row: ComparisonResultRow; run: ComparisonRunView }>('decisions', { outcome: row.outcome, rank: row.rank, after: read, code, explained: code === 'ERROR' ? null : part ? explained.trim() : about, note: note.trim() });
        if (done === null) return;
        at.onRun(done.run);
        onTouched(false);
        onDecided(done.row);
    }
    return (
        <form
            className="space-y-default"
            id="comparison-decision-form"
            noValidate
            onSubmit={(e) => {
                e.preventDefault();
                void save();
            }}
        >
            <FormField label={t('decide.whatIsIt', { quantity: all })} required error={errorAt('code', tCount('results.chooseOne'))}>
                <RadioGroup id="comparison-decision-code" aria-label={t('lines.decision')} value={code ?? ''} onValueChange={(next) => (touch(), setCode(next as ComparisonDecisionCode))} className="gap-0">
                    {COMPARISON_DECISION_CODES.map((one) => (
                        <label key={one} htmlFor={`comparison-decision-${one}`} className="flex min-h-11 cursor-pointer items-center gap-compact text-sm text-content-default">
                            <RadioGroupItem value={one} id={`comparison-decision-${one}`} />
                            <span className="min-w-0">
                                {t(`decision.${one}`)}
                                <span className="block text-xs text-content-muted">{t(`decisionHint.${one}`)}</span>
                            </span>
                        </label>
                    ))}
                </RadioGroup>
            </FormField>
            {code !== null && code !== 'ERROR' && (
                <>
                    <FormField label={t('decide.howMuch')} description={t('decide.howMuchHint')}>
                        <ToggleGroup
                            size="sm"
                            ariaLabel={t('decide.howMuch')}
                            options={[
                                { value: 'ALL', label: t('decide.all', { quantity: all }) },
                                { value: 'PART', label: t('decide.part') },
                            ]}
                            selected={part ? 'PART' : 'ALL'}
                            selectAction={(next) => (touch(), setPart(next === 'PART'))}
                        />
                    </FormField>
                    {part && (
                        <FormField label={t('decide.inQuantity', { unit: row.unit ?? '' })} description={t('decide.inQuantityHint')} required error={errorAt('explained', t('refused.EXPLAINED_NEEDED'))}>
                            <Input id="comparison-decision-explained" inputMode="decimal" autoComplete="off" value={explained} onChange={(e) => (touch(), setExplained(e.target.value))} />
                        </FormField>
                    )}
                </>
            )}
            <FormField label={tCount('results.how')} description={t('decide.noteHint')} required error={errorAt('note', tCount('results.noteNeeded'))}>
                <Textarea id="comparison-decision-note" rows={3} maxLength={DECISION_NOTE_MAX} value={note} onChange={(e) => (touch(), setNote(e.target.value))} />
            </FormField>
            {error && !changed && !(refusedAt && (refusedAt !== 'explained' || part)) && (
                <InlineNotice variant="error" id="comparison-decision-error">
                    {error.text}
                </InlineNotice>
            )}
            {changed && (
                <InlineNotice variant="warning" id="comparison-decision-changed">
                    <div className="space-y-tight">
                        {ended !== null ? (
                            <p>
                                {ended} {t('decide.typedStays')}
                            </p>
                        ) : (
                            <>
                                <p>{t('decide.decidedWhile', { name: theirs!.by.name ?? tData('someone'), decision: t(`decision.${theirs!.code}`) })}</p>
                                <p className="whitespace-pre-line wrap-anywhere">{theirs!.note}</p>
                                <Button variant="secondary" size="sm" onClick={() => (clear(), setRead(row.decisions.length))} id="comparison-decision-read">
                                    {tCount('results.decideAllTheSame')}
                                </Button>
                            </>
                        )}
                    </div>
                </InlineNotice>
            )}
            <Button type="submit" variant="primary" loading={busy} disabled={busy || changed} id="comparison-decision-save">
                {tCount('results.decide')}
            </Button>
        </form>
    );
}

export function ComparisonLineSheet({ open, listed, at, onDecided, onClose }: { open: OpenComparisonLine; listed: ComparisonResultRow | undefined; at: ComparisonAt; onDecided: (row: ComparisonResultRow) => void; onClose: () => void }) {
    const words = useComparisonWords();
    const { t, tCount, tData, moment, cents, pieces } = words;
    const { run } = at;
    // A line opened from the address, not yet among those read beside it.
    const alone = useTenantSWR<{ rows: ComparisonResultRow[] }>(listed ? null : itemsOfPath(run.id, open.outcome, 'ALL', String(open.rank - 1)), { keepPreviousData: false });
    const row = listed ?? alone.data?.rows.find((one) => one.rank === open.rank);
    const [touched, setTouched] = useState(false);
    const [leaving, setLeaving] = useState(false);
    const name = row ? (row.name ?? row.code ?? t('title')) : t('title');
    const last = row?.decisions.at(-1);
    return (
        <Sheet open onOpenChange={(next) => !next && (touched ? setLeaving(true) : onClose())} size="lg" title={name}>
            <Sheet.Header title={name} description={row ? [row.name ? row.code : null, words.place(row.place)].filter(Boolean).join(', ') : undefined} />
            <Sheet.Body tabIndex={0} role="region" aria-label={name}>
                {!row && !alone.error && <Skeleton className="h-48" />}
                {!row && alone.error && <p className="text-sm text-content-error">{t('line.gone')}</p>}
                {row && (
                    <div className="space-y-section" id="comparison-line">
                        <dl className="grid grid-cols-2 gap-default text-sm">
                            <div>
                                <dt className="text-content-muted">{t('lines.difference')}</dt>
                                <dd className="tabular-nums text-content-emphasis">{row.difference === null ? '—' : words.signed(row.difference, row.unit)}</dd>
                            </div>
                            <div>
                                <dt className="text-content-muted">{t('lines.differenceValue')}</dt>
                                <dd className="tabular-nums text-content-emphasis">{row.differenceValue === null ? t('lines.noValue') : cents(row.differenceValue, run.list.currency)}</dd>
                            </div>
                            <div>
                                <dt className="text-content-muted">{t('line.listValue')}</dt>
                                <dd className="tabular-nums text-content-default">{row.listValue === null ? '—' : cents(row.listValue, run.list.currency)}</dd>
                            </div>
                            <div>
                                <dt className="text-content-muted">{t('line.outcome')}</dt>
                                <dd className="text-content-default">{t(`outcome.${row.outcome}`)}</dd>
                            </div>
                        </dl>
                        <div className="space-y-1 text-sm text-content-default" id="comparison-line-rolled">
                            {row.whyNot && <p className="text-content-emphasis">{t('line.notCompared', { why: t(`why.${row.whyNot}`) })}</p>}
                            {rolledSaid(row, run, words).map((one) => (
                                <p key={one}>{one}</p>
                            ))}
                        </div>
                        {row.decisions.length > 0 && (
                            <div className="space-y-tight">
                                <Heading level={3} className="text-sm">
                                    {t('lines.decision')}
                                </Heading>
                                {row.decisions
                                    .slice()
                                    .reverse()
                                    .map((one) => (
                                        <ShadedRow key={one.ordinal} className="space-y-1 text-sm">
                                            <p className="text-content-emphasis">
                                                {t(`decision.${one.code}`)}
                                                {one.code !== 'ERROR' && `: ${t('decide.explained', { explained: pieces(one.explained, row.unit), all: pieces(one.about, row.unit) })}`}
                                            </p>
                                            {one === last && row.left && row.left !== '0' && <p className="text-content-emphasis">{t('decide.left', { quantity: words.signed(row.left, row.unit) })}</p>}
                                            <p className="whitespace-pre-line text-content-default wrap-anywhere">{one.note}</p>
                                            <p className="text-xs text-content-muted">{tCount('conclusion.by', { name: one.by.name ?? tData('someone'), at: moment(one.at) })}</p>
                                        </ShadedRow>
                                    ))}
                            </div>
                        )}
                        {row.about !== null && (row.canDecide || touched) && (
                            <div className="space-y-default">
                                <Heading level={3} className="text-sm">
                                    {t('line.decide')}
                                </Heading>
                                <DecisionForm row={row} at={at} onDecided={(next) => (setTouched(false), onDecided(next))} onTouched={setTouched} />
                            </div>
                        )}
                    </div>
                )}
            </Sheet.Body>
            <ConfirmDialog
                showModal={leaving}
                setShowModal={setLeaving}
                tone="danger"
                title={t('line.leaveTitle')}
                description={t('line.leaveText')}
                confirmLabel={t('line.leaveConfirm')}
                cancelLabel={tCount('enter.cancel')}
                onConfirm={() => {
                    setLeaving(false);
                    onClose();
                }}
            />
        </Sheet>
    );
}
