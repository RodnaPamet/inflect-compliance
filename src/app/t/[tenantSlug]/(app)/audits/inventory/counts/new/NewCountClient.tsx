'use client';

/**
 * DRAW A TEST COUNT, or begin one without a list (Infleqt Audit 7b). About how many
 * lines it gives is worked out here with the server's own rules, before anything is
 * drawn. The same request goes out with the same key until something in it changes,
 * so sending it again after a lost answer draws nothing twice.
 */
import { useRef, useState, type ReactNode } from 'react';

import { PageHeader } from '@/components/layout/PageHeader';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { EmptyState } from '@/components/ui/empty-state';
import { FormField } from '@/components/ui/form-field';
import { FormSection } from '@/components/ui/form-section';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { TextLink } from '@/components/ui/text-link';
import { ToggleGroup } from '@/components/ui/toggle-group';
import type { InventoryReadinessView } from '@/app-layer/usecases/audit-inventory';
import type { CountView, CountsView, ListPlacesView } from '@/app-layer/usecases/audit-inventory-counts';
import { apiPost } from '@/lib/api-client';
import { COUNT_MOMENTS, REASON_MAX, type CountMoment } from '@/lib/audit-inventory/count';
import { toMillionths } from '@/lib/audit-datasets/kinds';
import { CERTAINTIES, COUNT_LINES_MAX, COUNT_PLACES_CHOSEN_MAX, SAMPLE_ASKED_MAX, aboutHowMany, intervalFromMisstatement, mayBeTooFewFor, ofOneList, type Certainty } from '@/lib/audit-inventory/draw';
import { readBalance, sumOf } from '@/lib/audit-inventory/ledger';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useUnsavedChangesWarning, useUnsavedNavigationGuard } from '@/lib/hooks/use-unsaved-changes-warning';
import { extractMutationError } from '@/lib/mutations';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { AuditPicker, useAuditChoice } from '../../../datasets/_components/AuditPicker';
import { refusedBecause, wholeChoice } from '../../../datasets/_components/dataset-ui';
import { readinessPath } from '../../_components/inventory-ui';
import { COUNTS_PATH, countHref, countsPath, newCountHref, placesPath, todayHere, useCountCrumbs, useCountWords } from '../_components/count-ui';

/** Too many or too few zeros: a number of lines is digits and nothing else. */
const readLines = (typed: string) => (/^\d{1,6}$/.test(typed.trim()) ? Number(typed.trim()) : null);
const linesOf = (text: string) => [...new Set(text.split('\n').map((line) => line.trim()).filter(Boolean))];

type Problem = 'name' | 'places' | 'placesTooMany' | 'tolerable' | 'asked' | 'sizeReason' | 'redrawReason' | 'list';
const FIELD: Record<Problem, string> = {
    list: 'count-list',
    name: 'count-label',
    places: 'count-places-typed', placesTooMany: 'count-places', tolerable: 'count-tolerable', asked: 'count-asked', sizeReason: 'count-size-reason', redrawReason: 'count-redraw-reason',
};

/** One of a few ways, each with what it means. */
function Ways<T extends string>({ id, label, value, ways, onChange }: { id: string; label: string; value: T; ways: ReadonlyArray<{ value: T; label: string; hint: string }>; onChange: (value: T) => void }) {
    return (
        <RadioGroup id={id} aria-label={label} value={value} onValueChange={(next) => onChange(next as T)} className="grid grid-cols-1 gap-tight md:grid-cols-2">
            {ways.map((way) => (
                <ShadedRow as="label" interactive selected={value === way.value} key={way.value} htmlFor={`${id}-${way.value}`} className="flex items-start gap-compact">
                    <RadioGroupItem value={way.value} id={`${id}-${way.value}`} className="mt-0.5" />
                    <span className="min-w-0">
                        <span className="block text-sm font-medium text-content-emphasis">{way.label}</span>
                        <span className="block text-xs text-content-muted">{way.hint}</span>
                    </span>
                </ShadedRow>
            ))}
        </RadioGroup>
    );
}

export function NewCountClient({ tenantSlug, initialAuditId, initialListId }: { tenantSlug: string; initialAuditId?: string; initialListId?: string }) {
    const words = useCountWords();
    const { t, tInventory, tData, number, money, day } = words;
    const apiUrl = useTenantApiUrl();
    const push = useGuardedPush();
    // What a list is drawn for is an audit that is still open.
    const { audits, auditId, choose, error: auditsFailed } = useAuditChoice(initialAuditId, (id) => newCountHref(tenantSlug, id), true);
    const crumbs = useCountCrumbs(tenantSlug, auditId ? { id: auditId } : undefined);
    const readiness = useTenantSWR<InventoryReadinessView>(auditId ? readinessPath(auditId) : null, { keepPreviousData: false, revalidateOnFocus: false });
    // Not read again by itself: after a lost answer the draw just made would be among them, and the same request would become another one.
    const before = useTenantSWR<CountsView>(auditId ? countsPath(auditId) : null, { keepPreviousData: false, revalidateOnFocus: false, revalidateOnReconnect: false });
    const view = readiness.data;

    const [source, setSource] = useState<'LIST' | 'NONE' | null>(null);
    const [listId, setListId] = useState(initialListId);
    const [label, setLabel] = useState('');
    const [chosen, setChosen] = useState<readonly string[]>([]);
    const [typedPlaces, setTypedPlaces] = useState('');
    const [wanted, setWanted] = useState<'VALUE' | 'RANDOM'>('VALUE');
    const [tolerable, setTolerable] = useState('');
    const [certainty, setCertainty] = useState<Certainty>(95);
    const [sizeBy, setSizeBy] = useState<'MISSTATEMENT' | 'NUMBER'>('MISSTATEMENT');
    const [asked, setAsked] = useState('');
    const [sizeReason, setSizeReason] = useState('');
    const [redrawReason, setRedrawReason] = useState('');
    const [countedOn, setCountedOn] = useState<string>(todayHere);
    const [countMoment, setCountMoment] = useState<CountMoment>('END_OF_DAY');
    const [missing, setMissing] = useState<ReadonlySet<Problem>>(new Set());
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const sent = useRef<{ body: string; key: string } | null>(null);

    const lists = view?.lists ?? [];
    const readyOf = (one: (typeof lists)[number]) => one.readiness.find(({ procedure }) => procedure === 'COUNT')!;
    const fromList = (source ?? (lists.length > 0 ? 'LIST' : 'NONE')) === 'LIST';
    const list = fromList ? (lists.find(({ id }) => id === listId) ?? lists.find((one) => readyOf(one).why === null) ?? lists[0]) : undefined;
    const ready = list && readyOf(list);
    const why = fromList ? (ready ? ready.why : (view?.withoutList[0]?.why ?? null)) : null;
    const byPlace = ready?.why === null && !ready.without.includes('NO_PLACE_COLUMN');
    const hasValue = !ready?.without.includes('STOCK_VALUE_MISSING');
    const method = hasValue ? wanted : 'RANDOM';
    const byNumber = method === 'RANDOM' || sizeBy === 'NUMBER';

    const places = useTenantSWR<ListPlacesView>(list && ready?.why === null ? placesPath(list.id) : null, { keepPreviousData: false, revalidateOnFocus: false, revalidateIfStale: false });
    const currency = list?.currency ?? null;
    const options: ComboboxOption[] | undefined = places.data?.places.map((one) => ({ value: `=${one.place}`, label: `${words.place(one.place)}, ${one.value === null ? t('form.rows', { count: one.lines }) : money(one.value, currency)}` }));
    const inChosen = places.data?.places.filter(({ place }) => chosen.includes(place)) ?? [];
    // What can be drawn, which is not the total of the list: goods below zero lower that one.
    const drawable = inChosen.length > 0 ? { units: inChosen.reduce((sum, one) => sum + one.drawable.units, 0), value: sumOf(inChosen.map((one) => one.drawable.value)) } : (places.data?.drawable ?? null);
    const drawnBefore = list?.contentHash ? ofOneList({ contentHash: list.contentHash, fileKey: list.fileKey }, before.data?.counts ?? [], (count) => count.list) : [];

    const amount = tolerable.trim() === '' ? null : readBalance(tolerable);
    const limit = amount?.ok && !amount.value.startsWith('-') && /[1-9]/.test(amount.value) ? amount.value : null;
    const lines = readLines(asked);
    const isNumber = lines !== null && lines >= 1 && lines <= SAMPLE_ASKED_MAX;

    /** What this would draw, before it is drawn. */
    function estimate(): { text: ReactNode; warns: boolean } | null {
        if (!list || ready?.why !== null || method !== 'VALUE' || limit === null || (byNumber && !isNumber)) return null;
        if (drawable === null) return places.error ? { text: t('form.estimateFailed'), warns: true } : { text: t('form.reading'), warns: false };
        const { units, value } = drawable;
        if (units === 0) return { text: t('form.nothingByValue'), warns: true };
        const said = { percent: certainty, amount: money(limit, currency) };
        if (byNumber) return mayBeTooFewFor(value, lines!, limit, certainty) ? { text: t('form.tooFew', { count: lines!, ...said }), warns: true } : { text: t('form.enoughLines', { count: lines!, ...said }), warns: false };
        const interval = intervalFromMisstatement(limit, certainty);
        // The most it can be. One item may be worth many steps, or be drawn twice, and is one line.
        const most = Math.min(aboutHowMany(value, interval), units);
        if (toMillionths(value) < toMillionths(interval)) return { text: t('form.listTooSmall', { total: money(value, currency) }), warns: true };
        const text = t('form.about', { count: most, lines: number(most), interval: money(interval, currency), ...said });
        return most > COUNT_LINES_MAX ? { text: `${text} ${t('form.aboutTooMany', { max: number(COUNT_LINES_MAX) })}`, warns: true } : { text, warns: false };
    }
    const would = estimate();

    function body() {
        const shared = { auditId: auditId!, label: label.trim(), countedOn, countMoment };
        if (!list) return { ...shared, draw: { method: 'NO_LIST', places: linesOf(typedPlaces) } };
        const drawn = { datasetId: list.id, places: [...chosen], redrawReason: drawnBefore.length > 0 ? redrawReason.trim() : null };
        const size = byNumber ? { asked: lines, sizeReason: sizeReason.trim() } : { asked: null, sizeReason: null };
        return { ...shared, draw: method === 'VALUE' ? { method, ...drawn, tolerable: limit, certainty, ...size } : { method, ...drawn, ...size } };
    }

    async function start() {
        const typed = linesOf(typedPlaces);
        const lacks = new Set<Problem>([
            ...(why !== null ? (['list'] as const) : []),
            ...(label.trim() === '' ? (['name'] as const) : []),
            ...(list && chosen.length > COUNT_PLACES_CHOSEN_MAX ? (['placesTooMany'] as const) : []),
            ...(!list && (typed.length > COUNT_PLACES_CHOSEN_MAX || typed.some((place) => place.length > 100)) ? (['places'] as const) : []),
            ...(list && method === 'VALUE' && limit === null ? (['tolerable'] as const) : []),
            ...(list && byNumber && !isNumber ? (['asked'] as const) : []),
            ...(list && byNumber && sizeReason.trim() === '' ? (['sizeReason'] as const) : []),
            ...(drawnBefore.length > 0 && redrawReason.trim() === '' ? (['redrawReason'] as const) : []),
        ]);
        setMissing(lacks);
        const [first] = lacks;
        if (first) {
            document.getElementById(FIELD[first])?.focus();
            return;
        }
        const text = JSON.stringify(body());
        if (sent.current?.body !== text) sent.current = { body: text, key: crypto.randomUUID() };
        setSaving(true);
        setError(null);
        try {
            const count = await apiPost<CountView>(apiUrl(COUNTS_PATH), { ...body(), commandKey: sent.current.key });
            push(countHref(tenantSlug, count.id));
        } catch (err) {
            setError(words.refusal(err));
            setSaving(false);
            // Somebody else drew from it meanwhile: the reason is asked for beside their draw.
            if (refusedBecause(err)?.reason === 'REDRAW_REASON_NEEDED') void before.mutate();
        }
    }

    const touched = [label, typedPlaces, tolerable, asked, sizeReason, redrawReason].some((text) => text.trim() !== '') || chosen.length > 0;
    useUnsavedChangesWarning(touched && !saving);
    useUnsavedNavigationGuard(touched && !saving, t('form.leaveConfirm'));

    const failed = auditsFailed ?? (view ? undefined : readiness.error);
    const listOptions = lists.map((one) => ({ value: one.id, label: `${one.label}, ${day(one.day)}` }));
    const chosenList = listOptions.find(({ value }) => value === list?.id) ?? null;
    const need = (problem: Problem) => (missing.has(problem) ? t(`form.need.${problem}`) : undefined);

    return (
        <div className="space-y-section" id="count-new-page">
            <PageHeader back={{ smart: true }} breadcrumbs={[...crumbs, { label: t('form.crumb') }]} title={t('form.title')} description={t('form.description')} />
            {audits?.length === 0 ? (
                <EmptyState title={tData('list.noAuditsTitle')} description={t('form.needsOpenAudit')} primaryAction={{ label: tData('list.toAudits'), href: `/t/${tenantSlug}/audits` }} />
            ) : (
                <AuditPicker audits={audits} auditId={auditId} onChoose={choose} />
            )}
            {failed && (
                <InlineNotice variant="error" id="count-new-failed">
                    {extractMutationError(failed, tData('loadFailed'))}
                </InlineNotice>
            )}
            {auditId && !failed && !view && <Skeleton className="h-64" />}
            {view && !view.can.record && (
                <InlineNotice variant="info" id="count-new-refused">
                    {t(view.closed ? 'refused.AUDIT_CLOSED' : 'form.mayNot')}
                </InlineNotice>
            )}
            {view?.can.record && (
                <form
                    className="space-y-section"
                    noValidate
                    onSubmit={(e) => {
                        e.preventDefault();
                        void start();
                    }}
                >
                    <fieldset disabled={saving} className="min-w-0 space-y-section border-0 p-0">
                        <FormSection title={t('form.whatSection')}>
                            <FormField label={t('form.source')}>
                                <Ways
                                    id="count-source"
                                    label={t('form.source')}
                                    value={fromList ? 'LIST' : 'NONE'}
                                    onChange={setSource}
                                    ways={[
                                        { value: 'LIST', label: t('form.fromList'), hint: t('form.fromListHint') },
                                        { value: 'NONE', label: t('form.withoutList'), hint: t('form.withoutListHint') },
                                    ]}
                                />
                            </FormField>
                            {fromList && listOptions.length > 1 && (
                                <FormField label={tInventory('list')} className="max-w-xl">
                                    <Combobox
                                        id="count-list"
                                        options={listOptions}
                                        selected={chosenList}
                                        setSelected={(option) => {
                                            if (!option) return;
                                            setListId(option.value);
                                            setChosen([]);
                                        }}
                                        matchTriggerWidth
                                        forceDropdown
                                        hideSearch
                                        {...wholeChoice(tInventory('list'), chosenList?.label)}
                                        caret
                                    />
                                </FormField>
                            )}
                            {list && listOptions.length === 1 && (
                                <p className="text-sm text-content-default wrap-anywhere" id="count-list" tabIndex={-1}>
                                    {tInventory('list')}: {chosenList?.label}
                                </p>
                            )}
                            {why !== null && (
                                <InlineNotice variant="warning" id="count-list-why">
                                    {tInventory(`why.${why}`)}
                                </InlineNotice>
                            )}
                            <FormField label={t('form.name')} description={t('form.nameHint')} error={need('name')} required className="max-w-xl">
                                <Input id="count-label" value={label} maxLength={120} autoComplete="off" onChange={(e) => setLabel(e.target.value)} />
                            </FormField>
                            {!fromList && (
                                <FormField label={t('form.places')} description={t('form.placesTypedHint')} error={need('places')} className="max-w-xl">
                                    <Textarea id="count-places-typed" rows={4} value={typedPlaces} onChange={(e) => setTypedPlaces(e.target.value)} />
                                </FormField>
                            )}
                            {list && ready?.why === null && !byPlace && (
                                <p className="text-sm text-content-muted" id="count-no-places">
                                    {tInventory('without.NO_PLACE_COLUMN')}
                                </p>
                            )}
                            {byPlace && (
                                <FormField
                                    label={t('form.places')}
                                    description={chosen.length > 0 ? `${t('form.placesChosen', { places: chosen.map(words.place).join(', ') })}. ${t('form.placesOnly')}` : t('form.placesHint')}
                                    error={need('placesTooMany')}
                                    className="max-w-xl"
                                >
                                    <Combobox
                                        id="count-places"
                                        multiple
                                        options={options}
                                        selected={options?.filter(({ value }) => chosen.includes(value.slice(1))) ?? []}
                                        setSelected={(picked) => setChosen(picked.map(({ value }) => value.slice(1)))}
                                        placeholder={t('form.allPlaces')}
                                        searchPlaceholder={t('form.placesSearch')}
                                        matchTriggerWidth
                                        forceDropdown
                                        {...wholeChoice(t('form.places'), chosen.length > 0 ? chosen.map(words.place).join(', ') : t('form.allPlaces'))}
                                        caret
                                    />
                                </FormField>
                            )}
                            {byPlace && places.error && !places.data && <p className="text-sm text-content-warning">{t('form.placesFailed')}</p>}
                            {places.data?.cut && <p className="text-sm text-content-muted">{t('form.placesCut', { count: number(places.data.places.length) })}</p>}
                        </FormSection>

                        {list && ready?.why === null && (
                            <FormSection title={t('form.drawSection')}>
                                {hasValue ? (
                                    <FormField label={t('form.method')}>
                                        <Ways
                                            id="count-method"
                                            label={t('form.method')}
                                            value={method}
                                            onChange={setWanted}
                                            ways={[
                                                { value: 'VALUE', label: t('method.VALUE'), hint: t('form.methodHint.VALUE') },
                                                { value: 'RANDOM', label: t('method.RANDOM'), hint: t('form.methodHint.RANDOM') },
                                            ]}
                                        />
                                    </FormField>
                                ) : (
                                    <p className="text-sm text-content-muted" id="count-random-only">
                                        {tInventory('without.STOCK_VALUE_MISSING')} {t('form.methodHint.RANDOM')}
                                    </p>
                                )}
                                {method === 'VALUE' && (
                                    <>
                                        <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                                            <FormField
                                                label={t('form.tolerable', { currency: currency ?? '' })}
                                                description={limit ? t('form.readAs', { amount: money(limit, currency) }) : t('form.tolerableHint')}
                                                error={need('tolerable') ?? (amount && limit === null ? t('form.need.tolerable') : undefined)}
                                                required
                                            >
                                                <Input id="count-tolerable" inputMode="decimal" value={tolerable} maxLength={40} autoComplete="off" onChange={(e) => setTolerable(e.target.value)} />
                                            </FormField>
                                            <FormField label={t('form.certainty')} description={t('form.certaintyHint')}>
                                                <ToggleGroup
                                                    size="sm"
                                                    ariaLabel={t('form.certainty')}
                                                    options={CERTAINTIES.map((percent) => ({ value: String(percent), label: `${percent}%` }))}
                                                    selected={String(certainty)}
                                                    selectAction={(next) => setCertainty(CERTAINTIES.find((percent) => String(percent) === next) ?? 95)}
                                                />
                                            </FormField>
                                        </div>
                                        <FormField label={t('form.size')}>
                                            <Ways
                                                id="count-size"
                                                label={t('form.size')}
                                                value={sizeBy}
                                                onChange={setSizeBy}
                                                ways={[
                                                    { value: 'MISSTATEMENT', label: t('form.sizeFrom'), hint: t('form.sizeFromHint') },
                                                    { value: 'NUMBER', label: t('form.sizeTyped'), hint: t('form.sizeTypedHint') },
                                                ]}
                                            />
                                        </FormField>
                                    </>
                                )}
                                {byNumber && (
                                    <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                                        <FormField label={t('form.asked')} description={method === 'VALUE' ? t('form.askedHint') : undefined} error={need('asked')} required>
                                            <Input id="count-asked" inputMode="numeric" value={asked} maxLength={6} autoComplete="off" onChange={(e) => setAsked(e.target.value)} />
                                        </FormField>
                                        <FormField label={t('form.sizeReason')} description={t('form.sizeReasonHint')} error={need('sizeReason')} required>
                                            <Textarea id="count-size-reason" rows={2} maxLength={REASON_MAX} value={sizeReason} onChange={(e) => setSizeReason(e.target.value)} />
                                        </FormField>
                                    </div>
                                )}
                                <div role="status" id="count-estimate">
                                    {would && <InlineNotice variant={would.warns ? 'warning' : 'info'}>{would.text}</InlineNotice>}
                                </div>
                                {drawnBefore.length > 0 && (
                                    <div className="space-y-tight" id="count-drawn-before">
                                        <p className="text-sm text-content-default">
                                            {t('form.drawnBefore', { count: drawnBefore.length })}{' '}
                                            {drawnBefore.map((count, i) => (
                                                <span key={count.id}>
                                                    {i > 0 && ', '}
                                                    <TextLink href={countHref(tenantSlug, count.id)}>{words.name(count)}</TextLink>
                                                </span>
                                            ))}
                                        </p>
                                        <FormField label={t('form.redrawReason')} description={t('form.redrawReasonHint')} error={need('redrawReason')} required className="max-w-xl">
                                            <Textarea id="count-redraw-reason" rows={2} maxLength={REASON_MAX} value={redrawReason} onChange={(e) => setRedrawReason(e.target.value)} />
                                        </FormField>
                                    </div>
                                )}
                            </FormSection>
                        )}

                        <FormSection title={t('form.daySection')} description={t('form.dayHint')}>
                            <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                                <FormField label={t('form.day')} required>
                                    <DatePicker id="count-day" value={parseYMD(countedOn)} onChange={(next) => next && setCountedOn(toYMD(next)!)} />
                                </FormField>
                                <FormField label={t('form.moment')} description={t(`form.momentHint.${countMoment}`)}>
                                    <ToggleGroup
                                        size="sm"
                                        ariaLabel={t('form.moment')}
                                        options={COUNT_MOMENTS.map((moment) => ({ value: moment, label: t(`momentShort.${moment}`) }))}
                                        selected={countMoment}
                                        selectAction={(next) => setCountMoment(next === 'START_OF_DAY' ? 'START_OF_DAY' : 'END_OF_DAY')}
                                    />
                                </FormField>
                            </div>
                            {list && countedOn !== list.day && (
                                <p className="text-sm text-content-muted" id="count-other-day">
                                    {t('form.otherDay', { day: day(list.day) })}
                                </p>
                            )}
                        </FormSection>
                    </fieldset>
                    {error && (
                        <InlineNotice variant="error" id="count-new-error">
                            {error}
                        </InlineNotice>
                    )}
                    <div className="flex flex-wrap items-center justify-between gap-default border-t border-border-subtle pt-default">
                        <p className="min-w-0 flex-1 text-sm text-content-muted max-md:basis-full" role="status" id="count-new-status">
                            {saving && list ? t('form.drawing') : missing.size > 0 ? t('form.stillNeeded') : t(list ? 'form.cannotChange' : 'form.ownLinesText')}
                        </p>
                        <Button type="submit" variant="primary" size="sm" loading={saving} disabled={saving} id="count-start">
                            {t(fromList ? 'form.draw' : 'form.begin')}
                        </Button>
                    </div>
                </form>
            )}
        </div>
    );
}
