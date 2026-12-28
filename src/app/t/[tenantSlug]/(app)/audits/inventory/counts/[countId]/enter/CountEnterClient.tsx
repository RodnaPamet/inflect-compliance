'use client';

/**
 * COUNTING IN THE STORE (Infleqt Audit 7b): a card for each line, by place and then by
 * code, with one large number. It works while the signal comes and goes: what is typed
 * is on the phone before it is sent. The same page types numbers from a signed sheet,
 * with one day for all of them.
 *
 * It is blind. It reads the sheet of the count, which has nothing of the book in it and
 * nothing that anybody else counted.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { PackagePlus } from 'lucide-react';

import { PageHeader } from '@/components/layout/PageHeader';
import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { Combobox } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { EmptyState } from '@/components/ui/empty-state';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { TextLink } from '@/components/ui/text-link';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { Heading } from '@/components/ui/typography';
import type { CountSheetView, SheetLine } from '@/app-layer/usecases/audit-inventory-counting';
import { EMPTY_DRAFT, draftOf, enter, mark, problemOf, stateWith, type DraftProblem, type EntryDraft } from '@/lib/audit-inventory/entry-draft';
import { discardWaiting, knownWith, type KnownLine, type WaitingNumber, type WaitingWords } from '@/lib/audit-inventory/waiting-numbers';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useUnsavedChangesWarning, useUnsavedNavigationGuard } from '@/lib/hooks/use-unsaved-changes-warning';
import { extractMutationError } from '@/lib/mutations';

import { wholeChoice } from '../../../../datasets/_components/dataset-ui';
import { keepInAddress } from '../../../_components/inventory-ui';
import { countHref, sheetPath, todayHere, useCountCrumbs, useCountWords } from '../../_components/count-ui';
import { useWaiting, type Kept } from '../../_components/use-waiting';
import { WaitingNotice } from '../../_components/WaitingNotice';
import { FoundHere } from './FoundHere';
import { LineCard } from './LineCard';

/** As many cards as a phone draws at once without a pause. */
const SHOWN_AT_ONCE = 50;
/** What others counted meanwhile. */
const LOOK_AGAIN_MS = 120_000;
type Show = 'TO_COUNT' | 'DONE' | 'ALL';
const NONE: readonly Kept[] = [];
interface Acts {
    save: (line: SheetLine) => boolean;
    setMark: (line: SheetLine, kind: 'ASKED_AGAIN' | 'WITHDRAWN') => void;
    takeBack: (line: SheetLine, one: WaitingNumber, its: WaitingWords | null) => void;
    knownNow: (lineId: string) => KnownLine;
}

/** The day the address names, so a page that was thrown away opens with the day it had. */
function dayInAddress(): string | null {
    if (typeof window === 'undefined') return null;
    const day = new URLSearchParams(window.location.search).get('day');
    return day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
}

export function CountEnterClient({ tenantSlug, countId, fromPaper }: { tenantSlug: string; countId: string; fromPaper: boolean }) {
    const words = useCountWords();
    const { t, tData, number, day } = words;
    const { data, error, mutate } = useTenantSWR<CountSheetView>(sheetPath(countId), { keepPreviousData: false, refreshInterval: LOOK_AGAIN_MS });
    const onLine = useCallback(
        (line: SheetLine | null) => {
            if (line === null) void mutate();
            else void mutate((now) => now && { ...now, lines: now.lines.some(({ id }) => id === line.id) ? now.lines.map((one) => (one.id === line.id ? line : one)) : [...now.lines, line] }, { revalidate: false });
        },
        [mutate],
    );
    const waiting = useWaiting(countId, onLine);
    const { kept, keep, scope } = waiting;
    const crumbs = useCountCrumbs(tenantSlug, data?.audit);

    const [show, setShow] = useState<Show>('TO_COUNT');
    const [place, setPlace] = useState<string | null>(null);
    const [search, setSearch] = useState('');
    const [shown, setShown] = useState(SHOWN_AT_ONCE);
    const showMore = () => setShown((now) => now + SHOWN_AT_ONCE);
    const [drafts, setDrafts] = useState<Readonly<Record<string, EntryDraft>>>({});
    const [problems, setProblems] = useState<Readonly<Record<string, DraftProblem>>>({});
    /** Counted in this visit: they stay where they were until another view is chosen, so nothing jumps away under the thumb. */
    const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
    const [chosenDay, setChosenDay] = useState<string | null>(null);
    const [choosingDay, setChoosingDay] = useState(false);
    const [adding, setAdding] = useState(false);
    const [said, setSaid] = useState('');
    /** What this person knew of a line when they began to type: a part that somebody saves meanwhile is asked about, and never passed over. */
    const knew = useRef(new Map<string, KnownLine>());
    const fields = useRef(new Map<string, HTMLInputElement>());
    const searchField = useRef<HTMLInputElement>(null);
    const acts = useRef<Acts | null>(null);
    const [today, setToday] = useState<string | null>(null);
    useEffect(() => {
        // Both are this browser's own, so they are read after the server's page is there.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setChosenDay(dayInAddress());
        setToday(todayHere());
    }, []);

    const countedOn = chosenDay ?? data?.count.countedOn ?? '';
    const chooseDay = (next: string) => {
        setChosenDay(next);
        setChoosingDay(false);
        keepInAddress({ day: next });
    };

    const keptOf = useMemo(() => {
        const of = new Map<string, Kept[]>();
        for (const one of kept) of.set(one.number.lineId, [...(of.get(one.number.lineId) ?? []), one]);
        return of;
    }, [kept]);
    const lines = useMemo(
        () =>
            (data?.lines ?? []).map((line) => {
                const its = keptOf.get(line.id) ?? NONE;
                return { line, kept: its, state: stateWith(line.state, its.map((one) => one.number)), stopped: its.some((one) => one.number.refused !== null || one.words === null) };
            }),
        [data, keptOf],
    );
    const toCount = lines.filter(({ state }) => state === 'TO_COUNT').length;

    const typed = search.trim().toLowerCase();
    const visible = useMemo(() => {
        const here = lines.filter(({ line }) => place === null || line.place === place);
        if (typed !== '') {
            // A barcode is one whole code, and may be the beginning of another.
            const exact = here.filter(({ line }) => line.code?.toLowerCase() === typed);
            return exact.length > 0 ? exact : here.filter(({ line }) => `${line.code ?? ''}\n${line.name ?? ''}`.toLowerCase().includes(typed));
        }
        const inView = here.filter(({ line, state, stopped }) => show === 'ALL' || stopped || touched.has(line.id) || Object.hasOwn(drafts, line.id) || (show === 'TO_COUNT') === (state === 'TO_COUNT'));
        // What was not accepted waits for an answer, so it is first.
        return [...inView.filter(({ stopped }) => stopped), ...inView.filter(({ stopped }) => !stopped)];
    }, [lines, place, typed, show, touched, drafts]);

    const look = (change: () => void) => {
        change();
        setShown(SHOWN_AT_ONCE);
        setTouched(new Set());
    };
    const setDraft = useCallback((lineId: string, draft: EntryDraft | null) => {
        if (draft === null) knew.current.delete(lineId);
        else if (!knew.current.has(lineId)) knew.current.set(lineId, acts.current!.knownNow(lineId));
        setDrafts(({ [lineId]: _, ...others }) => (draft === null ? others : { ...others, [lineId]: draft }));
        setProblems(({ [lineId]: _, ...others }) => others);
    }, []);

    const where = () => ({ countedOn, countedAt: fromPaper ? null : new Date().toISOString(), fromPaper, commandKey: crypto.randomUUID(), typedAt: Date.now() });
    const ahead = (lineId: string) => (keptOf.get(lineId) ?? NONE).map((one) => one.number);
    const knownNow = (lineId: string) => knownWith(data?.lines.find(({ id }) => id === lineId) ?? { round: 1, parts: 0 }, ahead(lineId));

    function save(line: SheetLine): boolean {
        const draft = drafts[line.id] ?? EMPTY_DRAFT;
        const problem = problemOf(draft);
        if (problem) {
            setProblems((now) => ({ ...now, [line.id]: problem }));
            if (problem.field === 'typed') fields.current.get(line.id)?.focus();
            return false;
        }
        const entered = enter(draft, { id: line.id, ...(knew.current.get(line.id) ?? knownNow(line.id)) }, [], where());
        keep(entered.number, entered.words);
        setDraft(line.id, null);
        setTouched((now) => new Set(now).add(line.id));
        setSaid(t('enter.said', { name: line.name ?? line.code ?? '' }));
        // On to the next: back to the reader's box, or to the next number on the page.
        if (typed !== '') {
            setSearch('');
            searchField.current?.focus();
        } else {
            const order = visible.map(({ line: { id } }) => id);
            const next = order.slice(order.indexOf(line.id) + 1).find((id) => fields.current.has(id));
            if (next) fields.current.get(next)!.focus();
        }
        return true;
    }
    function setMark(line: SheetLine, kind: 'ASKED_AGAIN' | 'WITHDRAWN') {
        keep(mark(kind, line, ahead(line.id), where()).number);
        setTouched((now) => new Set(now).add(line.id));
    }
    function takeBack(line: SheetLine, one: WaitingNumber, its: WaitingWords | null) {
        const later = ahead(line.id);
        knew.current.set(line.id, knownWith({ round: one.round, parts: one.knownParts }, later.slice(later.findIndex(({ commandKey }) => commandKey === one.commandKey) + 1)));
        setDraft(line.id, draftOf(one, its));
        discardWaiting(scope, one);
    }

    // The same functions for as long as the page is open, so a number that is typed draws its own card again and no other.
    useEffect(() => {
        acts.current = { save, setMark, takeBack, knownNow };
    });
    const onSave = useCallback((line: SheetLine) => acts.current!.save(line), []);
    const onMark = useCallback((line: SheetLine, kind: 'ASKED_AGAIN' | 'WITHDRAWN') => acts.current!.setMark(line, kind), []);
    const onTakeBack = useCallback((line: SheetLine, one: WaitingNumber, its: WaitingWords | null) => acts.current!.takeBack(line, one, its), []);
    const onField = useCallback((lineId: string, field: HTMLInputElement | null) => {
        if (field) fields.current.set(lineId, field);
        else fields.current.delete(lineId);
    }, []);

    const unsaved = Object.keys(drafts).length > 0;
    useUnsavedChangesWarning(unsaved);
    useUnsavedNavigationGuard(unsaved, t('enter.leaveConfirm'));

    const failed = error && !data;
    const mayCount = data?.can.count === true;
    const placeOptions = (data?.places ?? []).map((one) => ({ value: `=${one}`, label: words.place(one) }));
    const chosenPlace = placeOptions.find(({ value }) => value === `=${place}`) ?? null;
    const corrected = place === null ? null : data?.placeRecords.find((record) => record.place === place)?.dayCorrected;

    return (
        <div className="space-y-default" id="count-enter-page">
            <PageHeader
                back={{ smart: true }}
                breadcrumbs={[...crumbs, { label: data ? words.name(data.count) : t('title'), href: countHref(tenantSlug, countId) }, { label: t(fromPaper ? 'enter.paperCrumb' : 'enter.crumb') }]}
                title={<span className="wrap-anywhere">{data ? words.name(data.count) : t('title')}</span>}
                titleOnPhone
                description={t(fromPaper ? 'enter.paperDescription' : 'enter.description')}
                actions={
                    data && (
                        <Link href={countHref(tenantSlug, countId, 'places')} className={buttonVariants({ variant: 'secondary', size: 'sm' })} id="count-to-places">
                            {t('enter.toPlaces')}
                        </Link>
                    )
                }
            />
            <p className="sr-only" role="status" id="count-said">
                {said}
            </p>
            <WaitingNotice waiting={waiting} />
            {failed && (
                <InlineNotice variant="error" id="count-enter-failed">
                    {extractMutationError(error, tData('loadFailed'))}
                </InlineNotice>
            )}
            {!data && !failed && <Skeleton className="h-64" />}
            {data && !mayCount && (
                <InlineNotice variant="info" id="count-enter-closed">
                    {t(data.count.setAside ? 'refused.COUNT_SET_ASIDE' : data.closed ? 'refused.AUDIT_CLOSED' : 'enter.mayNot')}
                </InlineNotice>
            )}
            {data && (
                <>
                    {mayCount && (
                        <div className="space-y-tight" id="count-day-line">
                            {fromPaper || choosingDay ? (
                                <FormField label={t(fromPaper ? 'enter.paperDay' : 'enter.day')} description={fromPaper ? t('enter.paperDayHint') : undefined} className="max-w-xs">
                                    <DatePicker id="count-enter-day" value={parseYMD(countedOn)} onChange={(next) => next && chooseDay(toYMD(next)!)} />
                                </FormField>
                            ) : (
                                <div className="flex flex-wrap items-center gap-tight text-sm text-content-default">
                                    <span>{t('enter.dayLine', { day: day(countedOn) })}</span>
                                    <Button variant="ghost" size="sm" onClick={() => setChoosingDay(true)} id="count-change-day">
                                        {t('enter.changeDay')}
                                    </Button>
                                </div>
                            )}
                            {!fromPaper && today !== null && countedOn !== today && (
                                <InlineNotice variant="warning" id="count-not-today">
                                    <div className="flex flex-wrap items-center gap-tight">
                                        <span>{t('enter.notToday', { today: day(today) })}</span>
                                        <Button variant="secondary" size="sm" onClick={() => chooseDay(today)} id="count-use-today">
                                            {t('enter.useToday')}
                                        </Button>
                                    </div>
                                </InlineNotice>
                            )}
                            {corrected && corrected.countedOn !== countedOn && <p className="text-sm text-content-muted">{t('enter.dayCorrected', { day: day(corrected.countedOn) })}</p>}
                        </div>
                    )}
                    <div className="grid grid-cols-1 gap-compact md:grid-cols-2">
                        {placeOptions.length > 1 && (
                            <FormField label={words.field('warehouse')}>
                                <Combobox
                                    id="count-place"
                                    options={placeOptions}
                                    selected={chosenPlace}
                                    setSelected={(option) => look(() => setPlace(option ? option.value.slice(1) : null))}
                                    placeholder={t('form.allPlaces')}
                                    matchTriggerWidth
                                    forceDropdown
                                    {...wholeChoice(words.field('warehouse'), chosenPlace?.label ?? t('form.allPlaces'))}
                                    caret
                                />
                            </FormField>
                        )}
                        <FormField label={t('enter.search')} description={t('enter.searchHint')}>
                            <Input
                                id="count-search"
                                ref={searchField}
                                type="search"
                                value={search}
                                maxLength={200}
                                autoComplete="off"
                                autoCapitalize="off"
                                onChange={(e) => look(() => setSearch(e.target.value))}
                                onKeyDown={(e) => {
                                    if (e.key !== 'Enter' || visible.length !== 1) return;
                                    e.preventDefault();
                                    const [{ line }] = visible as [(typeof visible)[number]];
                                    // Counted already: the reader's next number is another part of it.
                                    if (!fields.current.has(line.id)) document.getElementById(`count-line-${line.id}`)?.scrollIntoView({ block: 'center' });
                                    fields.current.get(line.id)?.focus();
                                }}
                            />
                        </FormField>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-tight">
                        <ToggleGroup
                            size="sm"
                            ariaLabel={t('enter.show')}
                            options={[
                                { value: 'TO_COUNT', label: t('enter.toCount', { count: number(toCount) }) },
                                { value: 'DONE', label: t('enter.done', { count: number(lines.length - toCount) }) },
                                { value: 'ALL', label: t('enter.all') },
                            ]}
                            selected={show}
                            selectAction={(next) => look(() => setShow(next === 'DONE' || next === 'ALL' ? next : 'TO_COUNT'))}
                        />
                        {mayCount && !adding && (
                            <Button variant="secondary" size="sm" icon={<PackagePlus className="size-4" aria-hidden="true" />} onClick={() => setAdding(true)} id="count-add-found">
                                {t('found.add')}
                            </Button>
                        )}
                    </div>
                    {adding && (
                        <FoundHere
                            countId={countId}
                            byPlace={data.count.byPlace}
                            places={data.places}
                            place={place ?? ''}
                            code={visible.length === 0 ? search.trim() : ''}
                            countedOn={countedOn}
                            fromPaper={fromPaper}
                            onAdded={({ line }) => {
                                onLine(line);
                                setAdding(false);
                                setTouched((now) => new Set(now).add(line.id));
                                setSearch('');
                                setSaid(t('found.said', { name: line.name ?? line.code ?? '' }));
                                document.getElementById('count-add-found')?.focus();
                            }}
                            onThere={(code) => {
                                setAdding(false);
                                look(() => setSearch(code));
                                void mutate();
                            }}
                            onClose={() => setAdding(false)}
                        />
                    )}
                    {visible.length === 0 ? (
                        <EmptyState
                            size="sm"
                            title={t(lines.length === 0 ? 'enter.noLinesTitle' : typed !== '' ? 'enter.notFoundTitle' : show === 'TO_COUNT' ? 'enter.allDoneTitle' : 'enter.nothingYetTitle')}
                            description={t(lines.length === 0 ? 'enter.emptyText' : typed !== '' ? 'enter.notFound' : show === 'TO_COUNT' ? 'enter.allDone' : 'enter.nothingYet')}
                        />
                    ) : (
                        <ul className="space-y-compact" id="count-lines">
                            {visible.slice(0, shown).map(({ line, kept: its }, i) => {
                                const isNew = data.places.length > 1 && visible[i - 1]?.line.place !== line.place;
                                const card = (
                                    <LineCard
                                        key={line.id}
                                        line={line}
                                        kept={its}
                                        draft={drafts[line.id]}
                                        problem={problems[line.id] ?? null}
                                        mayCount={mayCount}
                                        waiting={waiting}
                                        onDraft={setDraft}
                                        onSave={onSave}
                                        onMark={onMark}
                                        onTakeBack={onTakeBack}
                                        onField={onField}
                                    />
                                );
                                return isNew
                                    ? [
                                          <li key={`place-${line.id}`} className="pt-tight">
                                              <Heading level={2} className="wrap-anywhere">
                                                  {words.place(line.place)}
                                              </Heading>
                                          </li>,
                                          card,
                                      ]
                                    : card;
                            })}
                        </ul>
                    )}
                    {visible.length > shown && (
                        <Button variant="secondary" onClick={showMore} id="count-show-more">
                            {t('enter.showMore', { count: number(visible.length - shown) })}
                        </Button>
                    )}
                    <p className="text-sm text-content-muted">
                        {t('enter.blind')} <TextLink href={countHref(tenantSlug, countId)}>{t('enter.toCountPage')}</TextLink>
                    </p>
                </>
            )}
        </div>
    );
}
