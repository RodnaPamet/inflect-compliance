'use client';

/**
 * The person's own "Calendar sync" section on the notification preferences
 * (Islestone module A18c; Islestone's `CalendarSyncSection.tsx`, sub-phases
 * 3.3b and 3.3c, same licensor; its ADR 0011 §5, owner decisions 229, 232, 235
 * and 239). It says what leaves (titles, due dates and links of the person's
 * open items, and their projects' milestones, in a calendar called Inflect),
 * offers a provider only where the server says so, shows the state of the work
 * items in each calendar, and offers "Resync", "Recreate" and taking them out
 * (through the undo toast). The calendar connection is one for the whole product
 * (owner decision 825): a person who has their compliance deadlines in a calendar
 * adds the work items to it without signing in again. Someone who may not edit
 * work items has a read-only feed and is told so. The page shows the section only to a person the server admits
 * (`pm_work_items.view`, the deployment's switch open).
 */
import { useTranslations } from 'next-intl';

import type { CalendarConnectOutcome } from '@/app-layer/usecases/module-calendar';
import { Button } from '@/components/ui/button';
import type { CalendarProviderName, MyCalendarSyncView } from '@/lib/pm/calendar-sync/types';
import { Card } from '@inflect/ui/components/ui/card';
import { Heading } from '@inflect/ui/components/ui/typography';

import { useMyCalendarSync } from './use-calendar-sync';

/** What coming back from the provider can say (Platform's closed set, `CALENDAR_CONNECT_OUTCOMES`), and the text that says it here. */
const OUTCOME_KEY = {
    connected: 'outcome.connected',
    connect_declined: 'outcome.declined',
    provider_error: 'outcome.refused',
    consent_withdrawn: 'outcome.not_authorised',
    consent_required: 'outcome.not_authorised',
    no_refresh_token: 'outcome.no_refresh_token',
    flow_invalid: 'outcome.flow_invalid',
    connect_failed: 'outcome.failed',
    feed_refused: 'outcome.feed_refused',
} as const satisfies Record<CalendarConnectOutcome, `outcome.${string}`>;

const isOutcome = (value: string | null): value is CalendarConnectOutcome => value !== null && Object.prototype.hasOwnProperty.call(OUTCOME_KEY, value);

type Acts = Pick<ReturnType<typeof useMyCalendarSync>, 'connect' | 'disconnect' | 'act'>;

export function CalendarSyncSection({ outcome }: { outcome: string | null }) {
    const t = useTranslations('modules.pm.calendarSync.member');
    const { data, error, ...acts } = useMyCalendarSync();

    return (
        <Card as="section" aria-labelledby="pm-calendar-sync-heading" className="space-y-default" data-testid="pm-calendar-sync-section">
            <Heading level={2} id="pm-calendar-sync-heading">
                {t('heading')}
            </Heading>
            <p className="text-sm text-content-muted">{t('whatLeaves')}</p>
            {isOutcome(outcome) && (
                <p role="status" className="text-sm text-content-emphasis">
                    {t(OUTCOME_KEY[outcome])}
                </p>
            )}
            {error && (
                <p role="alert" className="text-sm text-content-error">
                    {t('loadFailed')}
                </p>
            )}
            {data && (
                <>
                    {!data.syncEnabled && <p className="text-sm text-content-muted">{t('syncOff')}</p>}
                    <p className="text-sm text-content-muted">{data.readOnly ? t('readOnly') : t('readBack')}</p>
                    <ul className="space-y-default">
                        {data.providers.map((offer) => (
                            <ProviderRow key={offer.provider} offer={offer} data={data} {...acts} />
                        ))}
                    </ul>
                </>
            )}
        </Card>
    );
}

function ProviderRow({ offer, data, connect, disconnect, act }: { offer: MyCalendarSyncView['providers'][number]; data: MyCalendarSyncView } & Acts) {
    const t = useTranslations('modules.pm.calendarSync.member');
    const { provider, offered, unavailable, account } = offer;
    const names: Record<CalendarProviderName, string> = { GOOGLE: t('google'), MICROSOFT: t('microsoft') };
    const name = names[provider];
    const connection = data.connections.find((c) => c.provider === provider);

    if (!connection) {
        return (
            <li className="space-y-tight">
                <p className="text-sm font-medium text-content-emphasis">{name}</p>
                {offered && account !== 'NONE' && <p className="text-sm text-content-muted">{t(`account.${account}`)}</p>}
                {offered && account !== 'ENDING' && (
                    <Button variant="secondary" text={t(account === 'CONNECTED' ? 'add' : 'connect', { provider: name })} onClick={() => void connect(provider)} />
                )}
                {unavailable && unavailable !== 'SYNC_OFF' && <p className="text-sm text-content-muted">{t(`unavailable.${unavailable}`)}</p>}
            </li>
        );
    }
    const { state, removedInCalendar } = connection;
    const live = state === 'CONNECTED' || state === 'CALENDAR_REMOVED';
    // Said by the workspace's own line where the switch is off.
    const refused = unavailable !== null && unavailable !== 'SYNC_OFF' ? unavailable : null;
    return (
        <li className="space-y-tight">
            <p className="text-sm font-medium text-content-emphasis">{name}</p>
            <p className="text-sm">{t(`state.${state}`)}</p>
            {live && refused && <p className="text-sm text-content-muted">{t(`held.${refused}`)}</p>}
            {state === 'REVOKED' && <p className="text-sm text-content-muted">{t(offered ? 'revokedHelp' : 'revokedNoReconnect')}</p>}
            {state === 'REVOKED' && refused && <p className="text-sm text-content-muted">{t(`unavailable.${refused}`)}</p>}
            {state === 'CALENDAR_REMOVED' && <p className="text-sm text-content-muted">{t('calendarRemovedHelp')}</p>}
            {state === 'CONNECTED' && removedInCalendar > 0 && <p className="text-sm text-content-muted">{t('removedInCalendar', { count: removedInCalendar })}</p>}
            {state === 'CONNECTED' && data.items.inWindow > data.items.limit && (
                <p className="text-sm text-content-muted">{t('capped', { limit: data.items.limit, count: data.items.inWindow })}</p>
            )}
            <div className="flex flex-wrap gap-default">
                {offered && state === 'REVOKED' && <Button variant="secondary" text={t('reconnect', { provider: name })} onClick={() => void connect(provider)} />}
                {offered && state === 'CALENDAR_REMOVED' && <Button variant="secondary" text={t('recreate', { provider: name })} onClick={() => void act(provider, 'recreate')} />}
                {offered && state === 'CONNECTED' && <Button variant="secondary" text={t('resync', { provider: name })} onClick={() => void act(provider, 'resync')} />}
                {live && <Button variant="secondary" text={t('disconnect', { provider: name })} onClick={() => disconnect(provider)} />}
                {state === 'REVOKED' && <Button variant="secondary" text={t('forget', { provider: name })} onClick={() => disconnect(provider, { eventsStay: true })} />}
            </div>
            {provider === 'GOOGLE' && live && <p className="text-xs text-content-muted">{t('googleRemoval')}</p>}
        </li>
    );
}
