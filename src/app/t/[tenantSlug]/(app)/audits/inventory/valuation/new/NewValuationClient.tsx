'use client';

/**
 * WHAT A VALUATION IS MADE WITH (Infleqt Audit 7c): the list, what it is compared with,
 * and what is taken off a price. What the page proposes is said to be a proposal. The
 * costs of selling, the discount and the VAT rate are never proposed, because a 0 there
 * is a statement of the auditor's. A refusal stands beside the answer it is about, and
 * nothing that was typed is lost.
 */
import { useEffect, useMemo, useState } from 'react';

import { PageHeader } from '@/components/layout/PageHeader';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { EmptyState } from '@/components/ui/empty-state';
import { FormField } from '@/components/ui/form-field';
import { FormSection } from '@/components/ui/form-section';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { TextLink } from '@/components/ui/text-link';
import { ToggleGroup } from '@/components/ui/toggle-group';
import type { InventoryFacetsView } from '@/app-layer/usecases/audit-inventory';
import type { RunsView } from '@/app-layer/usecases/audit-inventory-runs';
import { ANSWERS, answersOf, readDays, readPercent, readSmallest, type Answer } from '@/lib/audit-inventory/valuation-form';
import { GROUPS_CHOSEN_MAX, LATER_DAYS_MAX, PROPOSED, proposedDays, type SellingChoice } from '@/lib/audit-inventory/valuation';
import { toMillionths } from '@/lib/audit-datasets/kinds';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useUnsavedChangesWarning, useUnsavedNavigationGuard } from '@/lib/hooks/use-unsaved-changes-warning';
import { extractMutationError } from '@/lib/mutations';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';

import { AuditPicker, useAuditChoice } from '../../../datasets/_components/AuditPicker';
import { datasetsHref, refusedBecause, wholeChoice } from '../../../datasets/_components/dataset-ui';
import { askHref, facetsPath } from '../../_components/inventory-ui';
import { newValuationHref, useValuationCrumbs, useValuationWords, valuationHref, valuationsPath } from '../_components/valuation-ui';
import { FileChoice, Ways } from './Choices';
import { useMake } from './use-make';

type From = SellingChoice['from'] | 'NONE';

/** Where the focus goes when an answer is missing or refused. */
const FIELD: Record<Answer, string> = {
    list: 'valuation-list', groups: 'valuation-groups', from: 'valuation-from', sellingData: 'valuation-selling-data', sellingVat: 'valuation-selling-vat', discount: 'valuation-discount', laterDays: 'valuation-later-days', days: 'valuation-first-day',
    smallestShare: 'valuation-smallest-share', sellingCost: 'valuation-selling-cost', completionCost: 'valuation-completion-cost', purchaseData: 'valuation-purchase-data', includesVat: 'valuation-includes-vat', purchaseVat: 'valuation-purchase-vat',
    smallestAmount: 'valuation-smallest-amount', smallestPercent: 'valuation-smallest-percent',
};
/** A group of answers takes the focus at its first one. */
function focusOn(id: string) {
    const at = document.getElementById(id);
    const inside = at?.getAttribute('role') === 'radiogroup' ? at.querySelector<HTMLElement>('[role="radio"]') : at;
    inside?.focus();
}
/** A group of goods as the picker keeps it: what has none is told apart from one that is called so. */
const keyOf = (group: string | null) => (group === null ? '-' : `=${group}`);
const groupOf = (key: string) => (key === '-' ? null : key.slice(1));

export function NewValuationClient({ tenantSlug, initialAuditId, initialListId }: { tenantSlug: string; initialAuditId?: string; initialListId?: string }) {
    const words = useValuationWords();
    const { t, tInventory, tData, number, decimal, day, clock } = words;
    const push = useGuardedPush();
    const { audits, auditId, choose, error: auditsFailed } = useAuditChoice(initialAuditId, (id) => newValuationHref(tenantSlug, id), true);
    const crumbs = useValuationCrumbs(tenantSlug, auditId ? { id: auditId } : undefined);
    // Not read again by itself: what somebody imports meanwhile would change the choice under the person's hands.
    const view = useTenantSWR<RunsView>(auditId ? valuationsPath(auditId) : null, { keepPreviousData: false, revalidateOnFocus: false, revalidateOnReconnect: false });
    const choices = view.data?.choices;
    const { make, busy, waiting, stop } = useMake();

    const [listId, setListId] = useState(initialListId);
    const [groups, setGroups] = useState<readonly string[]>([]);
    const [chosenFrom, setFrom] = useState<From | null>(null);
    const [priceId, setPriceId] = useState<string>();
    const [salesId, setSalesId] = useState<string>();
    const [sellingVat, setSellingVat] = useState('');
    const [discount, setDiscount] = useState('');
    const [laterUsed, setLaterUsed] = useState<boolean>(PROPOSED.laterUsed);
    const [laterDays, setLaterDays] = useState(String(PROPOSED.laterDays));
    const [chosenDays, setDays] = useState<{ firstDay?: string; lastDay?: string }>({});
    const [smallestShare, setSmallestShare] = useState<string>(PROPOSED.smallestShare);
    const [sellingCost, setSellingCost] = useState('');
    const [completionCost, setCompletionCost] = useState('');
    const [comparesCost, setComparesCost] = useState<boolean | null>(null);
    const [purchaseId, setPurchaseId] = useState<string>();
    const [includesVat, setIncludesVat] = useState<boolean | null>(null);
    const [purchaseVat, setPurchaseVat] = useState('');
    const [smallestAmount, setSmallestAmount] = useState<string>(PROPOSED.smallestAmount);
    const [smallestPercent, setSmallestPercent] = useState<string>(PROPOSED.smallestPercent);
    const [wrong, setWrong] = useState<Partial<Record<Answer, string>>>({});
    const [touched, setTouched] = useState(false);
    /** What is about no answer of the form. */
    const [said, setSaid] = useState<{ text: string; isError: boolean } | null>(null);
    const [madeId, setMadeId] = useState<string | null>(null);

    /** An answer that changes is no longer the one that was refused. */
    const answer = (...of: Answer[]) => {
        setTouched(true);
        setSaid(null);
        setWrong((now) => Object.fromEntries(Object.entries(now).filter(([one]) => !of.includes(one as Answer))));
    };
    const usable = <T extends { why: unknown }>(files: readonly T[]) => files.find(({ why }) => why === null);
    const pick = <T extends { datasetId: string; why: unknown }>(files: readonly T[], id: string | undefined) => files.find(({ datasetId }) => datasetId === id) ?? usable(files) ?? files[0];
    const list = choices && pick(choices.stockLists, listId);
    const from: From = chosenFrom ?? (choices && usable(choices.priceLists) ? 'PRICE_LIST' : choices && usable(choices.sales) ? 'SALES' : 'NONE');
    const price = from === 'PRICE_LIST' && choices ? pick(choices.priceLists, priceId) : undefined;
    const sales = from === 'SALES' && choices ? pick(choices.sales, salesId) : undefined;
    const beside = price ?? sales;
    const comparing = comparesCost ?? Boolean(choices && usable(choices.purchases));
    const purchase = comparing && choices ? pick(choices.purchases, purchaseId) : undefined;
    const proposed = list && sales ? proposedDays(list.day, sales) : null;
    const days = proposed && { firstDay: chosenDays.firstDay ?? proposed.firstDay, lastDay: chosenDays.lastDay ?? proposed.lastDay };
    const nothing = from === 'NONE' && !comparing;
    const ownOnly = nothing && list?.ownArithmetic === true;

    const facets = useTenantSWR<InventoryFacetsView>(list && list.why === null ? facetsPath(list.datasetId) : null, { keepPreviousData: false, revalidateOnFocus: false, revalidateIfStale: false });
    const groupOptions = useMemo(() => facets.data?.groups.map(({ name, items }) => ({ value: keyOf(name), label: `${words.group(name)}, ${words.items(items)}` })), [facets.data, words]);
    const hasGroups = (facets.data?.groups.length ?? 0) > 1;
    const groupsSaid = groups.map((key) => words.group(groupOf(key))).join(', ');

    useUnsavedChangesWarning(touched && madeId === null);
    useUnsavedNavigationGuard(touched && madeId === null, t('form.leaveConfirm'));
    // After the guard above has let go.
    useEffect(() => {
        if (madeId !== null) push(valuationHref(tenantSlug, madeId));
    }, [madeId, push, tenantSlug]);

    const whyNot = (why: string) => (t.has(`form.why.${why}`) ? t(`form.why.${why}`) : tInventory(`why.${why}`));
    const notCovered = (start: string | null, end: string) => (start === null ? t('form.need.daysCoveredTo', { to: day(end) }) : t('form.need.daysCovered', { from: day(start), to: day(end) }));
    /** The answers about the files of the list or the audit before. What was typed stays. */
    const startOver = () => {
        setGroups([]);
        setDays({});
        setWrong({});
        setSaid(null);
    };

    /** What is missing or cannot be read, by answer. */
    function look(): Partial<Record<Answer, string>> {
        const found: Partial<Record<Answer, string>> = {};
        const [ofSelling, ofCompleting] = [readPercent(sellingCost), readPercent(completionCost)];
        const percent = (which: Answer, read: string | null) => read === null && (found[which] = t('form.need.percent'));
        if (!list || list.why !== null) found.list = tInventory(`why.${list?.why ?? 'NO_STOCK_LIST'}`);
        if (groups.length > GROUPS_CHOSEN_MAX) found.groups = t('form.need.groups', { max: number(GROUPS_CHOSEN_MAX) });
        if (nothing && !ownOnly) found.from = t('form.need.nothing');
        if (from !== 'NONE') {
            if (!beside) found.sellingData = t(`form.noneOfThis.${from}`);
            else if (beside.why !== null) found.sellingData = whyNot(beside.why);
            if (beside?.vatIncluded) percent('sellingVat', readPercent(sellingVat));
            percent('sellingCost', ofSelling);
            percent('completionCost', ofCompleting);
            if (ofSelling !== null && ofCompleting !== null && toMillionths(ofSelling) + toMillionths(ofCompleting) >= toMillionths('100')) found.sellingCost = t('form.need.costs');
        }
        if (from === 'PRICE_LIST') {
            percent('discount', readPercent(discount));
            if (readDays(laterDays, LATER_DAYS_MAX) === null) found.laterDays = t('form.need.laterDays', { max: number(LATER_DAYS_MAX) });
        }
        if (days && sales) {
            if (days.firstDay > days.lastDay) found.days = t('form.need.days');
            else if (days.lastDay > sales.periodEnd || (sales.periodStart !== null && days.firstDay < sales.periodStart)) found.days = notCovered(sales.periodStart, sales.periodEnd);
            percent('smallestShare', readPercent(smallestShare));
        }
        if (comparing) {
            if (!purchase) found.purchaseData = t('form.purchasesMissing');
            else if (purchase.why !== null) found.purchaseData = whyNot(purchase.why);
            if (includesVat === null) found.includesVat = t('form.need.includesVat');
            if (includesVat) percent('purchaseVat', readPercent(purchaseVat));
        }
        if (readSmallest(smallestAmount) === null) found.smallestAmount = t('form.need.amount');
        percent('smallestPercent', readPercent(smallestPercent));
        return found;
    }
    function show(found: Partial<Record<Answer, string>>) {
        setWrong(found);
        const first = ANSWERS.find((one) => found[one]);
        if (first) focusOn(FIELD[first]);
    }

    function body() {
        const shared = { sellingCost: readPercent(sellingCost), completionCost: readPercent(completionCost), vatRate: beside?.vatIncluded ? readPercent(sellingVat) : null };
        return {
            auditId,
            procedure: 'VALUATION',
            datasetId: list!.datasetId,
            groups: groups.length === 0 ? null : groups.map(groupOf),
            selling: price
                ? { from: 'PRICE_LIST', datasetId: price.datasetId, ...shared, discount: readPercent(discount), later: { days: readDays(laterDays, LATER_DAYS_MAX), used: laterUsed } }
                : sales
                  ? { from: 'SALES', datasetId: sales.datasetId, ...shared, ...days, smallestShare: readPercent(smallestShare) }
                  : null,
            purchases: purchase ? { datasetId: purchase.datasetId, includesVat, vatRate: includesVat ? readPercent(purchaseVat) : null } : null,
            smallest: { amount: readSmallest(smallestAmount), percent: readPercent(smallestPercent) },
        };
    }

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
        const text = because?.reason === 'SALES_DAYS_NOT_COVERED' ? notCovered(because.from as string | null, String(because.to)) : words.refusal(outcome.refused);
        const about = because ? answersOf(because) : [];
        if (about.length === 0) return setSaid({ text, isError: true });
        show(Object.fromEntries(about.map((one) => [one, text])));
    }

    const failed = auditsFailed ?? (view.data ? undefined : view.error);
    const named = (files: ReadonlyArray<{ datasetId: string; label: string; periodStart?: string | null; periodEnd?: string; day?: string }>) =>
        files.map(({ datasetId, label, periodStart, periodEnd, day: on }) => ({ datasetId, label: `${label}, ${on ? day(on) : periodStart ? `${day(periodStart)} – ${day(periodEnd!)}` : day(periodEnd!)}` }));
    const noneAtAll = choices !== undefined && choices.priceLists.length === 0 && choices.sales.length === 0;

    return (
        <div className="space-y-section" id="valuation-new-page">
            <PageHeader back={{ smart: true }} breadcrumbs={[...crumbs, { label: t('form.crumb') }]} title={t('form.title')} description={t('form.description')} />
            {audits?.length === 0 ? (
                <EmptyState title={tData('list.noAuditsTitle')} description={t('form.needsOpenAudit')} primaryAction={{ label: tData('list.toAudits'), href: `/t/${tenantSlug}/audits` }} />
            ) : (
                <AuditPicker
                    audits={audits}
                    auditId={auditId}
                    onChoose={(id) => {
                        choose(id);
                        setIncludesVat(null);
                        startOver();
                    }}
                />
            )}
            <InlineNotice variant="info" id="valuation-materials">
                {t('materials')}
            </InlineNotice>
            {failed && (
                <InlineNotice variant="error" id="valuation-new-failed">
                    {extractMutationError(failed, tData('loadFailed'))}
                </InlineNotice>
            )}
            {auditId && !failed && !view.data && <Skeleton className="h-64" />}
            {view.data && !view.data.can.make && (
                <InlineNotice variant="info" id="valuation-new-refused">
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
                                <InlineNotice variant="warning" id="valuation-list-none">
                                    {tInventory('why.NO_STOCK_LIST')} <TextLink href={datasetsHref(tenantSlug, auditId)}>{t('form.toData')}</TextLink>
                                </InlineNotice>
                            ) : (
                                <FileChoice
                                    id="valuation-list"
                                    label={tInventory('list')}
                                    files={named(choices.stockLists)}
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
                                        id="valuation-groups"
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
                            {facets.error && !facets.data && <p className="text-sm text-content-warning">{t('form.groupsFailed')}</p>}
                            {facets.data?.cut && <p className="text-sm text-content-muted">{t('form.groupsCut', { count: number(facets.data.groups.length) })}</p>}
                        </FormSection>

                        <FormSection title={t('form.sellingSection')} description={t('form.sellingText')}>
                            {noneAtAll && (
                                <InlineNotice variant="info" id="valuation-no-prices">
                                    {t('form.noneThere')} <TextLink href={datasetsHref(tenantSlug, auditId)}>{t('form.toData')}</TextLink>. <TextLink href={askHref(tenantSlug, view.data.audit.id, 'PRICES', list?.datasetId)}>{tInventory('askAction.PRICES')}</TextLink>.
                                </InlineNotice>
                            )}
                            <FormField label={t('form.from')} error={wrong.from}>
                                <Ways<From>
                                    id="valuation-from"
                                    label={t('form.from')}
                                    value={from}
                                    onChange={(next) => {
                                        answer('from', 'sellingData', 'sellingVat', 'discount', 'laterDays', 'days', 'smallestShare', 'sellingCost', 'completionCost');
                                        setFrom(next);
                                    }}
                                    ways={(['PRICE_LIST', 'SALES', 'NONE'] as const).map((value) => ({ value, label: t(`form.${value}`), hint: t(`form.fromHint.${value}`) }))}
                                />
                            </FormField>
                            {from !== 'NONE' && (
                                <>
                                    {beside ? (
                                        <FileChoice
                                            id="valuation-selling-data"
                                            label={t(`form.${from}`)}
                                            files={named(from === 'SALES' ? choices.sales : choices.priceLists)}
                                            chosen={beside.datasetId}
                                            error={wrong.sellingData ?? (beside.why ? whyNot(beside.why) : undefined)}
                                            onChoose={(id) => {
                                                answer('sellingData', 'sellingVat', 'days');
                                                if (from === 'SALES') {
                                                    setSalesId(id);
                                                    setDays({});
                                                } else setPriceId(id);
                                            }}
                                        />
                                    ) : (
                                        <p id="valuation-selling-data" tabIndex={-1} className="text-sm text-content-warning">
                                            {t(`form.noneOfThis.${from}`)}
                                        </p>
                                    )}
                                    {price && list && price.periodEnd > list.day && (
                                        <InlineNotice variant="warning" id="valuation-price-list-later">
                                            {t('form.priceListLater', { day: day(price.periodEnd) })}
                                        </InlineNotice>
                                    )}
                                    {days && list && days.firstDay <= list.day && (
                                        <InlineNotice variant="info" id="valuation-days-before">
                                            {t(days.lastDay <= list.day ? 'form.daysBefore' : 'form.daysSomeBefore')}
                                        </InlineNotice>
                                    )}
                                    {beside && (
                                        <p className="text-sm text-content-muted" id="valuation-vat-basis">
                                            {t(beside.vatIncluded ? 'form.withVat' : 'form.withoutVat')}
                                        </p>
                                    )}
                                    {days && sales && proposed && (
                                        <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                                            <FormField
                                                label={t('form.firstDay')}
                                                error={wrong.days}
                                                description={t(sales.periodStart === null ? 'form.daysHintOpen' : 'form.daysHint', { from: day(proposed.firstDay), to: day(proposed.lastDay), first: sales.periodStart === null ? '' : day(sales.periodStart), last: day(sales.periodEnd) })}
                                                required
                                            >
                                                <DatePicker id="valuation-first-day" value={parseYMD(days.firstDay)} onChange={(next) => next && (answer('days'), setDays((now) => ({ ...now, firstDay: toYMD(next)! })))} />
                                            </FormField>
                                            <FormField label={t('form.lastDay')} required>
                                                <DatePicker id="valuation-last-day" value={parseYMD(days.lastDay)} onChange={(next) => next && (answer('days'), setDays((now) => ({ ...now, lastDay: toYMD(next)! })))} />
                                            </FormField>
                                        </div>
                                    )}
                                    <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                                        {beside?.vatIncluded && (
                                            <FormField label={t('form.vatRate')} error={wrong.sellingVat} required>
                                                <Input id="valuation-selling-vat" inputMode="decimal" maxLength={10} autoComplete="off" value={sellingVat} onChange={(e) => (answer('sellingVat'), setSellingVat(e.target.value))} />
                                            </FormField>
                                        )}
                                        {from === 'PRICE_LIST' && (
                                            <FormField label={t('form.discount')} description={t('form.discountHint')} error={wrong.discount} required>
                                                <Input id="valuation-discount" inputMode="decimal" maxLength={10} autoComplete="off" value={discount} onChange={(e) => (answer('discount'), setDiscount(e.target.value))} />
                                            </FormField>
                                        )}
                                        <FormField label={t('form.sellingCost')} description={t('form.sellingCostHint')} error={wrong.sellingCost} required>
                                            <Input id="valuation-selling-cost" inputMode="decimal" maxLength={10} autoComplete="off" value={sellingCost} onChange={(e) => (answer('sellingCost'), setSellingCost(e.target.value))} />
                                        </FormField>
                                        <FormField label={t('form.completionCost')} description={t('form.completionCostHint')} error={wrong.completionCost} required>
                                            <Input id="valuation-completion-cost" inputMode="decimal" maxLength={10} autoComplete="off" value={completionCost} onChange={(e) => (answer('sellingCost', 'completionCost'), setCompletionCost(e.target.value))} />
                                        </FormField>
                                        {from === 'SALES' && (
                                            <FormField label={t('form.smallestShare')} description={t('form.smallestShareHint', { percent: PROPOSED.smallestShare })} error={wrong.smallestShare} required>
                                                <Input id="valuation-smallest-share" inputMode="decimal" maxLength={10} autoComplete="off" value={smallestShare} onChange={(e) => (answer('smallestShare'), setSmallestShare(e.target.value))} />
                                            </FormField>
                                        )}
                                    </div>
                                    {from === 'PRICE_LIST' && (
                                        <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                                            <FormField label={t('form.later')} description={t('form.laterHint')}>
                                                <ToggleGroup
                                                    size="sm"
                                                    ariaLabel={t('form.later')}
                                                    options={[
                                                        { value: 'USED', label: t('form.laterUsed') },
                                                        { value: 'MARKED', label: t('form.laterMarked') },
                                                    ]}
                                                    selected={laterUsed ? 'USED' : 'MARKED'}
                                                    selectAction={(next) => (answer(), setLaterUsed(next === 'USED'))}
                                                />
                                            </FormField>
                                            <FormField label={t('form.laterDays')} description={t('form.laterDaysHint', { days: number(PROPOSED.laterDays) })} error={wrong.laterDays} required>
                                                <Input id="valuation-later-days" inputMode="numeric" maxLength={4} autoComplete="off" value={laterDays} onChange={(e) => (answer('laterDays'), setLaterDays(e.target.value))} />
                                            </FormField>
                                        </div>
                                    )}
                                </>
                            )}
                        </FormSection>

                        <FormSection title={t('form.purchaseSection')}>
                            {choices.purchases.length === 0 ? (
                                <p className="text-sm text-content-muted" id="valuation-no-purchases">
                                    {t('form.purchasesMissing')}
                                </p>
                            ) : (
                                <>
                                    <FormField label={t('form.purchaseQuestion')}>
                                        <Ways
                                            id="valuation-compare-cost"
                                            label={t('form.purchaseQuestion')}
                                            value={comparing ? 'YES' : 'NO'}
                                            onChange={(next) => {
                                                answer('from', 'purchaseData', 'includesVat', 'purchaseVat');
                                                setComparesCost(next === 'YES');
                                            }}
                                            ways={[
                                                { value: 'YES', label: t('form.purchaseYes'), hint: t('form.purchaseYesHint') },
                                                { value: 'NO', label: t('form.purchaseNo'), hint: t('form.purchaseNoHint') },
                                            ]}
                                        />
                                    </FormField>
                                    {comparing && purchase && (
                                        <>
                                            <FileChoice
                                                id="valuation-purchase-data"
                                                label={words.kind('PURCHASE_COSTS')}
                                                files={named(choices.purchases)}
                                                chosen={purchase.datasetId}
                                                error={wrong.purchaseData ?? (purchase.why ? whyNot(purchase.why) : undefined)}
                                                onChoose={(id) => {
                                                    answer('purchaseData', 'includesVat', 'purchaseVat');
                                                    setPurchaseId(id);
                                                    // Of this file it has not been said.
                                                    setIncludesVat(null);
                                                }}
                                            />
                                            <FormField label={t('form.includesVat')} description={purchase.costHeader ? t('form.costHeader', { header: purchase.costHeader }) : t('form.costHeaderMissing')} error={wrong.includesVat} required>
                                                <Ways
                                                    id="valuation-includes-vat"
                                                    label={t('form.includesVat')}
                                                    value={includesVat === null ? null : includesVat ? 'YES' : 'NO'}
                                                    onChange={(next) => {
                                                        answer('includesVat', 'purchaseVat');
                                                        setIncludesVat(next === 'YES');
                                                    }}
                                                    ways={[
                                                        { value: 'YES', label: t('form.yes') },
                                                        { value: 'NO', label: t('form.no') },
                                                    ]}
                                                />
                                            </FormField>
                                            {includesVat !== null && purchase.headerSaysVat !== null && includesVat !== (purchase.headerSaysVat === 'INCLUDED') && (
                                                <InlineNotice variant="warning" id="valuation-cost-header-warning">
                                                    {t(includesVat ? 'form.headerSaysWithout' : 'warning.COST_HEADER_SAYS_VAT')}
                                                </InlineNotice>
                                            )}
                                            {includesVat && (
                                                <FormField label={t('form.vatRate')} error={wrong.purchaseVat} required className="max-w-xl">
                                                    <Input id="valuation-purchase-vat" inputMode="decimal" maxLength={10} autoComplete="off" value={purchaseVat} onChange={(e) => (answer('purchaseVat'), setPurchaseVat(e.target.value))} />
                                                </FormField>
                                            )}
                                        </>
                                    )}
                                </>
                            )}
                            {list && (list.ownArithmetic || nothing) && (
                                <p className="text-sm text-content-muted" id="valuation-own">
                                    {t(ownOnly ? 'form.ownOnly' : nothing ? 'form.need.nothing' : 'form.ownToo')}
                                </p>
                            )}
                        </FormSection>

                        <FormSection title={t('form.smallestSection')} description={t('form.smallestHint')}>
                            <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                                <FormField label={t('form.smallestAmount', { currency: list?.currency ?? '' })} description={t('form.proposed', { value: decimal(PROPOSED.smallestAmount) })} error={wrong.smallestAmount} required>
                                    <Input id="valuation-smallest-amount" inputMode="decimal" maxLength={40} autoComplete="off" value={smallestAmount} onChange={(e) => (answer('smallestAmount'), setSmallestAmount(e.target.value))} />
                                </FormField>
                                <FormField label={t('form.smallestPercent')} description={t('form.proposed', { value: decimal(PROPOSED.smallestPercent) })} error={wrong.smallestPercent} required>
                                    <Input id="valuation-smallest-percent" inputMode="decimal" maxLength={10} autoComplete="off" value={smallestPercent} onChange={(e) => (answer('smallestPercent'), setSmallestPercent(e.target.value))} />
                                </FormField>
                            </div>
                        </FormSection>
                    </fieldset>
                    {said && (
                        <InlineNotice variant={said.isError ? 'error' : 'warning'} id="valuation-new-said">
                            {said.text}
                        </InlineNotice>
                    )}
                    <div className="flex flex-wrap items-center justify-between gap-default border-t border-border-subtle pt-default">
                        <p className="min-w-0 flex-1 text-sm text-content-muted max-md:basis-full" role="status" id="valuation-new-status">
                            {waiting ? t(`waiting.${waiting}`) : busy ? t('form.working') : Object.keys(wrong).length > 0 ? t('form.stillNeeded') : t('form.cannotChange')}
                        </p>
                        {waiting && (
                            <Button variant="secondary" size="sm" onClick={stop} id="valuation-stop-waiting">
                                {t('waiting.stop')}
                            </Button>
                        )}
                        <Button type="submit" variant="primary" size="sm" loading={busy || madeId !== null} disabled={busy || madeId !== null} id="valuation-make">
                            {t('form.submit')}
                        </Button>
                    </div>
                </form>
            )}
        </div>
    );
}
