'use client';

/**
 * The PM module's settings → Guests (Islestone module 8.4g): whether projects of this
 * workspace may let in people of other companies, the levels a project may give them, and
 * how many there are of how many there may be. Only an Owner of the module changes it. A
 * guest is let in, changed and shown out on the page of each project's people.
 *
 * Turning it off is asked twice, though it can be taken back: it shuts everybody out at once.
 */
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useSWRConfig } from 'swr';

import { DashboardLayout } from '@/components/layout/DashboardLayout';
import type { PageHeaderBack } from '@/components/layout/PageHeader';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useToast } from '@/components/ui/hooks';
import { Switch } from '@/components/ui/switch';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { PM_GUEST_LEVELS, type PmGuestLevel } from '@/lib/modules/pm/contract/guest-routes';
import { pmSend } from '@/lib/pm/data/api-client';
import type { GuestSettingsData } from '@/lib/pm/guests/types';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { Card } from '@inflect/ui/components/ui/card';
import { Heading } from '@inflect/ui/components/ui/typography';

import { refusalText } from './settings-data';
import { WhoMayChange } from './WhoMayChange';

const PATH = '/pm/guests';

export function GuestsSettings({ open, back }: { /** Whether this deployment has guests. */ open: boolean; back?: PageHeaderBack }) {
    const tGuests = useTranslations('modules.pm.guests.settings');
    const { data, error } = useTenantSWR<GuestSettingsData>(open ? PATH : null);
    return (
        <DashboardLayout header={{ title: tGuests('title'), description: tGuests('description'), back }} data-testid="pm-guests-settings">
            {!open && <p className="text-sm text-content-muted">{tGuests('closed')}</p>}
            {error && !data && (
                <p role="alert" className="text-sm text-content-error">
                    {tGuests('loadFailed')}
                </p>
            )}
            {/* Another version is another form: what somebody else saved meanwhile is what is shown. */}
            {data && <GuestsForm key={data.version} data={data} />}
        </DashboardLayout>
    );
}

function GuestsForm({ data }: { data: GuestSettingsData }) {
    const tForm = useTranslations('modules.pm.guests');
    const toast = useToast();
    const apiUrl = useTenantApiUrl();
    const { mutate } = useSWRConfig();
    const [busy, setBusy] = useState(false);
    const [asking, setAsking] = useState(false);
    const [levels, setLevels] = useState<PmGuestLevel[]>(data.levels);
    const locked = !data.mayChange || busy;

    const save = async (next: { guestsOn: boolean; levels: PmGuestLevel[] }) => {
        setBusy(true);
        try {
            const saved = await pmSend<GuestSettingsData>('PUT', apiUrl(PATH), next, data.version > 0 ? { ifMatch: data.version } : {});
            await mutate(apiUrl(PATH), saved, { revalidate: false });
            toast.success(tForm('settings.saved'));
        } catch (err) {
            toast.error(refusalText(err, tForm('settings.failed')));
            await mutate(apiUrl(PATH));
        } finally {
            setBusy(false);
        }
    };
    const chosen = PM_GUEST_LEVELS.filter((l) => levels.includes(l));

    return (
        <>
            <Card as="section" aria-labelledby="pm-guests-switch-heading" className="space-y-default">
                <Heading level={2} id="pm-guests-switch-heading">
                    {tForm('settings.switchHeading')}
                </Heading>
                <div className="flex items-start justify-between gap-default">
                    <div className="min-w-0 space-y-tight">
                        <p className="text-sm font-medium text-content-emphasis">{tForm('settings.guestsOn')}</p>
                        <p className="text-xs text-content-muted">{tForm('settings.guestsOnHint')}</p>
                        {!data.mayChange && <WhoMayChange className="text-xs text-content-muted">{tForm('settings.ownersOnly')}</WhoMayChange>}
                    </div>
                    <Switch
                        id="pm-guests-on"
                        checked={data.guestsOn}
                        disabled={locked}
                        onCheckedChange={(guestsOn) => (guestsOn || data.used === 0 ? void save({ guestsOn, levels: data.levels }) : setAsking(true))}
                        aria-label={tForm('settings.guestsOn')}
                    />
                </div>
                <p className="text-sm text-content-muted">
                    {tForm('settings.used', { used: data.used, max: data.max })} {tForm('settings.usedElsewhere')}
                </p>
            </Card>
            <Card as="section" aria-labelledby="pm-guests-levels-heading" className="space-y-default">
                <Heading level={2} id="pm-guests-levels-heading">
                    {tForm('settings.levelsHeading')}
                </Heading>
                <ul className="space-y-tight">
                    {PM_GUEST_LEVELS.map((l) => (
                        <li key={l} className="flex items-start gap-tight">
                            <Checkbox
                                id={`pm-guests-level-${l}`}
                                checked={levels.includes(l)}
                                disabled={locked}
                                aria-describedby={`pm-guests-level-${l}-says`}
                                onCheckedChange={(on) => setLevels(on === true ? [...levels, l] : levels.filter((x) => x !== l))}
                            />
                            <div className="min-w-0">
                                <label htmlFor={`pm-guests-level-${l}`} className="text-sm text-content-emphasis">
                                    {tForm(`level.${l}`)}
                                </label>
                                <p id={`pm-guests-level-${l}-says`} className="text-xs text-content-muted">
                                    {tForm(`levelSays.${l}`)}
                                </p>
                            </div>
                        </li>
                    ))}
                </ul>
                <p className="text-xs text-content-muted">{tForm(chosen.length === 0 ? 'settings.levelsNeedOne' : 'settings.levelsHint')}</p>
                {data.mayChange && (
                    <Button
                        variant="secondary"
                        text={tForm('settings.save')}
                        loading={busy}
                        disabled={chosen.length === 0 || chosen.join() === data.levels.join()}
                        onClick={() => void save({ guestsOn: data.guestsOn, levels: chosen })}
                    />
                )}
            </Card>
            <ConfirmDialog
                showModal={asking}
                setShowModal={setAsking}
                tone="warning"
                title={tForm('settings.offTitle')}
                description={tForm('settings.offBody')}
                confirmLabel={tForm('settings.turnOff')}
                onConfirm={() => save({ guestsOn: false, levels: data.levels })}
            />
        </>
    );
}
