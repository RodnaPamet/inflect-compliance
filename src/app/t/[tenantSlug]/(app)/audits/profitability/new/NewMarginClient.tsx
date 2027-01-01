'use client';

/**
 * WHAT A MARGIN IS WORKED OUT FROM (Infleqt Audit 8a): the sales, the periods, the VAT they
 * include, and the purchase costs for the lines without a cost. A refusal is said beside the
 * answer it is about, and nothing that was typed is lost.
 */
import { useState } from 'react';

import { PageHeader } from '@/components/layout/PageHeader';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { EmptyState } from '@/components/ui/empty-state';
import { FormField } from '@/components/ui/form-field';
import { FormSection } from '@/components/ui/form-section';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { TextLink } from '@/components/ui/text-link';
import type { MarginRunView, MarginRunsView } from '@/app-layer/usecases/audit-inventory-margin';
import { MARGIN_PERIODS, MARGIN_SHARP_DEFAULT, MARGIN_THIN_DEFAULT, type MarginPeriod } from '@/lib/audit-inventory/margin';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { extractMutationError } from '@/lib/mutations';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';

import { AuditPicker, useAuditChoice } from '../../datasets/_components/AuditPicker';
import { datasetsHref, refusedBecause } from '../../datasets/_components/dataset-ui';
import { FileChoice, Ways } from '../../inventory/valuation/new/Choices';
import { useMake } from '../../inventory/valuation/new/use-make';
import { marginHref, marginsPath, newMarginHref, useMarginCrumbs, useMarginWords } from '../_components/margin-ui';

const NONE = '-';
/** A rate as the schema takes it: up to 99.99, a comma read as the decimal point. */
const rateOf = (typed: string) => {
    const rate = typed.trim().replace(',', '.');
    return /^(?:0|[1-9]\d?)(?:\.\d{1,2})?$/.test(rate) ? rate : null;
};

type Field = 'sales' | 'vatRate' | 'purchases' | 'purchasesVatRate' | 'thinPercent' | 'sharpPoints';

/** A threshold as the server takes it: above nothing, up to two decimals, a point for a comma. */
const thresholdOf = (typed: string, pattern: RegExp): string | null => {
    const value = typed.trim().replace(',', '.');
    return pattern.test(value) && Number(value) > 0 ? value : null;
};
const THIN = /^(?:0|[1-9]\d?)(?:\.\d{1,2})?$/;
const SHARP = /^(?:0|[1-9]\d{0,2})(?:\.\d{1,2})?$/;

export function NewMarginClient({ tenantSlug, initialAuditId, initialSalesId }: { tenantSlug: string; initialAuditId?: string; initialSalesId?: string }) {
    const words = useMarginWords();
    const { t, tData, day } = words;
    const push = useGuardedPush();
    const { audits, auditId, choose, error: auditsFailed } = useAuditChoice(initialAuditId, (id) => newMarginHref(tenantSlug, id), true);
    const crumbs = useMarginCrumbs(tenantSlug, auditId ? { id: auditId } : undefined);
    const view = useTenantSWR<MarginRunsView>(auditId ? marginsPath(auditId) : null, { keepPreviousData: false, revalidateOnFocus: false, revalidateOnReconnect: false });
    const choices = view.data?.choices;
    const { make, busy, waiting, stop } = useMake<MarginRunView>();

    const [salesId, setSalesId] = useState(initialSalesId);
    const [period, setPeriod] = useState<MarginPeriod>('MONTH');
    const [vatRate, setVatRate] = useState('');
    const [purchasesId, setPurchasesId] = useState<string>(NONE);
    const [purchasesVat, setPurchasesVat] = useState(false);
    const [purchasesVatRate, setPurchasesVatRate] = useState('');
    const [thinPercent, setThinPercent] = useState(MARGIN_THIN_DEFAULT);
    const [sharpPoints, setSharpPoints] = useState(MARGIN_SHARP_DEFAULT);
    const [wrong, setWrong] = useState<Partial<Record<Field, string>>>({});
    const [said, setSaid] = useState<{ text: string; isError: boolean } | null>(null);

    const usable = choices?.sales.filter(({ why }) => why === null) ?? [];
    const sales = usable.find(({ datasetId }) => datasetId === salesId) ?? (usable.length === 1 ? usable[0] : undefined);
    const purchaseFiles = choices?.purchases.filter(({ why }) => why === null) ?? [];
    const purchases = purchaseFiles.find(({ datasetId }) => datasetId === purchasesId);
    const needsVat = sales?.vatBasis === 'INCLUDED';
    const needsPurchases = sales !== undefined && !sales.hasCost;
    const answer = (field: Field) => setWrong(({ [field]: _gone, ...rest }) => rest);

    function look(): Partial<Record<Field, string>> {
        const found: Partial<Record<Field, string>> = {};
        if (!sales) found.sales = t('form.sales');
        if (needsVat && rateOf(vatRate) === null) found.vatRate = t('refused.VAT_RATE_NEEDED');
        if (needsPurchases && !purchases) found.purchases = t('refused.NO_COST');
        if (purchases && purchasesVat && rateOf(purchasesVatRate) === null) found.purchasesVatRate = t('refused.VAT_RATE_NEEDED');
        if (thresholdOf(thinPercent, THIN) === null) found.thinPercent = t('form.thinWrong');
        if (thresholdOf(sharpPoints, SHARP) === null) found.sharpPoints = t('form.sharpWrong');
        return found;
    }

    async function send() {
        const found = look();
        setWrong(found);
        if (Object.keys(found).length > 0) {
            document.getElementById(`margin-${Object.keys(found)[0]}`)?.focus();
            return;
        }
        setSaid(null);
        const outcome = await make({
            auditId: view.data!.audit.id,
            procedure: 'MARGIN',
            datasetId: sales!.datasetId,
            period,
            groups: null,
            vatRate: needsVat ? rateOf(vatRate) : null,
            purchases: purchases ? { datasetId: purchases.datasetId, includesVat: purchasesVat, vatRate: purchasesVat ? rateOf(purchasesVatRate) : null } : null,
            thinPercent: thresholdOf(thinPercent, THIN),
            sharpPoints: thresholdOf(sharpPoints, SHARP),
        });
        if ('run' in outcome) return push(marginHref(tenantSlug, outcome.run.id));
        if ('stopped' in outcome) return setSaid({ text: t(outcome.stopped === 'GAVE_UP' ? 'form.gaveUp' : 'form.stopped'), isError: false });
        const because = refusedBecause(outcome.refused) as (Record<string, unknown> & { reason: string }) | null;
        const text = words.refusal(outcome.refused);
        const side = because?.side === 'SALES' ? (because.reason.startsWith('VAT_RATE') ? 'vatRate' : 'sales') : because?.side === 'PURCHASES' ? (because.reason.startsWith('VAT_RATE') ? 'purchasesVatRate' : 'purchases') : null;
        if (side === null) return setSaid({ text, isError: true });
        setWrong({ [side]: text });
    }

    const failed = auditsFailed ?? (view.data ? undefined : view.error);
    const coverage = (start: string | null, end: string) => (start ? `${day(start)} – ${day(end)}` : day(end));

    return (
        <div className="space-y-section" id="margin-new-page">
            <PageHeader back={{ smart: true }} breadcrumbs={crumbs} title={t('form.title')} description={t('form.description')} />
            {audits?.length === 0 ? (
                <EmptyState title={tData('list.noAuditsTitle')} description={t('empty.read')} primaryAction={{ label: tData('list.toAudits'), href: `/t/${tenantSlug}/audits` }} />
            ) : (
                <AuditPicker audits={audits} auditId={auditId} onChoose={choose} />
            )}
            {failed && (
                <InlineNotice variant="error" id="margin-new-failed">
                    {extractMutationError(failed, tData('loadFailed'))}
                </InlineNotice>
            )}
            {auditId && !failed && !view.data && <Skeleton className="h-64" />}
            {view.data && !view.data.can.make && (
                <InlineNotice variant="info" id="margin-new-refused">
                    {view.data.closed ? t('refused.AUDIT_CLOSED') : view.data.why !== null && t.has(`why.${view.data.why}`) ? t(`why.${view.data.why}`) : t('empty.read')}{' '}
                    {view.data.why !== null && !view.data.closed && <TextLink href={datasetsHref(tenantSlug, auditId)}>{tData('list.title')}</TextLink>}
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
                        <FormSection title={t('form.sales')}>
                            <FileChoice
                                id="margin-sales"
                                label={t('form.sales')}
                                files={usable.map(({ datasetId, label, periodStart, periodEnd }) => ({ datasetId, label: `${label}, ${coverage(periodStart, periodEnd)}` }))}
                                chosen={sales?.datasetId}
                                error={wrong.sales}
                                onChoose={(id) => (answer('sales'), setSalesId(id))}
                            />
                            {needsVat && (
                                <FormField label={t('form.vatRate')} description={t('form.vatHint')} error={wrong.vatRate} required className="max-w-xs">
                                    <Input id="margin-vatRate" inputMode="decimal" maxLength={5} autoComplete="off" value={vatRate} onChange={(e) => (answer('vatRate'), setVatRate(e.target.value))} />
                                </FormField>
                            )}
                            <FormField label={t('form.period')}>
                                <Ways<MarginPeriod> id="margin-period" label={t('form.period')} value={period} ways={MARGIN_PERIODS.map((value) => ({ value, label: t(`period.${value}`) }))} onChange={setPeriod} />
                            </FormField>
                        </FormSection>

                        <FormSection title={t('form.purchases')} description={t('form.purchasesHint')}>
                            {needsPurchases && (
                                <InlineNotice variant="info" id="margin-no-cost">
                                    {t('form.costFromPurchasesOnly')}
                                </InlineNotice>
                            )}
                            <FormField label={t('form.purchases')} error={wrong.purchases}>
                                <Ways<string>
                                    id="margin-purchases"
                                    label={t('form.purchases')}
                                    value={purchasesId}
                                    ways={[...(needsPurchases ? [] : [{ value: NONE, label: t('form.withoutPurchases') }]), ...purchaseFiles.map(({ datasetId, label, periodStart, periodEnd }) => ({ value: datasetId, label, hint: coverage(periodStart, periodEnd) }))]}
                                    onChange={(next) => (answer('purchases'), setPurchasesId(next))}
                                />
                            </FormField>
                            {purchases && (
                                <div className="space-y-default">
                                    <label className="flex min-h-11 cursor-pointer items-center gap-compact text-sm text-content-default">
                                        <Checkbox id="margin-purchases-vat" checked={purchasesVat} onCheckedChange={(on) => (answer('purchasesVatRate'), setPurchasesVat(on === true))} />
                                        {t('form.purchasesIncludeVat')}
                                    </label>
                                    {purchasesVat && (
                                        <FormField label={t('form.purchasesVatRate')} error={wrong.purchasesVatRate} required className="max-w-xs">
                                            <Input id="margin-purchasesVatRate" inputMode="decimal" maxLength={5} autoComplete="off" value={purchasesVatRate} onChange={(e) => (answer('purchasesVatRate'), setPurchasesVatRate(e.target.value))} />
                                        </FormField>
                                    )}
                                </div>
                            )}
                        </FormSection>
                        <FormSection title={t('form.exceptions')} description={t('form.exceptionsHint')}>
                            <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                                <FormField label={t('form.thinPercent')} description={t('form.thinHint')} error={wrong.thinPercent} required>
                                    <Input id="margin-thinPercent" inputMode="decimal" maxLength={5} autoComplete="off" value={thinPercent} onChange={(e) => (answer('thinPercent'), setThinPercent(e.target.value))} />
                                </FormField>
                                <FormField label={t('form.sharpPoints')} description={t('form.sharpHint')} error={wrong.sharpPoints} required>
                                    <Input id="margin-sharpPoints" inputMode="decimal" maxLength={6} autoComplete="off" value={sharpPoints} onChange={(e) => (answer('sharpPoints'), setSharpPoints(e.target.value))} />
                                </FormField>
                            </div>
                        </FormSection>
                    </fieldset>
                    {said && (
                        <InlineNotice variant={said.isError ? 'error' : 'info'} id="margin-new-said">
                            {said.text}
                        </InlineNotice>
                    )}
                    {waiting && (
                        <InlineNotice variant="info" id="margin-new-waiting">
                            {t(`form.waiting.${waiting}`)}
                        </InlineNotice>
                    )}
                    <div className="flex flex-wrap gap-compact">
                        <Button type="submit" variant="primary" loading={busy} disabled={busy} id="margin-make">
                            {busy ? t('form.making') : t('form.make')}
                        </Button>
                        {busy && (
                            <Button variant="ghost" onClick={stop} id="margin-stop">
                                {t('form.stop')}
                            </Button>
                        )}
                    </div>
                </form>
            )}
        </div>
    );
}
