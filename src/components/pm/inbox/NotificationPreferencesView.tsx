'use client';

/**
 * The person's own notification preferences (Islestone module A12e;
 * Islestone's `NotificationPreferencesView.tsx`, same licensor; its owner
 * decision 132): one row per kind of notification, with the bell on or off
 * and email off, at once or in the daily digest. Everything shown comes from
 * the server: the choices each kind offers, the person's choice or the
 * default, and where the workspace's settings cap it, as a disabled control
 * with the reason. A change is saved at once. Calendar sync's section (A18c) is
 * its own part, loaded only where the server offers it, and so is the way to the
 * person's linked accounts (A38d).
 */
import type { EmailDelivery } from '@prisma/client';
import { useTranslations } from 'next-intl';
import dynamic from 'next/dynamic';

import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { Switch } from '@/components/ui/switch';
import { PREFERENCE_RULES, type PreferenceRowData, type PreferencesData } from '@/lib/modules/pm/notification-preferences';

import { useNotificationPreferences } from './use-notification-preferences';

const CalendarSyncSection = dynamic(() => import('@/components/pm/calendar-sync/CalendarSyncSection').then((m) => m.CalendarSyncSection), { ssr: false });

const ChatAccountsLink = dynamic(() => import('@/components/pm/chat/ChatAccountsLink').then((m) => m.ChatAccountsLink), { ssr: false });

export interface NotificationPreferencesViewProps {
    initial: PreferencesData;
    /** The person may connect a calendar here: what connecting one ended with, if they just came back from it. `null` offers nothing. */
    calendarSync?: { outcome: string | null } | null;
    /** The person may link a Slack account here. */
    linkedAccounts?: boolean;
    back?: { smart: true };
}

export function NotificationPreferencesView({ initial, calendarSync, linkedAccounts, back }: NotificationPreferencesViewProps) {
    const t = useTranslations('modules.pm.inbox');
    const { rows, loadFailed, saving, save } = useNotificationPreferences(initial);

    return (
        <DashboardLayout header={{ title: t('preferences.title'), description: t('preferences.description'), ...(back ? { back } : {}) }} data-testid="pm-notification-preferences">
            {loadFailed && (
                <p role="alert" className="text-sm text-content-error">
                    {t('preferences.loadFailed')}
                </p>
            )}
            <div className="space-y-tight text-sm text-content-muted">
                <p>{t('preferences.digestHelp')}</p>
                <p>{t('preferences.immediateHelp')}</p>
            </div>
            {/* Positioned, so the last column's hidden heading is scrolled with the table and never widens a phone's page. */}
            <div className="relative overflow-x-auto">
                <table className="w-full text-sm" aria-label={t('preferences.tableLabel')}>
                    <thead>
                        <tr className="text-left text-xs text-content-muted">
                            <th scope="col" className="py-2 pr-default font-medium">
                                {t('preferences.col.type')}
                            </th>
                            <th scope="col" className="py-2 pr-default font-medium">
                                {t('preferences.col.inApp')}
                            </th>
                            <th scope="col" className="py-2 pr-default font-medium">
                                {t('preferences.col.email')}
                            </th>
                            <th scope="col" className="py-2 font-medium">
                                <span className="sr-only">{t('preferences.reset')}</span>
                            </th>
                        </tr>
                    </thead>
                    <tbody>
                        {rows.map((row) => (
                            <PreferenceRow key={row.type} row={row} busy={saving === row.type} onSave={save} />
                        ))}
                    </tbody>
                </table>
            </div>
            {calendarSync && <CalendarSyncSection outcome={calendarSync.outcome} />}
            {linkedAccounts && <ChatAccountsLink />}
        </DashboardLayout>
    );
}

function PreferenceRow({ row, busy, onSave }: { row: PreferenceRowData; busy: boolean; onSave: ReturnType<typeof useNotificationPreferences>['save'] }) {
    const t = useTranslations('modules.pm.inbox');
    const label = t(`types.${row.type}`);
    const options = row.emailChoices.map((c) => ({ value: c, label: t(`preferences.email.${c}`) }));
    const shown = row.emailCap ? row.effectiveEmail : row.email;
    // The digest lists most kinds from the bells: turning the bell off turns their daily email off with it.
    const withBell = (on: boolean): EmailDelivery => (!on && row.email === 'DAILY' && PREFERENCE_RULES[row.type].digest === 'bells' ? 'OFF' : row.email);

    return (
        <tr className="border-t border-border-subtle align-top" data-testid={`pm-preference-${row.type}`}>
            <th scope="row" className="py-2 pr-default text-left font-medium text-content-emphasis">
                {label}
                {row.isDefault && <span className="ml-1 text-xs font-normal text-content-muted">({t('preferences.defaultMark')})</span>}
            </th>
            <td className="py-2 pr-default">
                <Switch
                    id={`pm-preference-bell-${row.type}`}
                    checked={row.effectiveInApp}
                    disabled={busy || row.inAppCap === 'WORKSPACE_MUTED'}
                    onCheckedChange={(on) => void onSave({ type: row.type, inApp: on, email: withBell(on) })}
                    aria-label={t('preferences.inAppFor', { type: label })}
                />
                {row.inAppCap && <p className="text-xs text-content-muted">{t(`preferences.cap.${row.inAppCap}`)}</p>}
            </td>
            <td className="py-2 pr-default">
                <div className="max-w-full sm:w-48">
                    <Combobox
                        id={`pm-preference-email-${row.type}`}
                        selected={options.find((o) => o.value === shown) ?? null}
                        setSelected={(o) => {
                            if (o && o.value !== row.email) void onSave({ type: row.type, inApp: row.inApp, email: o.value as EmailDelivery });
                        }}
                        options={options}
                        disabled={busy || row.emailCap === 'WORKSPACE_EMAIL_OFF' || options.length === 1}
                        caret
                        hideSearch
                        buttonProps={{ 'aria-label': t('preferences.emailFor', { type: label }) }}
                    />
                </div>
                {row.emailCap && <p className="text-xs text-content-muted">{t(`preferences.cap.${row.emailCap}`)}</p>}
            </td>
            <td className="py-2">
                {!row.isDefault && (
                    <Button variant="ghost" size="sm" text={t('preferences.reset')} aria-label={t('preferences.resetFor', { type: label })} disabled={busy} onClick={() => void onSave({ type: row.type, reset: true })} />
                )}
            </td>
        </tr>
    );
}
