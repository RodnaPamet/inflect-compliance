'use client';

/**
 * The places of a count (Infleqt Audit 7b): the last documents read there, who counted
 * and who stood by, and the eight questions of the memo. Each save is a new record of
 * the place, and the one before it stays.
 */
import { useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { Heading } from '@/components/ui/typography';
import type { CountSheetView, PlaceView } from '@/app-layer/usecases/audit-inventory-counting';
import type { CountView } from '@/app-layer/usecases/audit-inventory-counts';
import { apiPost } from '@/lib/api-client';
import { COUNT_MOMENTS, MEMO_ANSWERS, MEMO_NOTE_MAX, PLACE_NAMES_MAX, PLACE_NOTE_MAX, PLACE_TEXT_MAX, readMemo, type CountMoment, type MemoAnswer, type MemoLine } from '@/lib/audit-inventory/count';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useUnsavedChangesWarning, useUnsavedNavigationGuard } from '@/lib/hooks/use-unsaved-changes-warning';
import { extractMutationError } from '@/lib/mutations';
import { useTenantApiUrl, useTenantContext } from '@/lib/tenant-context-provider';

import { refusedBecause } from '../../../datasets/_components/dataset-ui';

import { ANSWER_MS, countPath, sheetPath, useCountWords } from '../_components/count-ui';
import { PrintSheet } from '../_components/PrintSheet';

const TEXTS = ['lastReceiptNo', 'lastIssueNo', 'countedByNames', 'attendedByNames', 'notBookedYet'] as const;
type Texts = Record<(typeof TEXTS)[number], string>;
const MAX = { lastReceiptNo: PLACE_TEXT_MAX, lastIssueNo: PLACE_TEXT_MAX, countedByNames: PLACE_NAMES_MAX, attendedByNames: PLACE_NAMES_MAX, notBookedYet: PLACE_NOTE_MAX } as const;

/** What was typed on top of a newer record: whatever this person left as it was is the newer one's. */
function onTopOf(newest: PlaceView, texts: Texts, memo: readonly MemoLine[], began: PlaceView | undefined): { texts: Texts; memo: MemoLine[] } {
    const saysTheSame = (one: MemoLine | undefined, other: MemoLine) => (one?.answer ?? null) === other.answer && (one?.note ?? '') === (other.note ?? '');
    return {
        texts: Object.fromEntries(TEXTS.map((field) => [field, texts[field] === (began?.[field] ?? '') ? (newest[field] ?? '') : texts[field]])) as Texts,
        memo: memo.map((line, i) => (saysTheSame(began?.memo[i], line) ? newest.memo[i]! : line)),
    };
}

function PlaceForm({ count, place, record, readAgain, onSaved, onClose }: { count: CountView; place: string; record: PlaceView | undefined; /** The newest record of the place now. */ readAgain: () => Promise<PlaceView | undefined>; onSaved: () => void; onClose: () => void }) {
    const words = useCountWords();
    const { t } = words;
    const apiUrl = useTenantApiUrl();
    const { userId } = useTenantContext();
    const [texts, setTexts] = useState(() => Object.fromEntries(TEXTS.map((field) => [field, record?.[field] ?? ''])) as Texts);
    const [memo, setMemo] = useState<MemoLine[]>(() => record?.memo ?? readMemo(null));
    /** The record this form stands on: one that somebody else wrote meanwhile is not replaced unseen. */
    const [base, setBase] = useState(record);
    /** That one, until this person has said what to do. */
    const [newer, setNewer] = useState<PlaceView | null>(null);
    const [otherDay, setOtherDay] = useState(false);
    const [countedOn, setCountedOn] = useState(record?.dayCorrected?.countedOn ?? count.countedOn);
    const [countMoment, setCountMoment] = useState<CountMoment>(record?.dayCorrected?.countMoment ?? count.countMoment);
    const [touched, setTouched] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const sent = useRef<{ body: string; key: string } | null>(null);
    useUnsavedChangesWarning(touched && !saving);
    useUnsavedNavigationGuard(touched && !saving, t('enter.leaveConfirm'));
    const id = (name: string) => `count-place-${name}`;
    const answer = (question: MemoLine['question'], part: Partial<MemoLine>) => {
        setTouched(true);
        setMemo((lines) => lines.map((line) => (line.question === question ? { ...line, ...part } : line)));
    };

    async function save(from: { base: PlaceView | undefined; texts: Texts; memo: readonly MemoLine[] } = { base, texts, memo }): Promise<void> {
        const asked = {
            place,
            after: from.base?.number ?? 0,
            correctDay: otherDay ? { countedOn, countMoment } : null,
            ...Object.fromEntries(TEXTS.map((field) => [field, from.texts[field].trim() || null])),
            memo: from.memo.map(({ question, answer: given, note }) => ({ question, answer: given, note: note?.trim() || null })),
        };
        const body = JSON.stringify(asked);
        if (sent.current?.body !== body) sent.current = { body, key: crypto.randomUUID() };
        setSaving(true);
        setError(null);
        try {
            await apiPost<PlaceView>(apiUrl(`${countPath(count.id)}/places`), { ...asked, commandKey: sent.current.key }, undefined, { signal: AbortSignal.timeout(ANSWER_MS) });
            onSaved();
        } catch (err) {
            if (refusedBecause(err)?.reason === 'COUNT_CHANGED') {
                const newest = await readAgain().catch(() => undefined);
                if (newest && newest.number > asked.after) {
                    const next = { base: newest, ...onTopOf(newest, from.texts, from.memo, from.base) };
                    setTexts(next.texts);
                    setMemo(next.memo);
                    setBase(newest);
                    // Their own, of which the answer was lost: there is nobody to ask about.
                    if (newest.recordedBy.id === userId) return save(next);
                    setNewer(newest);
                    setSaving(false);
                    return;
                }
            }
            setError(refusedBecause(err) ? words.refusal(err) : t('place.notSaved'));
            setSaving(false);
        }
    }
    return (
        <form
            className="space-y-default"
            id="count-place-form"
            noValidate
            onSubmit={(e) => {
                e.preventDefault();
                void save();
            }}
        >
            <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                {TEXTS.map((field) => (
                    <FormField key={field} label={t(`place.${field}`)} description={t(`place.hint.${field}`)} className={field === 'notBookedYet' ? 'md:col-span-2' : undefined}>
                        {field === 'notBookedYet' ? (
                            <Textarea id={id(field)} rows={2} maxLength={MAX[field]} value={texts[field]} onChange={(e) => (setTouched(true), setTexts((now) => ({ ...now, [field]: e.target.value })))} />
                        ) : (
                            <Input id={id(field)} maxLength={MAX[field]} autoComplete="off" value={texts[field]} onChange={(e) => (setTouched(true), setTexts((now) => ({ ...now, [field]: e.target.value })))} />
                        )}
                    </FormField>
                ))}
            </div>
            <div className="space-y-default">
                <Heading level={3}>{t('memo.title')}</Heading>
                {memo.map(({ question, answer: given, note }, i) => (
                    <div key={question} className="space-y-tight">
                        <FormField label={`${i + 1}. ${t(`memo.question.${question}`)}`}>
                            <ToggleGroup
                                size="sm"
                                ariaLabel={t(`memo.question.${question}`)}
                                options={[{ value: 'NONE', label: t('memo.none') }, ...MEMO_ANSWERS.map((one) => ({ value: one, label: t(`memo.answer.${one}`) }))]}
                                selected={given ?? 'NONE'}
                                selectAction={(next) => answer(question, { answer: MEMO_ANSWERS.find((one) => one === next) ?? null })}
                            />
                        </FormField>
                        {(given !== null || note !== null) && (
                            <FormField label={t('enter.note')}>
                                <Input id={id(`note-${question}`)} maxLength={MEMO_NOTE_MAX} autoComplete="off" value={note ?? ''} onChange={(e) => answer(question, { note: e.target.value })} />
                            </FormField>
                        )}
                    </div>
                ))}
            </div>
            <div className="space-y-default">
                <label className="flex min-h-11 cursor-pointer items-center gap-compact text-sm text-content-default">
                    <Checkbox id={id('other-day')} checked={otherDay} onCheckedChange={(on) => (setTouched(true), setOtherDay(on === true))} />
                    {t('place.otherDay')}
                </label>
                {otherDay && (
                    <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                        <FormField label={t('form.day')} description={t('place.otherDayHint')} required>
                            <DatePicker id={id('day')} value={parseYMD(countedOn)} disabledDays={{ after: new Date() }} onChange={(next) => next && setCountedOn(toYMD(next)!)} />
                        </FormField>
                        <FormField label={t('form.moment')}>
                            <ToggleGroup size="sm" ariaLabel={t('form.moment')} options={COUNT_MOMENTS.map((one) => ({ value: one, label: t(`momentShort.${one}`) }))} selected={countMoment} selectAction={(next) => setCountMoment(next === 'START_OF_DAY' ? 'START_OF_DAY' : 'END_OF_DAY')} />
                        </FormField>
                    </div>
                )}
            </div>
            {error && (
                <InlineNotice variant="error" id="count-place-error">
                    {error}
                </InlineNotice>
            )}
            {newer && (
                <InlineNotice variant="warning" id="count-place-newer">
                    <div className="space-y-tight">
                        <p>{t('place.newer', { name: newer.recordedBy.name ?? words.tData('someone'), at: words.moment(newer.recordedAt) })}</p>
                        <Recorded record={newer} />
                    </div>
                </InlineNotice>
            )}
            <div className="flex flex-wrap gap-tight">
                <Button type="submit" variant="secondary" loading={saving} disabled={saving} id="count-place-save">
                    {t(newer ? 'place.saveMine' : 'place.save')}
                </Button>
                <Button variant="ghost" onClick={onClose}>
                    {t('enter.cancel')}
                </Button>
            </div>
        </form>
    );
}

/** What is recorded of a place, as it was written. */
function Recorded({ record }: { record: PlaceView }) {
    const words = useCountWords();
    const { t, moment } = words;
    const facts = TEXTS.flatMap((field) => (record[field] ? [[t(`place.${field}`), record[field]] as const] : []));
    const answered = record.memo.filter(({ answer, note }) => answer !== null || note !== null);
    const said: Record<MemoAnswer, string> = { YES: t('memo.answer.YES'), NO: t('memo.answer.NO'), DOES_NOT_APPLY: t('memo.answer.DOES_NOT_APPLY') };
    return (
        <div className="space-y-tight text-sm">
            {(facts.length > 0 || record.dayCorrected) && (
                <dl className="grid grid-cols-1 gap-tight sm:grid-cols-2">
                    {facts.map(([label, value]) => (
                        <div key={label} className="min-w-0">
                            <dt className="text-xs text-content-muted">{label}</dt>
                            <dd className="whitespace-pre-line text-content-default wrap-anywhere">{value}</dd>
                        </div>
                    ))}
                    {record.dayCorrected && (
                        <div className="min-w-0">
                            <dt className="text-xs text-content-muted">{t('place.dayCorrected')}</dt>
                            <dd className="text-content-default">
                                {words.dayAnd(record.dayCorrected)} ({t('place.before', { at: moment(record.dayCorrected.at) })})
                            </dd>
                        </div>
                    )}
                </dl>
            )}
            {answered.length > 0 && (
                <ul className="space-y-1">
                    {answered.map(({ question, answer, note }) => (
                        <li key={question} className="wrap-anywhere">
                            <span className="text-content-muted">{t(`memo.question.${question}`)}</span> <span className="text-content-default">{[answer && said[answer], note].filter(Boolean).join(', ')}</span>
                        </li>
                    ))}
                </ul>
            )}
            <p className="text-xs text-content-muted">{t('place.recordedBy', { name: record.recordedBy.name ?? words.tData('someone'), at: moment(record.recordedAt) })}</p>
        </div>
    );
}

export function PlacesPanel({ count }: { count: CountView }) {
    const words = useCountWords();
    const { t, tData } = words;
    // The records of the places are on the blind sheet, which the phone reads too.
    const { data, error, mutate } = useTenantSWR<CountSheetView>(sheetPath(count.id), { keepPreviousData: false });
    const [open, setOpen] = useState<string | null>(null);
    if (error && !data) {
        return (
            <InlineNotice variant="error" id="count-places-failed">
                {extractMutationError(error, tData('loadFailed'))}
            </InlineNotice>
        );
    }
    if (!data) return <Skeleton className="h-48" />;
    const places = ['', ...data.places.filter(Boolean)];
    return (
        <div className="space-y-default">
            <p className="text-sm text-content-muted">{t('place.description')}</p>
            {count.can.print && (
                <div className="flex flex-wrap gap-tight">
                    <PrintSheet countId={count.id} empty id="count-print-empty" />
                </div>
            )}
            <ul className="space-y-compact" id="count-places-list">
                {places.map((place) => {
                    const record = data.placeRecords.find((one) => one.place === place);
                    return (
                        <ShadedRow as="li" key={place} className="space-y-compact" data-testid="count-place">
                            <div className="flex flex-wrap items-start justify-between gap-tight">
                                <Heading level={3} className="min-w-0 wrap-anywhere">
                                    {place || t(places.length > 1 ? 'place.whole' : 'place.wholeOnly')}
                                </Heading>
                                {open !== place && (
                                    <div className="flex flex-wrap gap-tight">
                                        {count.can.print && place !== '' && <PrintSheet countId={count.id} place={place} id={`count-print-${places.indexOf(place)}`} />}
                                        {count.can.count && (
                                            <Button variant="secondary" size="sm" onClick={() => setOpen(place)} disabled={open !== null}>
                                                {t(record ? 'place.change' : 'place.fill')}
                                            </Button>
                                        )}
                                    </div>
                                )}
                            </div>
                            {open === place ? (
                                <PlaceForm
                                    count={count}
                                    place={place}
                                    record={record}
                                    readAgain={async () => (await mutate())?.placeRecords.find((one) => one.place === place)}
                                    onSaved={() => {
                                        setOpen(null);
                                        void mutate();
                                    }}
                                    onClose={() => setOpen(null)}
                                />
                            ) : record ? (
                                <Recorded record={record} />
                            ) : (
                                <p className="text-sm text-content-muted">{t('place.nothing')}</p>
                            )}
                        </ShadedRow>
                    );
                })}
            </ul>
        </div>
    );
}
