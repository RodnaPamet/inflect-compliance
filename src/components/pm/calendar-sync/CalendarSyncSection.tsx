'use client';

/**
 * The person's own "Calendar sync" section on the notification preferences
 * (Islestone module A18c; Islestone's `CalendarSyncSection.tsx`, sub-phases
 * 3.3b and 3.3c, same licensor; its ADR 0011 §5, owner decisions 229, 232, 235
 * and 239). It says what leaves (titles, due dates and links of the person's
 * open items, and their projects' milestones, in a calendar called Islestone),
 * offers a provider only where the server says so, shows each connection's
 * state, and offers "Resync", "Recreate" and Disconnect (through the undo
 * toast). Someone who may not edit work items has a read-only feed and is told
 * so. The page shows the section only to a person the server admits
 * (`pm_work_items.view`, the deployment's switch open).
 */
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import type { CalendarProviderName, MyCalendarSyncView } from '@/lib/pm/calendar-sync/types';
import { Card } from '@inflect/ui/components/ui/card';
import { Heading } from '@inflect/ui/components/ui/typography';

import { useMyCalendarSync } from './use-calendar-sync';

const OUTCOMES = ['connected', 'declined', 'failed', 'sync_off', 'not_authorised', 'no_refresh_token', 'refused', 'read_only'] as const;

type Acts = Pick<ReturnType<typeof useMyCalendarSync>, 'connect' | 'disconnect' | 'act'>;

export function CalendarSyncSection({ outcome }: { outcome: string | null }) {
    const t = useTranslations('modules.pm.calendarSync.member');
    const { data, error, ...acts } = useMyCalendarSync();
    const shown = OUTCOMES.find((o) => o === outcome);

    return (
        <Card as="section" aria-labelledby="pm-calendar-sync-heading" className="space-y-default" data-testid="pm-calendar-sync-section">
            <Heading level={2} id="pm-calendar-sync-heading">
                {t('heading')}
            </Heading>
            <p className="text-sm text-content-muted">{t('whatLeaves')}</p>
            {shown && (
                <p role="status" className="text-sm text-content-emphasis">
                    {t(`outcome.${shown}`)}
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
    const { provider, offered, unavailable } = offer;
    const names: Record<CalendarProviderName, string> = { GOOGLE: t('google'), MICROSOFT: t('microsoft') };
    const name = names[provider];
    const connection = data.connections.find((c) => c.provider === provider);

    if (!connection) {
        return (
            <li className="space-y-tight">
                <p className="text-sm font-medium text-content-emphasis">{name}</p>
                {offered && <Button variant="secondary" text={t('connect', { provider: name })} onClick={() => void connect(provider)} />}
                {unavailable && unavailable !== 'SYNC_OFF' && <p className="text-sm text-content-muted">{t(`unavailable.${unavailable}`)}</p>}
            </li>
        );
    }
    const { state, removedInCalendar } = connection;
    return (
        <li className="space-y-tight">
            <p className="text-sm font-medium text-content-emphasis">{name}</p>
            <p className="text-sm">{t(`state.${state}`)}</p>
            {state === 'REVOKED' && <p className="text-sm text-content-muted">{t('revokedHelp')}</p>}
            {state === 'CALENDAR_REMOVED' && <p className="text-sm text-content-muted">{t('calendarRemovedHelp')}</p>}
            {state === 'CONNECTED' && removedInCalendar > 0 && <p className="text-sm text-content-muted">{t('removedInCalendar', { count: removedInCalendar })}</p>}
            {state === 'CONNECTED' && data.items.inWindow > data.items.limit && (
                <p className="text-sm text-content-muted">{t('capped', { limit: data.items.limit, count: data.items.inWindow })}</p>
            )}
            <div className="flex flex-wrap gap-default">
                {offered && state === 'REVOKED' && <Button variant="secondary" text={t('reconnect', { provider: name })} onClick={() => void connect(provider)} />}
                {offered && state === 'CALENDAR_REMOVED' && <Button variant="secondary" text={t('recreate', { provider: name })} onClick={() => void act(provider, 'recreate')} />}
                {offered && state === 'CONNECTED' && <Button variant="secondary" text={t('resync', { provider: name })} onClick={() => void act(provider, 'resync')} />}
                {state !== 'DISCONNECTING' && <Button variant="secondary" text={t('disconnect', { provider: name })} onClick={() => disconnect(provider)} />}
            </div>
            {provider === 'GOOGLE' && state !== 'DISCONNECTING' && <p className="text-xs text-content-muted">{t('googleRemoval')}</p>}
        </li>
    );
}
