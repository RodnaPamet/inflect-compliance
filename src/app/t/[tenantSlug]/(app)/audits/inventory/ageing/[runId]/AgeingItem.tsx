'use client';

/**
 * One aged item, beside the list (Infleqt Audit 7d): both of its dates, how its age was
 * worked out, its years of stock, and what the auditor decides of it. A decision speaks of
 * the item's value: how much of it needs no writing down, and why. The program proposes
 * no write-down.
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
import type { AgeingResultRow, AgeingRunView } from '@/app-layer/usecases/audit-inventory-ageing';
import { AGEING_DECISION_CODES, type AgeingDecisionCode, type AgeingOutcome } from '@/lib/audit-inventory/ageing';
import { DECISION_NOTE_MAX } from '@/lib/audit-inventory/results';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useUnsavedChangesWarning, useUnsavedNavigationGuard } from '@/lib/hooks/use-unsaved-changes-warning';

import { itemsOfPath } from '../../valuation/_components/valuation-ui';
import { useRunAct } from '../../valuation/[runId]/use-run';
import { useAgeingWords } from '../_components/ageing-ui';

export interface OpenAgeingItem {
    outcome: AgeingOutcome;
    rank: number;
}
export interface AgeingAt {
    run: AgeingRunView;
    onRun: (next: AgeingRunView) => void;
    readAgain: () => void;
}

type Field = 'code' | 'explained' | 'note';
const REFUSED_AT: Record<string, Field> = { CODE_NEEDED: 'code', EXPLAINED_NEEDED: 'explained', EXPLAINED_TOO_MUCH: 'explained', AMOUNT_INVALID: 'explained', NOTE_NEEDED: 'note' };

/** How old the item is, in one sentence each: the dates it was aged by, side by side, and how. */
export function ageSaid(row: AgeingResultRow, run: AgeingRunView, words: ReturnType<typeof useAgeingWords>): string[] {
    const { t, day, decimal, pieces } = words;
    const fromList = run.parameters.source.from === 'LIST';
    const said = [
        fromList ? t('item.listDate', { day: row.lastMovementOn ? day(row.lastMovementOn) : '—' }) : t('item.dates', { out: row.lastOutOn ? day(row.lastOutOn) : t('item.never'), any: row.lastMovementOn ? day(row.lastMovementOn) : t('item.never') }),
    ];
    if (row.agedFromOn && row.ageDays !== null) said.push(t(row.ageAtLeast ? 'item.agedAtLeast' : 'item.aged', { day: day(row.agedFromOn), days: words.days(row.ageDays, row.ageAtLeast) }));
    if (row.receivedSince) said.push(t('item.receivedSince', { received: pieces(row.receivedSince, row.unit), all: row.quantity ? pieces(row.quantity, row.unit) : '—' }));
    if (row.yearsOfStock) said.push(t('item.years', { years: decimal(row.yearsOfStock), issued: row.issuedInYear ? pieces(row.issuedInYear, row.unit) : '—', days: words.number(run.figures.yearDays ?? 0) }));
    if (row.signs.includes('OBSOLETE_UNKNOWN')) said.push(t('item.obsoleteUnknown'));
    return said;
}

function DecisionForm({ row, at, onDecided, onTouched }: { row: AgeingResultRow; at: AgeingAt; onDecided: (row: AgeingResultRow) => void; onTouched: (touched: boolean) => void }) {
    const words = useAgeingWords();
    const { t, tCount, tData, cents } = words;
    const { act, busy, error, clear } = useRunAct({ run: at.run, readAgain: at.readAgain, refusal: words.refusal });
    const { run } = at;
    const { currency } = run.list;
    const [read, setRead] = useState(row.decisions.length);
    const [code, setCode] = useState<AgeingDecisionCode | null>(null);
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
    const all = cents(about, currency);
    const theirs = row.decisions.length > read ? row.decisions.at(-1) : undefined;
    const ended = row.canDecide && run.can.record ? null : t(run.closed ? 'refused.AUDIT_CLOSED' : run.setAside ? 'refused.RUN_SET_ASIDE' : 'refused.NOT_FIELDWORK');
    const changed = !busy && (ended !== null || theirs !== undefined);
    const refusedAt = error?.reason ? REFUSED_AT[error.reason] : undefined;
    const errorAt = (which: Field, said: string) => (missing === which ? said : refusedAt === which ? error!.text : undefined);

    async function save() {
        const lacks: Field | null = code === null ? 'code' : code !== 'ERROR' && part && explained.trim() === '' ? 'explained' : note.trim() === '' ? 'note' : null;
        setMissing(lacks);
        if (lacks) return;
        const done = await act<{ row: AgeingResultRow; run: AgeingRunView }>('decisions', { outcome: row.outcome, rank: row.rank, after: read, code, explained: code === 'ERROR' ? null : part ? explained.trim() : about, note: note.trim() });
        if (done === null) return;
        at.onRun(done.run);
        onTouched(false);
        onDecided(done.row);
    }
    return (
        <form
            className="space-y-default"
            id="ageing-decision-form"
            noValidate
            onSubmit={(e) => {
                e.preventDefault();
                void save();
            }}
        >
            <FormField label={t('decide.whatIsIt', { amount: all })} required error={errorAt('code', tCount('results.chooseOne'))}>
                <RadioGroup id="ageing-decision-code" aria-label={t('lines.decision')} value={code ?? ''} onValueChange={(next) => (touch(), setCode(next as AgeingDecisionCode))} className="gap-0">
                    {AGEING_DECISION_CODES.map((one) => (
                        <label key={one} htmlFor={`ageing-decision-${one}`} className="flex min-h-11 cursor-pointer items-center gap-compact text-sm text-content-default">
                            <RadioGroupItem value={one} id={`ageing-decision-${one}`} />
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
                                { value: 'ALL', label: t('decide.all', { amount: all }) },
                                { value: 'PART', label: t('decide.part') },
                            ]}
                            selected={part ? 'PART' : 'ALL'}
                            selectAction={(next) => (touch(), setPart(next === 'PART'))}
                        />
                    </FormField>
                    {part && (
                        <FormField label={t('decide.inAmount', { currency: currency ?? '' })} required error={errorAt('explained', t('refused.EXPLAINED_NEEDED'))}>
                            <Input id="ageing-decision-explained" inputMode="decimal" autoComplete="off" value={explained} onChange={(e) => (touch(), setExplained(e.target.value))} />
                        </FormField>
                    )}
                </>
            )}
            <FormField label={tCount('results.how')} description={t('decide.noteHint')} required error={errorAt('note', tCount('results.noteNeeded'))}>
                <Textarea id="ageing-decision-note" rows={3} maxLength={DECISION_NOTE_MAX} value={note} onChange={(e) => (touch(), setNote(e.target.value))} />
            </FormField>
            {error && !changed && !(refusedAt && (refusedAt !== 'explained' || part)) && (
                <InlineNotice variant="error" id="ageing-decision-error">
                    {error.text}
                </InlineNotice>
            )}
            {changed && (
                <InlineNotice variant="warning" id="ageing-decision-changed">
                    <div className="space-y-tight">
                        {ended !== null ? (
                            <p>
                                {ended} {t('decide.typedStays')}
                            </p>
                        ) : (
                            <>
                                <p>{t('decide.decidedWhile', { name: theirs!.by.name ?? tData('someone'), decision: t(`decision.${theirs!.code}`) })}</p>
                                <p className="whitespace-pre-line wrap-anywhere">{theirs!.note}</p>
                                <Button variant="secondary" size="sm" onClick={() => (clear(), setRead(row.decisions.length))} id="ageing-decision-read">
                                    {tCount('results.decideAllTheSame')}
                                </Button>
                            </>
                        )}
                    </div>
                </InlineNotice>
            )}
            <Button type="submit" variant="primary" loading={busy} disabled={busy || changed} id="ageing-decision-save">
                {tCount('results.decide')}
            </Button>
        </form>
    );
}

export function AgeingItemSheet({ open, listed, at, onDecided, onClose }: { open: OpenAgeingItem; listed: AgeingResultRow | undefined; at: AgeingAt; onDecided: (row: AgeingResultRow) => void; onClose: () => void }) {
    const words = useAgeingWords();
    const { t, tCount, tData, moment, cents, pieces } = words;
    const { run } = at;
    // An item opened from the address, not yet among those read beside it.
    const alone = useTenantSWR<{ rows: AgeingResultRow[] }>(listed ? null : itemsOfPath(run.id, open.outcome, 'ALL', String(open.rank - 1)), { keepPreviousData: false });
    const row = listed ?? alone.data?.rows.find((one) => one.rank === open.rank);
    const [touched, setTouched] = useState(false);
    const [leaving, setLeaving] = useState(false);
    const name = row ? (row.name ?? row.code) : t('title');
    const last = row?.decisions.at(-1);
    return (
        <Sheet open onOpenChange={(next) => !next && (touched ? setLeaving(true) : onClose())} size="lg" title={name}>
            <Sheet.Header title={name} description={row?.name ? row.code : undefined} />
            <Sheet.Body tabIndex={0} role="region" aria-label={name}>
                {!row && !alone.error && <Skeleton className="h-48" />}
                {!row && alone.error && <p className="text-sm text-content-error">{t('item.gone')}</p>}
                {row && (
                    <div className="space-y-section" id="ageing-item">
                        <dl className="grid grid-cols-2 gap-default text-sm">
                            <div>
                                <dt className="text-content-muted">{t('lines.quantity')}</dt>
                                <dd className="tabular-nums text-content-emphasis">{row.quantity ? pieces(row.quantity, row.unit) : '—'}</dd>
                            </div>
                            <div>
                                <dt className="text-content-muted">{t('lines.value')}</dt>
                                <dd className="tabular-nums text-content-emphasis">{row.value ? cents(row.value, run.list.currency) : '—'}</dd>
                            </div>
                            <div>
                                <dt className="text-content-muted">{t('item.group')}</dt>
                                <dd className="text-content-default wrap-anywhere">{words.group(row.group)}</dd>
                            </div>
                            <div>
                                <dt className="text-content-muted">{t('item.outcome')}</dt>
                                <dd className="text-content-default">{t(`outcome.${row.outcome}`)}</dd>
                            </div>
                        </dl>
                        <div className="space-y-1 text-sm text-content-default" id="ageing-item-age">
                            {row.whyNot && <p className="text-content-emphasis">{t('item.notTested', { why: t(`why.${row.whyNot}`) })}</p>}
                            {ageSaid(row, run, words).map((one) => (
                                <p key={one}>{one}</p>
                            ))}
                            {run.parameters.source.from === 'MOVEMENTS' && <p className="text-xs text-content-muted">{t('item.fifo')}</p>}
                        </div>
                        {row.signs.length > 0 && (
                            <ul className="space-y-1 text-sm text-content-warning">
                                {row.signs.map((sign) => (
                                    <li key={sign}>{t(`sign.${sign}`)}</li>
                                ))}
                            </ul>
                        )}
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
                                                {one.code !== 'ERROR' && `: ${t('decide.explained', { explained: cents(one.explained, run.list.currency), all: cents(one.about, run.list.currency) })}`}
                                            </p>
                                            {one === last && row.left && row.left !== '0' && <p className="text-content-emphasis">{t('decide.left', { amount: cents(row.left, run.list.currency) })}</p>}
                                            <p className="whitespace-pre-line text-content-default wrap-anywhere">{one.note}</p>
                                            <p className="text-xs text-content-muted">{tCount('conclusion.by', { name: one.by.name ?? tData('someone'), at: moment(one.at) })}</p>
                                        </ShadedRow>
                                    ))}
                            </div>
                        )}
                        {row.about !== null && (row.canDecide || touched) && (
                            <div className="space-y-default">
                                <Heading level={3} className="text-sm">
                                    {t('item.decide')}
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
                title={t('item.leaveTitle')}
                description={t('item.leaveText')}
                confirmLabel={t('item.leaveConfirm')}
                cancelLabel={tCount('enter.cancel')}
                onConfirm={() => {
                    setLeaving(false);
                    onClose();
                }}
            />
        </Sheet>
    );
}
