'use client';

/**
 * The sales report's filters (Inflect Business P11.2): the period (a
 * relative preset or two days), whose records, the pipeline and the
 * currency. Each change is the whole query the figures, their records and
 * their exports read; the period and the owner are what a person's report
 * remembers between visits.
 */
import { useMemo, useState } from 'react';
import { Card } from '@/components/ui/card';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { DateRangePicker } from '@/components/ui/date-picker/date-range-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import type { DateRangeValue } from '@/components/ui/date-picker/types';
import { FormField } from '@/components/ui/form-field';
import { useTenantMembers } from '@/components/ui/user-combobox';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { useCrmT } from '../_shared/use-crm-ui';
import {
    REPORT_MAX_DAYS,
    REPORT_PERIOD_PRESETS,
    customPeriodRefusal,
    type CrmReportQuery,
    type ReportPeriodPreset,
} from './report-ui';

export interface ReportPipelineOption {
    id: string;
    name: string;
    isDefault: boolean;
}

/** A Combobox option value standing for "no filter" (an option needs a value). */
const ANY = '_any';
const CUSTOM = 'custom';

function withoutPeriodDays(q: CrmReportQuery): CrmReportQuery {
    const next = { ...q };
    delete next.from;
    delete next.to;
    return next;
}

export function ReportFilters({
    query,
    onChange,
    pipelines,
    currencies,
}: {
    query: CrmReportQuery;
    onChange: (next: CrmReportQuery) => void;
    pipelines: readonly ReportPipelineOption[];
    /** The currencies the report holds; the one filtered on is offered too. */
    currencies: readonly string[];
}) {
    const t = useCrmT();
    const { tenantSlug } = useTenantContext();
    const roster = useTenantMembers(tenantSlug);
    const [choosingRange, setChoosingRange] = useState(query.period === 'custom');
    const [rangeError, setRangeError] = useState<string | null>(null);

    const periodOptions = useMemo<ComboboxOption[]>(
        () => [
            ...(Object.keys(REPORT_PERIOD_PRESETS) as ReportPeriodPreset[]).map((p) => ({ value: p, label: t(`crm.reports.period.${p}`) })),
            { value: CUSTOM, label: t('crm.reports.period.custom') },
        ],
        [t],
    );
    const ownerOptions = useMemo<ComboboxOption[]>(() => {
        const members = (roster.data ?? []).map((m) => ({ value: m.id, label: m.name?.trim() || m.email || t('crm.common.unknownMember') }));
        const known = new Set(members.map((m) => m.value));
        const extra = query.owner && !['me', 'none'].includes(query.owner) && !known.has(query.owner)
            ? [{ value: query.owner, label: t('crm.common.unknownMember') }]
            : [];
        return [
            { value: ANY, label: t('crm.reports.filters.ownerAny') },
            { value: 'me', label: t('crm.reports.filters.ownerMe') },
            { value: 'none', label: t('crm.reports.filters.ownerNone') },
            ...members,
            ...extra,
        ];
    }, [roster.data, query.owner, t]);
    const pipelineOptions = useMemo<ComboboxOption[]>(
        () => [{ value: ANY, label: t('crm.reports.filters.pipelineAny') }, ...pipelines.map((p) => ({ value: p.id, label: p.name }))],
        [pipelines, t],
    );
    const currencyOptions = useMemo<ComboboxOption[]>(() => {
        const all = new Set(currencies);
        if (query.currency) all.add(query.currency);
        return [{ value: ANY, label: t('crm.reports.filters.currencyAny') }, ...[...all].map((c) => ({ value: c, label: c }))];
    }, [currencies, query.currency, t]);

    const periodValue = choosingRange ? CUSTOM : query.period;
    const range: DateRangeValue = query.period === 'custom' ? { from: parseYMD(query.from), to: parseYMD(query.to) } : { from: null, to: null };

    function choosePeriod(value: string | undefined) {
        setRangeError(null);
        if (value === CUSTOM) {
            setChoosingRange(true);
            return;
        }
        if (value && value in REPORT_PERIOD_PRESETS) {
            setChoosingRange(false);
            onChange({ ...withoutPeriodDays(query), period: value as ReportPeriodPreset });
        }
    }

    function chooseRange(next: DateRangeValue) {
        const from = toYMD(next.from);
        const to = toYMD(next.to);
        if (!from || !to) return;
        const refusal = customPeriodRefusal(from, to);
        if (refusal) {
            setRangeError(t('crm.reports.filters.rangeTooLong', { days: REPORT_MAX_DAYS }));
            return;
        }
        setRangeError(null);
        onChange({ ...query, period: 'custom', from, to });
    }

    function choose(key: 'owner' | 'pipeline' | 'currency', value: string | undefined) {
        const next: CrmReportQuery = { ...query };
        if (!value || value === ANY) delete next[key];
        else next[key] = value;
        onChange(next);
    }

    return (
        <Card density="compact" id="crm-report-filters">
            <div className="grid grid-cols-1 gap-default sm:grid-cols-2 xl:grid-cols-4">
                <FormField label={t('crm.reports.filters.period')} description={t('crm.reports.filters.periodDesc')} error={rangeError ?? undefined}>
                    <div className="space-y-tight">
                        <Combobox
                            hideSearch
                            id="crm-report-period"
                            options={periodOptions}
                            selected={periodOptions.find((o) => o.value === periodValue) ?? null}
                            setSelected={(o) => choosePeriod(o?.value)}
                            matchTriggerWidth
                            buttonProps={{ className: 'w-full' }}
                            caret
                        />
                        {choosingRange && (
                            <DateRangePicker
                                id="crm-report-range"
                                aria-label={t('crm.reports.filters.period')}
                                className="w-full"
                                align="start"
                                placeholder={t('crm.reports.filters.rangePlaceholder')}
                                value={range}
                                onChange={chooseRange}
                                clearable={false}
                                showYearNavigation
                            />
                        )}
                    </div>
                </FormField>
                <FormField label={t('crm.reports.filters.owner')}>
                    <Combobox
                        id="crm-report-owner"
                        options={ownerOptions}
                        selected={ownerOptions.find((o) => o.value === (query.owner ?? ANY)) ?? null}
                        setSelected={(o) => choose('owner', o?.value)}
                        matchTriggerWidth
                        buttonProps={{ className: 'w-full' }}
                        caret
                    />
                </FormField>
                <FormField label={t('crm.reports.filters.pipeline')} description={t('crm.reports.filters.pipelineDesc')}>
                    <Combobox
                        hideSearch
                        id="crm-report-pipeline"
                        options={pipelineOptions}
                        selected={pipelineOptions.find((o) => o.value === (query.pipeline ?? ANY)) ?? null}
                        setSelected={(o) => choose('pipeline', o?.value)}
                        matchTriggerWidth
                        buttonProps={{ className: 'w-full' }}
                        caret
                    />
                </FormField>
                <FormField label={t('crm.reports.filters.currency')} description={t('crm.reports.filters.currencyDesc')}>
                    <Combobox
                        hideSearch
                        id="crm-report-currency"
                        options={currencyOptions}
                        selected={currencyOptions.find((o) => o.value === (query.currency ?? ANY)) ?? null}
                        setSelected={(o) => choose('currency', o?.value)}
                        matchTriggerWidth
                        buttonProps={{ className: 'w-full' }}
                        caret
                    />
                </FormField>
            </div>
        </Card>
    );
}
