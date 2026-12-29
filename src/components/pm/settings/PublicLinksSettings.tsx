'use client';

/**
 * The PM module's settings → Public links (Islestone module 8.4e): the workspace's switch,
 * which only an Owner of the module changes, and every roadmap and page that anyone with
 * its address can open now, with its last day, who made it and when it was last opened.
 * An address is never here: it was shown once, to whoever made it. A link is ended where
 * it was made, on the project's or the page's own page, which its name leads to.
 *
 * Turning the switch off ends every link and is asked twice, because no link comes back.
 */
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useSWRConfig } from 'swr';

import { DashboardLayout } from '@/components/layout/DashboardLayout';
import type { PageHeaderBack } from '@/components/layout/PageHeader';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useToast } from '@/components/ui/hooks';
import { Switch } from '@/components/ui/switch';
import { TextLink } from '@/components/ui/text-link';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { pmSend } from '@/lib/pm/data/api-client';
import type { ListedPublicLink, PublicLinkSettingsData } from '@/lib/pm/public-links/types';
import { useTenantApiUrl, useTenantHref } from '@/lib/tenant-context-provider';
import { Card } from '@inflect/ui/components/ui/card';
import { Heading } from '@inflect/ui/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';

import { refusalText } from './settings-data';
import { WhoMayChange } from './WhoMayChange';

const PATH = '/pm/public-links';

export function PublicLinksSettings({ open, back }: { /** Whether this deployment has public links. */ open: boolean; back?: PageHeaderBack }) {
    const tLinks = useTranslations('modules.pm.publicLinks.settings');
    // The dialog's button through the catalogue's root, as the destructive-vocabulary guard reads it.
    const tm = useTranslations('modules');
    const toast = useToast();
    const apiUrl = useTenantApiUrl();
    const { mutate } = useSWRConfig();
    const { data, error } = useTenantSWR<PublicLinkSettingsData>(open ? PATH : null);
    const [busy, setBusy] = useState(false);
    const [asking, setAsking] = useState(false);

    const save = async (linksOn: boolean) => {
        if (!data) return;
        setBusy(true);
        try {
            const saved = await pmSend<PublicLinkSettingsData>('PUT', apiUrl(PATH), { linksOn }, data.version > 0 ? { ifMatch: data.version } : {});
            await mutate(apiUrl(PATH), saved, { revalidate: false });
            toast.success(linksOn ? tLinks('turnedOn') : tLinks('turnedOff'));
        } catch (err) {
            toast.error(refusalText(err, tLinks('failed')));
            await mutate(apiUrl(PATH));
        } finally {
            setBusy(false);
        }
    };

    return (
        <DashboardLayout header={{ title: tLinks('title'), description: tLinks('description'), back }} data-testid="pm-public-links-settings">
            {!open && <p className="text-sm text-content-muted">{tLinks('closed')}</p>}
            {error && !data && (
                <p role="alert" className="text-sm text-content-error">
                    {tLinks('loadFailed')}
                </p>
            )}
            {data && (
                <Card as="section" aria-labelledby="pm-public-links-switch-heading" className="space-y-default">
                    <Heading level={2} id="pm-public-links-switch-heading">
                        {tLinks('switchHeading')}
                    </Heading>
                    <div className="flex items-start justify-between gap-default">
                        <div className="min-w-0">
                            <p className="text-sm font-medium text-content-emphasis">{tLinks('linksOn')}</p>
                            <p className="text-xs text-content-muted">{tLinks('linksOnHint')}</p>
                            {!data.mayChange && <WhoMayChange className="text-xs text-content-muted">{tLinks('ownersOnly')}</WhoMayChange>}
                        </div>
                        <Switch
                            id="pm-public-links-on"
                            checked={data.linksOn}
                            disabled={!data.mayChange || busy}
                            onCheckedChange={(linksOn) => (linksOn || data.links.length === 0 ? void save(linksOn) : setAsking(true))}
                            aria-label={tLinks('linksOn')}
                        />
                    </div>
                </Card>
            )}
            {data?.linksOn && (
                <Card as="section" aria-labelledby="pm-public-links-list-heading" className="space-y-default">
                    <Heading level={2} id="pm-public-links-list-heading">
                        {tLinks('listHeading')}
                    </Heading>
                    {data.links.length === 0 ? (
                        <p className="text-sm text-content-muted">{tLinks('empty')}</p>
                    ) : (
                        <ul className="divide-y divide-border-subtle">
                            {data.links.map((link) => (
                                <PublicLinkRow key={link.id} link={link} />
                            ))}
                        </ul>
                    )}
                </Card>
            )}
            <ConfirmDialog
                showModal={asking}
                setShowModal={setAsking}
                tone="danger"
                title={tLinks('offTitle')}
                description={tLinks('offBody', { count: data?.links.length ?? 0 })}
                confirmLabel={tm('pm.publicLinks.settings.turnOff')}
                onConfirm={() => save(false)}
            />
        </DashboardLayout>
    );
}

function PublicLinkRow({ link }: { link: ListedPublicLink }) {
    const tRow = useTranslations('modules.pm.publicLinks.settings');
    const tenantHref = useTenantHref();
    return (
        <li className="space-y-tight py-3">
            <TextLink href={tenantHref(link.path)} tone="underline" className="break-words text-sm font-medium text-content-emphasis">
                {link.name}
            </TextLink>
            <p className="flex flex-wrap gap-x-default gap-y-tight text-sm text-content-muted">
                <span>{link.shows === 'roadmap' ? tRow('roadmap') : tRow('page')}</span>
                <span>{tRow('until', { date: formatDate(link.lastDay) })}</span>
                {link.madeBy && <span>{tRow('madeBy', { name: link.madeBy })}</span>}
                <span>{link.lastOpenedOn ? tRow('lastOpened', { date: formatDate(link.lastOpenedOn) }) : tRow('neverOpened')}</span>
            </p>
        </li>
    );
}
