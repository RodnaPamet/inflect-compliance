'use client';

/**
 * "Here now" (Islestone module A28c; Islestone's `components/presence/HereNow.tsx`,
 * sub-phase 4.3c, same licensor; its owner decisions 433 and 435): the people
 * who have this item or page open besides the viewer, up to five avatars, then
 * "+N". Each is named, with what they are doing on an item ("Viewing", "Editing
 * the description", "Writing a comment"), on hover and focus and to a screen
 * reader; an idle person (their tab hidden for 2 minutes) shows dimmed and is
 * said to be away. Renders nothing while nobody else is here.
 *
 * Presentational: the people come from `hereNowPeople` (`src/lib/pm/collab/presence.ts`).
 */
import { useTranslations } from 'next-intl';

import { InitialsAvatar } from '@/components/ui/initials-avatar';
import { Tooltip } from '@/components/ui/tooltip';
import type { HereNowPeople, HereNowPerson } from '@/lib/pm/collab/presence';
import { cn } from '@inflect/ui/lib/cn';

const FOCUS = 'rounded-full ring-2 ring-bg-default focus-visible:outline-none focus-visible:ring-ring';

export function HereNow({ people }: { people: HereNowPeople }) {
    const t = useTranslations('modules.pm.hereNow');
    if (people.shown.length === 0) return null;
    const describe = (p: HereNowPerson): string => {
        const name = p.name || t('unnamed');
        if (!p.doing) return p.idle ? t('personAway', { name }) : name;
        const doing = t(p.doing);
        return p.idle ? t('personDoingAway', { name, doing }) : t('personDoing', { name, doing });
    };
    const moreLabel = t('moreLabel', { count: people.more.length, names: people.more.map(describe).join(', ') });
    return (
        <div role="group" aria-label={t('label')} className="inline-flex items-center" data-testid="pm-here-now">
            <ul className="flex items-center -space-x-1">
                {people.shown.map((p) => {
                    const label = describe(p);
                    return (
                        <li key={p.userId}>
                            <Tooltip content={label}>
                                <span tabIndex={0} role="img" aria-label={label} className={cn('inline-flex', FOCUS, p.idle && 'opacity-50')}>
                                    <InitialsAvatar value={p.name} size="md" />
                                </span>
                            </Tooltip>
                        </li>
                    );
                })}
                {people.more.length > 0 && (
                    <li>
                        <Tooltip content={moreLabel}>
                            <span
                                tabIndex={0}
                                role="img"
                                aria-label={moreLabel}
                                className={cn('inline-flex h-8 min-w-8 items-center justify-center bg-bg-subtle px-1 text-xs font-semibold text-content-emphasis', FOCUS)}
                            >
                                {t('more', { count: people.more.length })}
                            </span>
                        </Tooltip>
                    </li>
                )}
            </ul>
        </div>
    );
}
