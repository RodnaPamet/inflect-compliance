'use client';

/**
 * The PM module's settings → Time tracking (Islestone module A20c; Islestone's
 * `components/settings/TimeTrackingSettings.tsx`, sub-phases 3.4c and 3.4d,
 * same licensor; its owner decisions 268, 269 and 272 to 274): whether
 * members' weeks need approval and which recipient list hears of a submitted
 * one, and, for a person who may see rates, the workspace's currency, its rate
 * and the members' rates.
 *
 * What is offered is the settings' own `viewer` and `rates`, both asked on the
 * server; nothing here asks a role or a key.
 */
import { useLocale, useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';

import { DashboardLayout } from '@/components/layout/DashboardLayout';
import type { PageHeaderBack } from '@/components/layout/PageHeader';
import { useAllUsableRecipientLists } from '@/components/pm/recipient-lists/use-recipient-lists';
import { RateHistory, rateOn, ratesOf } from '@/components/pm/time/RateHistory';
import { useBillableRates, useTimeSettings, useTimesheetWrites } from '@/components/pm/time/use-timesheets';
import { memberLabel, useAwayWords, useMembers } from '@/components/pm/work-items/data/use-work-config';
import { Combobox } from '@/components/ui/combobox';
import { useToast } from '@/components/ui/hooks';
import { Switch } from '@/components/ui/switch';
import { formatMinorAmount } from '@/lib/pm/time/money';
import type { TimeSettingsData } from '@/lib/pm/time/timesheets';
import { Card } from '@inflect/ui/components/ui/card';
import { Heading } from '@inflect/ui/components/ui/typography';
import { WhoMayChange } from './WhoMayChange';

type Save = (input: { approvalRequired?: boolean; approvalRecipientListId?: string | null; currency?: string }) => Promise<void>;

export function TimeTrackingSettings({ rates, back }: { rates: boolean; back?: PageHeaderBack }) {
    const t = useTranslations('modules.pm.settings.timeTracking');
    const { data, error } = useTimeSettings();
    const writes = useTimesheetWrites();
    const toast = useToast();

    const save: Save = async (input) => {
        if (!data) return;
        const refused = await writes.saveSettings(input, data.version);
        if (refused) toast.error(refused);
        else toast.success(t('saved'));
    };

    return (
        <DashboardLayout header={{ title: t('title'), description: t('description'), back }} data-testid="pm-time-tracking-settings">
            {data && !data.viewer.manage && <WhoMayChange>{t('readOnly')}</WhoMayChange>}
            {error && (
                <p role="alert" className="text-sm text-content-error">
                    {t('loadFailed')}
                </p>
            )}
            {data && <TimesheetsCard settings={data} onSave={save} />}
            {data && rates && <RatesCard settings={data} onSave={save} />}
        </DashboardLayout>
    );
}

function TimesheetsCard({ settings, onSave }: { settings: TimeSettingsData; onSave: Save }) {
    const t = useTranslations('modules.pm.settings.timeTracking');
    const { manage } = settings.viewer;
    const lists = useAllUsableRecipientLists(manage);
    const current = settings.approvalRecipientListId;
    const live = (lists.data ?? []).filter((l) => l.projectId === null && !l.archived);
    const options = [
        { value: '', label: t('everyApprover') },
        ...live.map((l) => ({ value: l.id, label: l.name })),
        // A list the picker does not hold stays named: archived, it tells nobody. The lists are not read for a reader.
        ...(current && (!manage || (lists.data && !live.some((l) => l.id === current))) ? [{ value: current, label: manage ? t('listArchived') : t('aList') }] : []),
    ];
    return (
        <Card as="section" aria-labelledby="pm-time-tracking-timesheets" className="space-y-default">
            <Heading level={2} id="pm-time-tracking-timesheets">
                {t('timesheets')}
            </Heading>
            <div className="flex items-start justify-between gap-default">
                <div>
                    <p className="text-sm font-medium text-content-emphasis">{t('approvalRequired')}</p>
                    <p className="text-xs text-content-muted">{t('approvalRequiredHint')}</p>
                </div>
                <Switch id="pm-time-approval-required" checked={settings.approvalRequired} disabled={!manage} onCheckedChange={(v) => void onSave({ approvalRequired: v })} aria-label={t('approvalRequired')} />
            </div>
            <div className="space-y-tight">
                <p className="text-sm font-medium text-content-emphasis">{t('whoIsTold')}</p>
                <p className="text-xs text-content-muted">{t('whoIsToldHint')}</p>
                <Combobox
                    id="pm-time-approval-list"
                    selected={options.find((o) => o.value === (current ?? '')) ?? null}
                    setSelected={(o) => o && (o.value || null) !== current && void onSave({ approvalRecipientListId: o.value || null })}
                    options={options}
                    disabled={!manage}
                    caret
                    buttonProps={{ 'aria-label': t('whoIsTold') }}
                />
            </div>
        </Card>
    );
}

/** The currencies the browser can name, each by its code and its name in the reader's language. */
function useCurrencyOptions(current: string | null) {
    const locale = useLocale();
    return useMemo(() => {
        const names = new Intl.DisplayNames([locale], { type: 'currency' });
        const codes = new Set([...Intl.supportedValuesOf('currency'), ...(current ? [current] : [])]);
        return [...codes].map((code) => ({ value: code, label: `${code} ${names.of(code) ?? ''}`.trim() }));
    }, [locale, current]);
}

function RatesCard({ settings, onSave }: { settings: TimeSettingsData; onSave: Save }) {
    const t = useTranslations('modules.pm.settings.timeTracking');
    const locale = useLocale();
    const { data: book, error } = useBillableRates();
    const { members, byId } = useMembers();
    const words = useAwayWords();
    const [memberId, setMemberId] = useState<string | null>(null);
    const { currency } = settings;
    const currencyOptions = useCurrencyOptions(currency);
    const memberOptions = members.map((m) => ({ value: m.id, label: memberLabel(m) ?? m.id }));
    const rates = book?.rates ?? [];
    const rated = [...new Set(rates.flatMap((r) => (r.level === 'MEMBER' && r.userId ? [r.userId] : [])))];
    // No name before the members arrive: "a former member" would be untrue of everybody.
    const nameOf = (id: string) => {
        const name = memberLabel(byId.get(id));
        return name ? words(name, byId.get(id)?.away) : members.length === 0 ? '…' : t('formerMember');
    };
    const today = (userId: string): string => {
        const now = book && rateOn(ratesOf(rates, { level: 'MEMBER', userId }), book.today);
        if (!now) return t('notYet');
        return now.hourlyRateMinor === null || !currency ? t('noRate') : formatMinorAmount(now.hourlyRateMinor, currency, locale);
    };

    return (
        <Card as="section" aria-labelledby="pm-time-tracking-rates" className="space-y-default" data-testid="pm-time-tracking-rates">
            <Heading level={2} id="pm-time-tracking-rates">
                {t('rates')}
            </Heading>
            <p className="text-xs text-content-muted">{t('ratesHint')}</p>
            {error && (
                <p role="alert" className="text-sm text-content-error">
                    {t('ratesLoadFailed')}
                </p>
            )}
            <div className="space-y-tight">
                <p className="text-sm font-medium text-content-emphasis">{t('currency')}</p>
                <p className="text-xs text-content-muted">{rates.length > 0 ? t('currencyFixed') : t('currencyHint')}</p>
                <Combobox
                    id="pm-time-currency"
                    selected={currencyOptions.find((o) => o.value === currency) ?? null}
                    setSelected={(o) => o && o.value !== currency && void onSave({ currency: o.value })}
                    options={currencyOptions}
                    disabled={!settings.viewer.currency || !book || rates.length > 0}
                    caret
                    placeholder={t('pickCurrency')}
                    buttonProps={{ 'aria-label': t('currency') }}
                />
            </div>
            {book && (
                <>
                    <div className="space-y-tight">
                        <Heading level={3}>{t('workspaceRate')}</Heading>
                        <RateHistory idPrefix="pm-workspace" scope={{ level: 'WORKSPACE' }} rates={rates} currency={currency} today={book.today} label={t('theWorkspace')} />
                    </div>
                    <div className="space-y-tight">
                        <Heading level={3}>{t('memberRates')}</Heading>
                        <p className="text-xs text-content-muted">{t('memberRatesHint')}</p>
                        {rated.length > 0 && (
                            <ul className="divide-y divide-border-subtle text-sm" aria-label={t('memberRates')}>
                                {rated.map((id) => (
                                    <li key={id} className="flex justify-between gap-default py-1">
                                        <span>{nameOf(id)}</span>
                                        <span className="tabular-nums text-content-muted">{today(id)}</span>
                                    </li>
                                ))}
                            </ul>
                        )}
                        <Combobox
                            id="pm-time-member-rate"
                            selected={memberOptions.find((o) => o.value === memberId) ?? null}
                            setSelected={(o) => setMemberId(o?.value ?? null)}
                            options={memberOptions}
                            caret
                            placeholder={t('pickMember')}
                            buttonProps={{ 'aria-label': t('pickMember') }}
                        />
                        {memberId && <RateHistory key={memberId} idPrefix="pm-member" scope={{ level: 'MEMBER', userId: memberId }} rates={rates} currency={currency} today={book.today} label={nameOf(memberId)} />}
                    </div>
                </>
            )}
        </Card>
    );
}
