'use client';

/**
 * WHAT AN AGEING IS MADE WITH (Infleqt Audit 7d): the list, where its dates come from, the
 * movement types that are no purchase, use or sale, and the thresholds. The thresholds are
 * proposed and said to be the auditor's: no standard sets them. A refusal stands beside
 * the answer it is about, and nothing that was typed is lost.
 */
import { useEffect, useMemo, useState } from 'react';

import { PageHeader } from '@/components/layout/PageHeader';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Combobox } from '@/components/ui/combobox';
import { EmptyState } from '@/components/ui/empty-state';
import { FormField } from '@/components/ui/form-field';
import { FormSection } from '@/components/ui/form-section';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Skeleton } from '@/components/ui/skeleton';
import { TextLink } from '@/components/ui/text-link';
import type { InventoryFacetsView } from '@/app-layer/usecases/audit-inventory';
import type { AgeingRunView, AgeingRunsView } from '@/app-layer/usecases/audit-inventory-ageing';
import type { MovementType } from '@/app-layer/repositories/AuditInventoryReadRepository';
import { AGEING_PROPOSED, MOVEMENT_FILES_MAX, coverageOf, type AgeingBasis } from '@/lib/audit-inventory/ageing';
import { ageingAnswersOf, readAgeingDays, readYears, type AgeingAnswer } from '@/lib/audit-inventory/ageing-form';
import { GROUPS_CHOSEN_MAX } from '@/lib/audit-inventory/valuation';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useUnsavedChangesWarning, useUnsavedNavigationGuard } from '@/lib/hooks/use-unsaved-changes-warning';
import { extractMutationError } from '@/lib/mutations';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';

import { AuditPicker, useAuditChoice } from '../../../datasets/_components/AuditPicker';
import { datasetsHref, refusedBecause, wholeChoice } from '../../../datasets/_components/dataset-ui';
import { askHref, facetsPath } from '../../_components/inventory-ui';
import { FileChoice, Ways } from '../../valuation/new/Choices';
import { useMake } from '../../valuation/new/use-make';
import { ageingHref, ageingsPath, newAgeingHref, useAgeingCrumbs, useAgeingWords } from '../_components/ageing-ui';

type From = 'MOVEMENTS' | 'LIST';

const FIELD: Record<AgeingAnswer, string> = { list: 'ageing-list', groups: 'ageing-groups', source: 'ageing-source', files: 'ageing-files', slowDays: 'ageing-slow-days', obsoleteDays: 'ageing-obsolete-days', yearsLimit: 'ageing-years' };
function focusOn(id: string) {
    const at = document.getElementById(id);
    const inside = at?.getAttribute('role') === 'radiogroup' ? at.querySelector<HTMLElement>('[role="radio"]') : at?.matches('input, button, [tabindex]') ? at : at?.querySelector<HTMLElement>('input, button, [tabindex]');
    inside?.focus();
}
const keyOf = (value: string | null) => (value === null ? '-' : `=${value}`);
const valueOf = (key: string) => (key === '-' ? null : key.slice(1));

/** The types of the files chosen together: one line for each type and flow. */
function typesOf(files: ReadonlyArray<{ types: MovementType[] | null }>): MovementType[] {
    const all = new Map<string, MovementType>();
    for (const { types } of files) {
        for (const one of types ?? []) {
            const key = JSON.stringify([one.type, one.flow]);
            const known = all.get(key);
            all.set(key, known ? { ...one, lines: known.lines + one.lines, quantity: String(Number(known.quantity) + Number(one.quantity)) } : one);
        }
    }
    return [...all.values()].sort((a, b) => b.lines - a.lines);
}

export function NewAgeingClient({ tenantSlug, initialAuditId, initialListId }: { tenantSlug: string; initialAuditId?: string; initialListId?: string }) {
    const words = useAgeingWords();
    const { t, tInventory, tData, number, decimal, day, clock } = words;
    const push = useGuardedPush();
    const { audits, auditId, choose, error: auditsFailed } = useAuditChoice(initialAuditId, (id) => newAgeingHref(tenantSlug, id), true);
    const crumbs = useAgeingCrumbs(tenantSlug, auditId ? { id: auditId } : undefined);
    const view = useTenantSWR<AgeingRunsView>(auditId ? ageingsPath(auditId) : null, { keepPreviousData: false, revalidateOnFocus: false, revalidateOnReconnect: false });
    const choices = view.data?.choices;
    const { make, busy, waiting, stop } = useMake<AgeingRunView>();

    const [listId, setListId] = useState(initialListId);
    const [groups, setGroups] = useState<readonly string[]>([]);
    const [chosenFrom, setFrom] = useState<From | null>(null);
    const [fileIds, setFileIds] = useState<readonly string[] | null>(null);
    const [basis, setBasis] = useState<AgeingBasis>(AGEING_PROPOSED.basis);
    const [leftOut, setLeftOut] = useState<readonly string[]>([]);
    const [slowDays, setSlowDays] = useState(String(AGEING_PROPOSED.slowDays));
    const [obsoleteDays, setObsoleteDays] = useState(String(AGEING_PROPOSED.obsoleteDays));
    const [yearsLimit, setYearsLimit] = useState<string>(AGEING_PROPOSED.yearsLimit);
    const [wrong, setWrong] = useState<Partial<Record<AgeingAnswer, string>>>({});
    const [touched, setTouched] = useState(false);
    const [said, setSaid] = useState<{ text: string; isError: boolean } | null>(null);
    const [madeId, setMadeId] = useState<string | null>(null);

    const answer = (...of: AgeingAnswer[]) => {
        setTouched(true);
        setSaid(null);
        setWrong((now) => Object.fromEntries(Object.entries(now).filter(([one]) => !of.includes(one as AgeingAnswer))));
    };
    const list = choices && (choices.stockLists.find(({ datasetId }) => datasetId === listId) ?? choices.stockLists.find(({ why }) => why === null) ?? choices.stockLists[0]);
    const usableFiles = choices?.movements.filter(({ why }) => why === null) ?? [];
    const from: From = chosenFrom ?? (usableFiles.length > 0 || !list?.ownDates ? 'MOVEMENTS' : 'LIST');
    // Proposed: every file that can be read and ends on or after the year before the list.
    const chosenFiles = fileIds ?? usableFiles.slice(0, MOVEMENT_FILES_MAX).map(({ datasetId }) => datasetId);
    const chosenKey = chosenFiles.join(' ');
    const files = useMemo(() => choices?.movements.filter(({ datasetId }) => chosenKey.split(' ').includes(datasetId)) ?? [], [choices, chosenKey]);
    const types = useMemo(() => typesOf(files), [files]);
    const untyped = files.filter(({ types: its, tooManyTypes }) => its === null && !tooManyTypes);
    const covered = list && files.length > 0 ? coverageOf(files.map(({ datasetId, periodStart, periodEnd }) => ({ datasetId, periodStart, periodEnd })), list.day) : null;

    const facets = useTenantSWR<InventoryFacetsView>(list && list.why === null ? facetsPath(list.datasetId) : null, { keepPreviousData: false, revalidateOnFocus: false, revalidateIfStale: false });
    const groupOptions = useMemo(() => facets.data?.groups.map(({ name, items }) => ({ value: keyOf(name), label: `${words.group(name)}, ${words.items(items)}` })), [facets.data, words]);
    const hasGroups = (facets.data?.groups.length ?? 0) > 1;
    const groupsSaid = groups.map((key) => words.group(valueOf(key))).join(', ');

    useUnsavedChangesWarning(touched && madeId === null);
    useUnsavedNavigationGuard(touched && madeId === null, t('form.leaveConfirm'));
    useEffect(() => {
        if (madeId !== null) push(ageingHref(tenantSlug, madeId));
    }, [madeId, push, tenantSlug]);

    const startOver = () => {
        setGroups([]);
        setFileIds(null);
        setLeftOut([]);
        setWrong({});
        setSaid(null);
    };
    const coverageSaid = (problem: Exclude<ReturnType<typeof coverageOf>, { firstDay: string }>) =>
        problem.problem === 'DATASETS_OVERLAP' ? t('refused.DATASETS_OVERLAP') : t('refused.PERIOD_NOT_COVERED', { from: day(problem.from), to: day(problem.to) });

    function look(): Partial<Record<AgeingAnswer, string>> {
        const found: Partial<Record<AgeingAnswer, string>> = {};
        if (!list || list.why !== null) found.list = tInventory(`why.${list?.why ?? 'NO_STOCK_LIST'}`);
        if (groups.length > GROUPS_CHOSEN_MAX) found.groups = t('form.need.groups', { max: number(GROUPS_CHOSEN_MAX) });
        if (from === 'LIST' && list && !list.ownDates) found.source = t('refused.NO_MOVEMENT_DATES');
        if (from === 'MOVEMENTS') {
            if (files.length === 0) found.files = t('form.need.files');
            else if (files.length > MOVEMENT_FILES_MAX) found.files = t('form.need.tooManyFiles', { max: number(MOVEMENT_FILES_MAX) });
            else if (files.some(({ why }) => why !== null)) found.files = tInventory(`why.${files.find(({ why }) => why !== null)!.why}`);
            else if (covered && !('firstDay' in covered)) found.files = coverageSaid(covered);
        }
        const [slow, obsolete] = [readAgeingDays(slowDays), readAgeingDays(obsoleteDays)];
        if (slow === null) found.slowDays = t('form.need.days');
        if (obsolete === null) found.obsoleteDays = t('form.need.days');
        if (slow !== null && obsolete !== null && slow >= obsolete) found.slowDays = t('refused.DAYS_NOT_IN_ORDER');
        if (readYears(yearsLimit) === null) found.yearsLimit = t('form.need.years');
        return found;
    }
    function show(found: Partial<Record<AgeingAnswer, string>>) {
        setWrong(found);
        const first = (Object.keys(FIELD) as AgeingAnswer[]).find((one) => found[one]);
        if (first) setTimeout(() => focusOn(FIELD[first]), 0);
    }
    const body = () => ({
        auditId: view.data!.audit.id,
        procedure: 'AGEING',
        datasetId: list!.datasetId,
        groups: groups.length === 0 ? null : groups.map(valueOf),
        source: from === 'LIST' ? { from: 'LIST' } : { from: 'MOVEMENTS', datasetIds: files.map(({ datasetId }) => datasetId), basis, leftOut: leftOut.map(valueOf) },
        slowDays: readAgeingDays(slowDays),
        obsoleteDays: readAgeingDays(obsoleteDays),
        yearsLimit: readYears(yearsLimit),
    });
    async function send() {
        const found = look();
        show(found);
        if (Object.keys(found).length > 0) return;
        setSaid(null);
        const outcome = await make(body());
        if ('run' in outcome) return setMadeId(outcome.run.id);
        if ('stopped' in outcome) return setSaid({ text: t(outcome.stopped === 'GAVE_UP' ? 'waiting.gaveUp' : 'waiting.stopped'), isError: false });
        const because = refusedBecause(outcome.refused) as (Record<string, unknown> & { reason: string }) | null;
        if (because?.reason === 'CALCULATION_WAITS' && typeof because.after === 'string') return setSaid({ text: t(`waiting.${String(because.waitsFor)}`, { time: clock(because.after) }), isError: false });
        const text = words.refusal(outcome.refused);
        const about = because ? ageingAnswersOf(because) : [];
        if (about.length === 0) return setSaid({ text, isError: true });
        show(Object.fromEntries(about.map((one) => [one, text])));
    }

    const failed = auditsFailed ?? (view.data ? undefined : view.error);
    const period = (start: string | null, end: string) => (start ? `${day(start)} – ${day(end)}` : day(end));

    return (
        <div className="space-y-section" id="ageing-new-page">
            <PageHeader back={{ smart: true }} breadcrumbs={[...crumbs, { label: t('form.crumb') }]} title={t('form.title')} description={t('form.description')} />
            {audits?.length === 0 ? (
                <EmptyState title={tData('list.noAuditsTitle')} description={t('form.needsOpenAudit')} primaryAction={{ label: tData('list.toAudits'), href: `/t/${tenantSlug}/audits` }} />
            ) : (
                <AuditPicker
                    audits={audits}
                    auditId={auditId}
                    onChoose={(id) => {
                        choose(id);
                        startOver();
                    }}
                />
            )}
            {failed && (
                <InlineNotice variant="error" id="ageing-new-failed">
                    {extractMutationError(failed, tData('loadFailed'))}
                </InlineNotice>
            )}
            {auditId && !failed && !view.data && <Skeleton className="h-64" />}
            {view.data && !view.data.can.make && (
                <InlineNotice variant="info" id="ageing-new-refused">
                    {t(view.data.closed ? 'refused.AUDIT_CLOSED' : 'form.mayNot')}
                </InlineNotice>
            )}
            {view.data?.can.make && choices && (
                <form
                    className="space-y-section"
                    noValidate
                    onSubmit={(e) => {
                        e.preventDefault();
                        void send();
                    }}
                >
                    <fieldset disabled={busy} className="min-w-0 space-y-section border-0 p-0">
                        <FormSection title={t('form.whatSection')}>
                            {choices.stockLists.length === 0 ? (
                                <InlineNotice variant="warning" id="ageing-list-none">
                                    {tInventory('why.NO_STOCK_LIST')} <TextLink href={datasetsHref(tenantSlug, auditId)}>{t('form.toData')}</TextLink>
                                </InlineNotice>
                            ) : (
                                <FileChoice
                                    id="ageing-list"
                                    label={tInventory('list')}
                                    files={choices.stockLists.map(({ datasetId, label, day: on }) => ({ datasetId, label: `${label}, ${day(on)}` }))}
                                    chosen={list?.datasetId}
                                    error={wrong.list ?? (list?.why ? tInventory(`why.${list.why}`) : undefined)}
                                    onChoose={(id) => {
                                        setTouched(true);
                                        setListId(id);
                                        startOver();
                                    }}
                                />
                            )}
                            {hasGroups && (
                                <FormField label={t('form.groups')} description={groups.length > 0 ? t('form.groupsChosen', { groups: groupsSaid }) : t('form.groupsHint')} error={wrong.groups} className="max-w-xl">
                                    <Combobox
                                        id="ageing-groups"
                                        multiple
                                        options={groupOptions}
                                        selected={groupOptions?.filter(({ value }) => groups.includes(value)) ?? []}
                                        setSelected={(picked) => {
                                            answer('groups');
                                            setGroups(picked.map(({ value }) => value));
                                        }}
                                        placeholder={t('form.allGroups')}
                                        searchPlaceholder={t('form.groupsSearch')}
                                        matchTriggerWidth
                                        forceDropdown
                                        {...wholeChoice(t('form.groups'), groupsSaid || t('form.allGroups'))}
                                        caret
                                    />
                                </FormField>
                            )}
                        </FormSection>

                        <FormSection title={t('form.datesSection')} description={t('form.datesText')}>
                            <FormField label={t('form.from')} error={wrong.source}>
                                <Ways<From>
                                    id="ageing-source"
                                    label={t('form.from')}
                                    value={from}
                                    onChange={(next) => {
                                        answer('source', 'files');
                                        setFrom(next);
                                    }}
                                    ways={(['MOVEMENTS', 'LIST'] as const).map((value) => ({ value, label: t(`form.source.${value}`), hint: t(`form.sourceHint.${value}`) }))}
                                />
                            </FormField>
                            {from === 'LIST' && list && !list.ownDates && (
                                <p className="text-sm text-content-warning" id="ageing-no-own-dates">
                                    {t('refused.NO_MOVEMENT_DATES')}
                                </p>
                            )}
                            {from === 'MOVEMENTS' && (
                                <>
                                    {choices.movements.length === 0 ? (
                                        <InlineNotice variant="info" id="ageing-no-movements">
                                            {t('form.movementsMissing')} <TextLink href={askHref(tenantSlug, view.data.audit.id, 'MOVEMENTS', list?.datasetId)}>{tInventory('askAction.MOVEMENTS')}</TextLink>
                                        </InlineNotice>
                                    ) : (
                                        <FormField label={t('form.files')} description={t('form.filesHint', { max: number(MOVEMENT_FILES_MAX) })} error={wrong.files}>
                                            <ul className="space-y-tight" id="ageing-files">
                                                {choices.movements.map((file) => (
                                                    <ShadedRow as="li" key={file.datasetId} selected={chosenFiles.includes(file.datasetId)} className="min-h-11">
                                                        <label className="flex min-h-11 cursor-pointer items-start gap-compact">
                                                            <Checkbox
                                                                id={`ageing-file-${file.datasetId}`}
                                                                checked={chosenFiles.includes(file.datasetId)}
                                                                disabled={file.why !== null}
                                                                onCheckedChange={(on) => {
                                                                    answer('files');
                                                                    setLeftOut([]);
                                                                    setFileIds(on ? [...chosenFiles, file.datasetId] : chosenFiles.filter((one) => one !== file.datasetId));
                                                                }}
                                                                className="mt-0.5"
                                                            />
                                                            <span className="min-w-0 text-sm">
                                                                <span className="block font-medium text-content-emphasis wrap-anywhere">{file.label}</span>
                                                                <span className="block text-xs text-content-muted">{period(file.periodStart, file.periodEnd)}</span>
                                                                {file.why !== null && <span className="block text-xs text-content-warning">{tInventory(`why.${file.why}`)}</span>}
                                                            </span>
                                                        </label>
                                                    </ShadedRow>
                                                ))}
                                            </ul>
                                        </FormField>
                                    )}
                                    {covered && !('firstDay' in covered) && !wrong.files && (
                                        <p className="text-sm text-content-warning" id="ageing-coverage">
                                            {coverageSaid(covered)}
                                        </p>
                                    )}
                                    {covered && 'firstDay' in covered && list && (
                                        <p className="text-sm text-content-muted" id="ageing-covered">
                                            {t('form.covered', { from: day(covered.firstDay), to: day(list.day) })}
                                        </p>
                                    )}
                                    <FormField label={t('form.basis')}>
                                        <Ways<AgeingBasis>
                                            id="ageing-basis"
                                            label={t('form.basis')}
                                            value={basis}
                                            onChange={(next) => (setTouched(true), setBasis(next))}
                                            ways={(['LAST_ISSUE', 'ANY_MOVEMENT'] as const).map((value) => ({ value, label: t(`form.basisOf.${value}`), hint: t(`form.basisHint.${value}`) }))}
                                        />
                                    </FormField>
                                    {files.length > 0 && (
                                        <FormField label={t('form.leftOut')} description={t('form.leftOutHint')}>
                                            <div className="space-y-tight" id="ageing-types">
                                                {untyped.length > 0 && <p className="text-sm text-content-warning">{t('warning.ADJUSTMENTS_NOT_TOLD_APART')}</p>}
                                                {files.some(({ tooManyTypes }) => tooManyTypes) && <p className="text-sm text-content-warning">{t('form.tooManyTypes')}</p>}
                                                {types.length > 0 && (
                                                    <ul className="space-y-tight">
                                                        {types.map((one) => {
                                                            const key = keyOf(one.type);
                                                            const id = `ageing-type-${encodeURIComponent(`${key}-${one.flow}`)}`;
                                                            return (
                                                                <ShadedRow as="li" key={`${key} ${one.flow}`} selected={leftOut.includes(key)} className="min-h-11">
                                                                    <label className="flex min-h-11 cursor-pointer items-start gap-compact">
                                                                        <Checkbox
                                                                            id={id}
                                                                            checked={leftOut.includes(key)}
                                                                            onCheckedChange={(on) => (setTouched(true), setLeftOut(on ? [...new Set([...leftOut, key])] : leftOut.filter((k) => k !== key)))}
                                                                            className="mt-0.5"
                                                                        />
                                                                        <span className="min-w-0 text-sm">
                                                                            <span className="block font-medium text-content-emphasis wrap-anywhere">{words.type(one.type)}</span>
                                                                            <span className="block text-xs text-content-muted tabular-nums">{t('form.typeSaid', { flow: t(`flow.${one.flow}`), lines: number(one.lines), quantity: decimal(one.quantity) })}</span>
                                                                        </span>
                                                                    </label>
                                                                </ShadedRow>
                                                            );
                                                        })}
                                                    </ul>
                                                )}
                                            </div>
                                        </FormField>
                                    )}
                                </>
                            )}
                        </FormSection>

                        <FormSection title={t('form.thresholdsSection')} description={t('yours')}>
                            <div className="grid grid-cols-1 gap-default md:grid-cols-3">
                                <FormField label={t('form.slowDays')} description={t('form.proposed', { value: number(AGEING_PROPOSED.slowDays) })} error={wrong.slowDays} required>
                                    <Input id="ageing-slow-days" inputMode="numeric" maxLength={4} autoComplete="off" value={slowDays} onChange={(e) => (answer('slowDays', 'obsoleteDays'), setSlowDays(e.target.value))} />
                                </FormField>
                                <FormField label={t('form.obsoleteDays')} description={t('form.proposed', { value: number(AGEING_PROPOSED.obsoleteDays) })} error={wrong.obsoleteDays} required>
                                    <Input id="ageing-obsolete-days" inputMode="numeric" maxLength={4} autoComplete="off" value={obsoleteDays} onChange={(e) => (answer('slowDays', 'obsoleteDays'), setObsoleteDays(e.target.value))} />
                                </FormField>
                                <FormField label={t('form.yearsLimit')} description={t('form.yearsHint', { value: decimal(AGEING_PROPOSED.yearsLimit) })} error={wrong.yearsLimit} required>
                                    <Input id="ageing-years" inputMode="decimal" maxLength={8} autoComplete="off" value={yearsLimit} onChange={(e) => (answer('yearsLimit'), setYearsLimit(e.target.value))} />
                                </FormField>
                            </div>
                        </FormSection>
                    </fieldset>
                    {said && (
                        <InlineNotice variant={said.isError ? 'error' : 'info'} id="ageing-new-said">
                            {said.text}
                        </InlineNotice>
                    )}
                    {waiting && (
                        <InlineNotice variant="info" id="ageing-new-waiting">
                            {t(`waiting.${waiting}`, { time: '' })}
                        </InlineNotice>
                    )}
                    <div className="flex flex-wrap gap-compact">
                        <Button type="submit" variant="primary" loading={busy} disabled={busy} id="ageing-make">
                            {t('form.make')}
                        </Button>
                        {busy && (
                            <Button variant="ghost" onClick={stop} id="ageing-stop">
                                {t('form.stop')}
                            </Button>
                        )}
                    </div>
                </form>
            )}
        </div>
    );
}
