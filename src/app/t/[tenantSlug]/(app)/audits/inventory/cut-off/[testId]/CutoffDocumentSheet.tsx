'use client';

/**
 * One document of a cut-off test, beside the list (Infleqt Audit 7e): what the file booked,
 * the checks so far, and the day the goods really moved, read from the paper. A document
 * from the paper is looked for by its number first; one in no line of the file is added
 * with the amount the auditor reads.
 */
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge } from '@/components/ui/status-badge';
import { Textarea } from '@/components/ui/textarea';
import type { CutoffDocumentView, CutoffTestView, RecordedCutoffCheckView } from '@/app-layer/usecases/audit-inventory-cutoff';
import { apiGet } from '@/lib/api-client';
import { CUTOFF_DOC_NO_MAX, CUTOFF_FLOWS, CUTOFF_NOTE_MAX, sideOf, type CutoffFlow } from '@/lib/audit-inventory/cutoff';
import { useUnsavedChangesWarning, useUnsavedNavigationGuard } from '@/lib/hooks/use-unsaved-changes-warning';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { useRunAct } from '../../valuation/[runId]/use-run';
import { OUTCOME_VARIANT, cutoffNumberPath, cutoffTestPath, useCutoffWords } from '../_components/cutoff-ui';

/** A document the file booked, or one from the paper with its number and way. */
export type OpenDocument = { kind: 'BOOKED'; document: CutoffDocumentView } | { kind: 'PAPER'; docNo: string; flow: CutoffFlow };

const REFUSED_AT: Record<string, 'movedOn' | 'wrongValue'> = { AMOUNT_INVALID: 'wrongValue', WRONG_VALUE_TOO_LARGE: 'wrongValue', WRONG_VALUE_NEEDS_SEVERAL: 'wrongValue' };

function CheckForm({ test, open, onRecorded, onTouched, readAgain }: { test: CutoffTestView; open: OpenDocument; onRecorded: (answer: RecordedCutoffCheckView) => void; onTouched: (touched: boolean) => void; readAgain: () => void }) {
    const words = useCutoffWords();
    const { t, tCount } = words;
    const { act, busy, error, clear } = useRunAct({ run: test, readAgain, refusal: words.refusal, path: cutoffTestPath(test.id) });
    const booked = open.kind === 'BOOKED' ? open.document : null;
    const [movedOn, setMovedOn] = useState<string | null>(null);
    const [notProduced, setNotProduced] = useState(false);
    const [several, setSeveral] = useState(false);
    const [wrongValue, setWrongValue] = useState('');
    const [note, setNote] = useState('');
    const [missing, setMissing] = useState(false);
    const touch = () => (onTouched(true), clear(), setMissing(false));

    async function save() {
        if (!notProduced && movedOn === null) return setMissing(true);
        const answer = await act<RecordedCutoffCheckView>('checks', {
            docNo: booked?.docNo ?? (open as { docNo: string }).docNo,
            flow: booked?.flow ?? (open as { flow: CutoffFlow }).flow,
            bookedOn: booked?.bookedOn ?? null,
            movedOn: notProduced ? null : movedOn,
            notProduced,
            severalDocuments: several,
            wrongValue: wrongValue.trim() || null,
            note: note.trim() || null,
            after: booked?.check?.ordinal ?? 0,
        });
        if (answer === null) return;
        onTouched(false);
        onRecorded(answer);
    }
    const field = error?.reason ? REFUSED_AT[error.reason] : undefined;
    const typesAmount = booked === null || several;
    return (
        <form
            className="space-y-default"
            id="cutoff-check-form"
            noValidate
            onSubmit={(e) => {
                e.preventDefault();
                void save();
            }}
        >
            <FormField label={t('check.movedOn')} description={t('check.movedOnHint')} required={!notProduced} error={missing ? t('refused.MOVED_ON_NEEDED') : undefined} className="max-w-xs">
                <DatePicker id="cutoff-check-moved-on" value={movedOn ? parseYMD(movedOn) : null} disabled={notProduced} onChange={(next) => (touch(), setMovedOn(next ? toYMD(next)! : null))} />
            </FormField>
            {movedOn && !notProduced && (
                <p className="text-sm text-content-muted" id="cutoff-check-side">
                    {t(`check.movedSide.${sideOf(movedOn, test.periodEndOn)}`, { day: words.day(test.periodEndOn) })}
                </p>
            )}
            <label className="flex min-h-11 cursor-pointer items-center gap-compact text-sm text-content-default">
                <Checkbox id="cutoff-check-not-produced" checked={notProduced} onCheckedChange={(on) => (touch(), setNotProduced(on === true))} />
                {t('check.notProduced')}
            </label>
            {booked && (
                <label className="flex min-h-11 cursor-pointer items-center gap-compact text-sm text-content-default">
                    <Checkbox id="cutoff-check-several" checked={several} onCheckedChange={(on) => (touch(), setSeveral(on === true))} />
                    {t('check.several')}
                </label>
            )}
            {typesAmount && (
                <FormField label={t(booked ? 'check.wrongValue' : 'check.amount')} description={t(booked ? 'check.wrongValueHint' : 'check.amountHint')} error={field === 'wrongValue' ? error!.text : undefined} className="max-w-xs">
                    <Input id="cutoff-check-amount" inputMode="decimal" autoComplete="off" value={wrongValue} onChange={(e) => (touch(), setWrongValue(e.target.value))} />
                </FormField>
            )}
            <FormField label={t('check.note')} description={t('check.noteHint')}>
                <Textarea id="cutoff-check-note" rows={3} maxLength={CUTOFF_NOTE_MAX} value={note} onChange={(e) => (touch(), setNote(e.target.value))} />
            </FormField>
            {error && field === undefined && (
                <InlineNotice variant="error" id="cutoff-check-error">
                    {error.text}
                </InlineNotice>
            )}
            <Button type="submit" variant="primary" loading={busy} disabled={busy} id="cutoff-check-save">
                {booked?.check ? t('check.saveAgain') : tCount('enter.save')}
            </Button>
        </form>
    );
}

/** What the last check says, and by whom. */
function LastCheck({ document, test }: { document: CutoffDocumentView; test: CutoffTestView }) {
    const words = useCutoffWords();
    const { t, tData, moment, day } = words;
    const { check } = document;
    if (!check) return <p className="text-sm text-content-muted">{t('check.none')}</p>;
    return (
        <ShadedRow className="space-y-tight text-sm" id="cutoff-check-last">
            <StatusBadge size="sm" variant={OUTCOME_VARIANT[check.outcome]}>
                {t(`outcome.${check.outcome}`)}
            </StatusBadge>
            <p className="text-content-default">{check.movedOn ? t('check.movedOnSaid', { day: day(check.movedOn) }) : t('check.notProducedSaid')}</p>
            {check.isError && <p className="text-content-emphasis">{t('check.correction', { amount: words.correction(check.correction, test.currency) })}</p>}
            {check.note && <p className="whitespace-pre-line text-content-default wrap-anywhere">{check.note}</p>}
            <p className="text-xs text-content-muted">{t('check.by', { name: check.recordedBy.name ?? tData('someone'), at: moment(check.recordedAt), count: document.checks })}</p>
        </ShadedRow>
    );
}

/** Looking for a document of the paper by its number: in the file, or nowhere. */
function FindOnPaper({ test, onFound }: { test: CutoffTestView; onFound: (open: OpenDocument) => void }) {
    const words = useCutoffWords();
    const { t, day } = words;
    const apiUrl = useTenantApiUrl();
    const [docNo, setDocNo] = useState('');
    const [flow, setFlow] = useState<CutoffFlow>('IN');
    const [busy, setBusy] = useState(false);
    const [found, setFound] = useState<{ docNo: string; flow: CutoffFlow; documents: CutoffDocumentView[] } | null>(null);
    const [error, setError] = useState<string | null>(null);
    async function look() {
        const number = docNo.trim();
        if (number === '') return setError(t('refused.DOC_NO_NEEDED'));
        setBusy(true);
        setError(null);
        try {
            const { documents } = await apiGet<{ documents: CutoffDocumentView[] }>(apiUrl(cutoffNumberPath(test.id, number, flow)));
            setFound({ docNo: number, flow, documents });
        } catch (err) {
            setError(words.refusal(err));
        } finally {
            setBusy(false);
        }
    }
    return (
        <div className="space-y-default">
            <form
                className="space-y-default"
                noValidate
                onSubmit={(e) => {
                    e.preventDefault();
                    void look();
                }}
            >
                <FormField label={t('paper.docNo')} required error={error ?? undefined} className="max-w-xs">
                    <Input id="cutoff-paper-doc-no" autoComplete="off" maxLength={CUTOFF_DOC_NO_MAX} value={docNo} onChange={(e) => (setFound(null), setError(null), setDocNo(e.target.value))} />
                </FormField>
                <FormField label={t('paper.flow')}>
                    <RadioGroup id="cutoff-paper-flow" aria-label={t('paper.flow')} value={flow} onValueChange={(next) => (setFound(null), setFlow(next as CutoffFlow))} className="gap-0">
                        {CUTOFF_FLOWS.map((one) => (
                            <label key={one} htmlFor={`cutoff-paper-flow-${one}`} className="flex min-h-11 cursor-pointer items-center gap-compact text-sm text-content-default">
                                <RadioGroupItem value={one} id={`cutoff-paper-flow-${one}`} />
                                {t(`flow.${one}`)}
                            </label>
                        ))}
                    </RadioGroup>
                </FormField>
                <Button type="submit" variant="secondary" loading={busy} disabled={busy} id="cutoff-paper-look">
                    {t('paper.look')}
                </Button>
            </form>
            {found && found.documents.length > 0 && (
                <div className="space-y-tight" id="cutoff-paper-found">
                    <p className="text-sm text-content-default">{t('paper.inFile')}</p>
                    <ul className="space-y-tight">
                        {found.documents.map((one) => (
                            <ShadedRow as="li" key={one.bookedOn} className="flex flex-wrap items-center justify-between gap-tight text-sm">
                                <span>{t('paper.bookedOn', { day: day(one.bookedOn), lines: words.number(one.lines) })}</span>
                                <Button variant="ghost" size="sm" onClick={() => onFound({ kind: 'BOOKED', document: one })}>
                                    {t('paper.check')}
                                </Button>
                            </ShadedRow>
                        ))}
                    </ul>
                </div>
            )}
            {found && found.documents.length === 0 && (
                <div className="space-y-tight" id="cutoff-paper-not-found">
                    <p className="text-sm text-content-default">{t('paper.notInFile')}</p>
                    <Button variant="secondary" size="sm" onClick={() => onFound({ kind: 'PAPER', docNo: found.docNo, flow: found.flow })} id="cutoff-paper-add">
                        {t('paper.add')}
                    </Button>
                </div>
            )}
        </div>
    );
}

export function CutoffDocumentSheet({ test, open, onRecorded, onClose, readAgain }: { test: CutoffTestView; open: OpenDocument | 'FIND'; onRecorded: (answer: RecordedCutoffCheckView) => void; onClose: () => void; readAgain: () => void }) {
    const words = useCutoffWords();
    const { t, tCount, day } = words;
    const [shown, setShown] = useState(open);
    const [touched, setTouched] = useState(false);
    const [leaving, setLeaving] = useState(false);
    useUnsavedChangesWarning(touched);
    useUnsavedNavigationGuard(touched, tCount('enter.leaveConfirm'));
    const booked = shown !== 'FIND' && shown.kind === 'BOOKED' ? shown.document : null;
    const title = shown === 'FIND' ? t('paper.title') : t('document.name', { docNo: booked?.docNo ?? (shown as { docNo: string }).docNo });
    const description =
        shown === 'FIND'
            ? t('paper.text')
            : booked
              ? `${t(`flow.${booked.flow}`)}, ${t('document.booked', { day: day(booked.bookedOn), lines: words.number(booked.lines) })}, ${booked.value === null ? t('valueNotKnown') : words.cents(booked.value.replace('-', ''), test.currency)}`
              : `${t(`flow.${(shown as { flow: CutoffFlow }).flow}`)}, ${t('document.notBooked')}`;
    return (
        <Sheet open onOpenChange={(next) => !next && (touched ? setLeaving(true) : onClose())} size="lg" title={title}>
            <Sheet.Header title={title} description={description} />
            <Sheet.Body tabIndex={0} role="region" aria-label={title}>
                <div className="space-y-section">
                    {shown === 'FIND' ? (
                        <FindOnPaper test={test} onFound={setShown} />
                    ) : (
                        <>
                            {booked && <LastCheck document={booked} test={test} />}
                            {test.can.record ? (
                                <CheckForm key={booked?.check?.ordinal ?? 0} test={test} open={shown} onRecorded={onRecorded} onTouched={setTouched} readAgain={readAgain} />
                            ) : (
                                <p className="text-sm text-content-muted">{t('check.mayNot')}</p>
                            )}
                        </>
                    )}
                </div>
            </Sheet.Body>
            <ConfirmDialog
                showModal={leaving}
                setShowModal={setLeaving}
                tone="danger"
                title={t('check.leaveTitle')}
                description={t('check.leaveText')}
                confirmLabel={t('check.leaveConfirm')}
                cancelLabel={tCount('enter.cancel')}
                onConfirm={() => {
                    setLeaving(false);
                    onClose();
                }}
            />
        </Sheet>
    );
}
