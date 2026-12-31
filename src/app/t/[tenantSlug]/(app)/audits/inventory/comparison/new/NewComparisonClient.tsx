'use client';

/**
 * WHAT A COUNT IS BROUGHT TO ANOTHER DAY WITH (Infleqt Audit 7e): the count, the stock list
 * whose day it is brought to, the client's movements of the days between, and the movement
 * types that only correct the books after a count. A refusal stands beside the answer it is
 * about, and nothing that was chosen is lost.
 */
import { useEffect, useMemo, useState } from 'react';

import { PageHeader } from '@/components/layout/PageHeader';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { EmptyState } from '@/components/ui/empty-state';
import { FormField } from '@/components/ui/form-field';
import { FormSection } from '@/components/ui/form-section';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Skeleton } from '@/components/ui/skeleton';
import { TextLink } from '@/components/ui/text-link';
import type { ComparisonMovementChoice, ComparisonRunView, ComparisonRunsView } from '@/app-layer/usecases/audit-inventory-comparison';
import type { MovementType } from '@/app-layer/repositories/AuditInventoryReadRepository';
import { COMPARISON_MOVEMENT_FILES_MAX } from '@/lib/audit-inventory/count-comparison';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useUnsavedChangesWarning, useUnsavedNavigationGuard } from '@/lib/hooks/use-unsaved-changes-warning';
import { extractMutationError } from '@/lib/mutations';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';

import { AuditPicker, useAuditChoice } from '../../../datasets/_components/AuditPicker';
import { datasetsHref, refusedBecause } from '../../../datasets/_components/dataset-ui';
import { askHref } from '../../_components/inventory-ui';
import { FileChoice } from '../../valuation/new/Choices';
import { useMake } from '../../valuation/new/use-make';
import { comparisonAnswersOf, comparisonHref, comparisonsPath, newComparisonHref, useComparisonCrumbs, useComparisonWords, type ComparisonAnswer } from '../_components/comparison-ui';

const FIELD: Record<ComparisonAnswer, string> = { count: 'comparison-count', list: 'comparison-list', files: 'comparison-files' };
function focusOn(id: string) {
    const at = document.getElementById(id);
    const inside = at?.matches('input, button, [tabindex]') ? at : at?.querySelector<HTMLElement>('input, button, [tabindex]');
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

/** A file whose days reach into those between the count and the list. */
const reaches = (file: ComparisonMovementChoice, from: string, to: string) => file.periodEnd >= from && (file.periodStart ?? file.periodEnd) <= to;

export function NewComparisonClient({ tenantSlug, initialAuditId, initialCountId }: { tenantSlug: string; initialAuditId?: string; initialCountId?: string }) {
    const words = useComparisonWords();
    const { t, tInventory, tData, number, decimal, day, clock } = words;
    const push = useGuardedPush();
    const { audits, auditId, choose, error: auditsFailed } = useAuditChoice(initialAuditId, (id) => newComparisonHref(tenantSlug, id), true);
    const crumbs = useComparisonCrumbs(tenantSlug, auditId ? { id: auditId } : undefined);
    const view = useTenantSWR<ComparisonRunsView>(auditId ? comparisonsPath(auditId) : null, { keepPreviousData: false, revalidateOnFocus: false, revalidateOnReconnect: false });
    const choices = view.data?.choices;
    const { make, busy, waiting, stop } = useMake<ComparisonRunView>();

    const [countId, setCountId] = useState(initialCountId);
    const [listId, setListId] = useState<string | undefined>();
    const [fileIds, setFileIds] = useState<readonly string[] | null>(null);
    const [leftOut, setLeftOut] = useState<readonly string[]>([]);
    const [wrong, setWrong] = useState<Partial<Record<ComparisonAnswer, string>>>({});
    const [touched, setTouched] = useState(false);
    const [said, setSaid] = useState<{ text: string; isError: boolean } | null>(null);
    const [madeId, setMadeId] = useState<string | null>(null);

    const counts = choices?.counts.filter(({ setAside }) => !setAside) ?? [];
    const count = counts.find((one) => one.countId === countId) ?? counts[0];
    const usableLists = choices?.stockLists.filter(({ why }) => why === null) ?? [];
    // Proposed: the count's own list, else the first one that can be compared with.
    const list = choices && (choices.stockLists.find(({ datasetId }) => datasetId === listId) ?? choices.stockLists.find(({ datasetId }) => datasetId === count?.ownListId) ?? usableLists[0] ?? choices.stockLists[0]);
    const between = count && list ? (count.countedOn <= list.day ? { from: count.countedOn, to: list.day } : { from: list.day, to: count.countedOn }) : null;
    const sameDay = between !== null && between.from === between.to;
    const usableFiles = choices?.movements.filter(({ why }) => why === null) ?? [];
    // Proposed: every file that can be read and reaches the days between.
    const chosenFiles = fileIds ?? (between && !sameDay ? usableFiles.filter((file) => reaches(file, between.from, between.to)).slice(0, COMPARISON_MOVEMENT_FILES_MAX).map(({ datasetId }) => datasetId) : []);
    const chosenKey = chosenFiles.join(' ');
    const files = useMemo(() => choices?.movements.filter(({ datasetId }) => chosenKey.split(' ').includes(datasetId)) ?? [], [choices, chosenKey]);
    const types = useMemo(() => typesOf(files), [files]);
    const untyped = files.filter(({ types: its, tooManyTypes }) => its === null && !tooManyTypes);

    useUnsavedChangesWarning(touched && madeId === null);
    useUnsavedNavigationGuard(touched && madeId === null, t('form.leaveConfirm'));
    useEffect(() => {
        if (madeId !== null) push(comparisonHref(tenantSlug, madeId));
    }, [madeId, push, tenantSlug]);

    const answer = (...of: ComparisonAnswer[]) => {
        setTouched(true);
        setSaid(null);
        setWrong((now) => Object.fromEntries(Object.entries(now).filter(([one]) => !of.includes(one as ComparisonAnswer))));
    };
    const startOver = () => {
        setFileIds(null);
        setLeftOut([]);
        setWrong({});
        setSaid(null);
    };

    function look(): Partial<Record<ComparisonAnswer, string>> {
        const found: Partial<Record<ComparisonAnswer, string>> = {};
        if (!count) found.count = t('form.need.count');
        if (!list || list.why !== null) found.list = tInventory(`why.${list?.why ?? 'NO_STOCK_LIST'}`);
        if (files.length > COMPARISON_MOVEMENT_FILES_MAX) found.files = t('form.need.tooManyFiles', { max: number(COMPARISON_MOVEMENT_FILES_MAX) });
        else if (files.some(({ why }) => why !== null)) found.files = tInventory(`why.${files.find(({ why }) => why !== null)!.why}`);
        return found;
    }
    function show(found: Partial<Record<ComparisonAnswer, string>>) {
        setWrong(found);
        const first = (Object.keys(FIELD) as ComparisonAnswer[]).find((one) => found[one]);
        if (first) setTimeout(() => focusOn(FIELD[first]), 0);
    }
    async function send() {
        const found = look();
        show(found);
        if (Object.keys(found).length > 0) return;
        setSaid(null);
        const outcome = await make({ auditId: view.data!.audit.id, procedure: 'COUNT_COMPARISON', countId: count!.countId, datasetId: list!.datasetId, movements: files.map(({ datasetId }) => datasetId), leftOut: leftOut.map(valueOf) });
        if ('run' in outcome) return setMadeId(outcome.run.id);
        if ('stopped' in outcome) return setSaid({ text: t(outcome.stopped === 'GAVE_UP' ? 'waiting.gaveUp' : 'waiting.stopped'), isError: false });
        const because = refusedBecause(outcome.refused) as (Record<string, unknown> & { reason: string }) | null;
        if (because?.reason === 'CALCULATION_WAITS' && typeof because.after === 'string') return setSaid({ text: t(`waiting.${String(because.waitsFor)}`, { time: clock(because.after) }), isError: false });
        const text = words.refusal(outcome.refused);
        const about = because ? comparisonAnswersOf(because) : [];
        if (about.length === 0) return setSaid({ text, isError: true });
        show(Object.fromEntries(about.map((one) => [one, text])));
    }

    const failed = auditsFailed ?? (view.data ? undefined : view.error);
    const period = (start: string | null, end: string) => (start ? `${day(start)} – ${day(end)}` : day(end));

    return (
        <div className="space-y-section" id="comparison-new-page">
            <PageHeader back={{ smart: true }} breadcrumbs={[...crumbs, { label: t('form.crumb') }]} title={t('form.title')} description={t('form.description')} />
            {audits?.length === 0 ? (
                <EmptyState title={tData('list.noAuditsTitle')} description={t('form.needsOpenAudit')} primaryAction={{ label: tData('list.toAudits'), href: `/t/${tenantSlug}/audits` }} />
            ) : (
                <AuditPicker
                    audits={audits}
                    auditId={auditId}
                    onChoose={(id) => {
                        choose(id);
                        setCountId(undefined);
                        setListId(undefined);
                        startOver();
                    }}
                />
            )}
            {failed && (
                <InlineNotice variant="error" id="comparison-new-failed">
                    {extractMutationError(failed, tData('loadFailed'))}
                </InlineNotice>
            )}
            {auditId && !failed && !view.data && <Skeleton className="h-64" />}
            {view.data && !view.data.can.make && (
                <InlineNotice variant="info" id="comparison-new-refused">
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
                            {counts.length === 0 ? (
                                <InlineNotice variant="warning" id="comparison-count-none">
                                    {t('form.countsMissing')}
                                </InlineNotice>
                            ) : (
                                <FileChoice
                                    id="comparison-count"
                                    label={t('form.count')}
                                    files={counts.map((one) => ({ datasetId: one.countId, label: `${words.countName(one)}, ${day(one.countedOn)}` }))}
                                    chosen={count?.countId}
                                    error={wrong.count}
                                    onChoose={(id) => {
                                        answer('count');
                                        setCountId(id);
                                        setListId(undefined);
                                        startOver();
                                    }}
                                />
                            )}
                            {choices.stockLists.length === 0 ? (
                                <InlineNotice variant="warning" id="comparison-list-none">
                                    {tInventory('why.NO_STOCK_LIST')} <TextLink href={datasetsHref(tenantSlug, auditId)}>{t('form.toData')}</TextLink>
                                </InlineNotice>
                            ) : (
                                <FileChoice
                                    id="comparison-list"
                                    label={tInventory('list')}
                                    files={choices.stockLists.map(({ datasetId, label, day: on }) => ({ datasetId, label: `${label}, ${day(on)}` }))}
                                    chosen={list?.datasetId}
                                    error={wrong.list ?? (list?.why ? tInventory(`why.${list.why}`) : undefined)}
                                    onChoose={(id) => {
                                        answer('list');
                                        setListId(id);
                                        startOver();
                                    }}
                                />
                            )}
                            {count && list && (
                                <p className="text-sm text-content-muted" id="comparison-days">
                                    {sameDay ? t('form.sameDay', { day: day(list.day) }) : t('form.days', { counted: day(count.countedOn), list: day(list.day) })}
                                    {count.ownListId !== null && count.ownListId !== list.datasetId && ` ${t('form.notOwnList')}`}
                                </p>
                            )}
                        </FormSection>

                        <FormSection title={t('form.movementsSection')} description={t('form.movementsText')}>
                            {choices.movements.length === 0 ? (
                                <InlineNotice variant="info" id="comparison-no-movements">
                                    {t('form.movementsMissing')} {auditId && <TextLink href={askHref(tenantSlug, auditId, 'MOVEMENTS', list?.datasetId)}>{tInventory('askAction.MOVEMENTS')}</TextLink>}
                                </InlineNotice>
                            ) : (
                                <FormField label={t('form.files')} description={t('form.filesHint', { max: number(COMPARISON_MOVEMENT_FILES_MAX) })} error={wrong.files}>
                                    <ul className="space-y-tight" id="comparison-files">
                                        {choices.movements.map((file) => (
                                            <ShadedRow as="li" key={file.datasetId} selected={chosenFiles.includes(file.datasetId)} className="min-h-11">
                                                <label className="flex min-h-11 cursor-pointer items-start gap-compact">
                                                    <Checkbox
                                                        id={`comparison-file-${file.datasetId}`}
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
                            {files.length > 0 && (
                                <FormField label={t('form.leftOut')} description={t('form.leftOutHint')}>
                                    <div className="space-y-tight" id="comparison-types">
                                        {untyped.length > 0 && <p className="text-sm text-content-warning">{t('warning.ADJUSTMENTS_NOT_TOLD_APART')}</p>}
                                        {files.some(({ tooManyTypes }) => tooManyTypes) && <p className="text-sm text-content-warning">{t('form.tooManyTypes')}</p>}
                                        {types.length > 0 && (
                                            <ul className="space-y-tight">
                                                {types.map((one) => {
                                                    const key = keyOf(one.type);
                                                    const id = `comparison-type-${encodeURIComponent(`${key}-${one.flow}`)}`;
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
                        </FormSection>
                    </fieldset>
                    {said && (
                        <InlineNotice variant={said.isError ? 'error' : 'info'} id="comparison-new-said">
                            {said.text}
                        </InlineNotice>
                    )}
                    {waiting && (
                        <InlineNotice variant="info" id="comparison-new-waiting">
                            {t(`waiting.${waiting}`, { time: '' })}
                        </InlineNotice>
                    )}
                    <div className="flex flex-wrap gap-compact">
                        <Button type="submit" variant="primary" loading={busy} disabled={busy} id="comparison-make">
                            {t('form.make')}
                        </Button>
                        {busy && (
                            <Button variant="ghost" onClick={stop} id="comparison-stop">
                                {t('form.stop')}
                            </Button>
                        )}
                    </div>
                </form>
            )}
        </div>
    );
}
