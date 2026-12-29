'use client';

/**
 * What a change of who sees a project ends, said before anybody makes it (Islestone
 * module 8.4d): who loses it, what they hold there and lose with it, and what of the
 * workspace stops hearing it. The numbers are the server's, and the act asks the same
 * function again (`usecases/pm/project-access.ts`). A number that is nothing is not said.
 */
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

import { Heading } from '@inflect/ui/components/ui/typography';
import { ENDS_SHOWN, STOPS, TAKEN_OFF, type CountedNames, type Held, type HeldAs, type MoveChangesSight, type ProjectAccessEnds } from '@/lib/pm/projects/access';

type Lines = Array<{ key: string; text: string }>;

function Section({ heading, children }: { heading: string; children: ReactNode }) {
    return (
        <section className="space-y-tight">
            <Heading level={3}>{heading}</Heading>
            {children}
        </section>
    );
}

export function LineList({ lines }: { lines: Lines }) {
    return (
        <ul className="list-disc space-y-tight ps-5 text-sm">
            {lines.map((l) => (
                <li key={l.key} className="wrap-anywhere">
                    {l.text}
                </li>
            ))}
        </ul>
    );
}

/** One line for each way of being named that somebody holds: "Work items they watch: 4". */
export function useHeldLines() {
    const tHeld = useTranslations('modules.pm.projectAccess');
    return (held: Held, ways: readonly HeldAs[]): Lines => ways.flatMap((as) => ((held[as] ?? 0) > 0 ? [{ key: as, text: tHeld(`held.${as}`, { count: held[as]! }) }] : []));
}

/** The first names of people or things, and how many more there are. */
function useNames() {
    const tNames = useTranslations('modules.pm.projectAccess');
    return (names: readonly string[], count: number): string => (count > names.length ? tNames('ends.namesAndMore', { names: names.join(', '), more: count - names.length }) : names.join(', '));
}

export function AccessEnds({ ends, goes }: { ends: ProjectAccessEnds; goes: 'private' | 'open' | 'without' }) {
    const t = useTranslations('modules.pm.projectAccess');
    const heldLines = useHeldLines();
    const namesOf = useNames();
    const { losing, gaining, held, heldBy, workspace } = ends;
    const takenOff = heldLines(held, TAKEN_OFF);
    const stops = heldLines(held, STOPS);
    const counted = (key: string, count: number): Lines => (count > 0 ? [{ key, text: t(`ends.${key}`, { count }) }] : []);
    const named = (key: string, { count, names }: CountedNames): Lines =>
        count === 0 ? [] : [{ key, text: names.length > 0 ? t('ends.withNames', { line: t(`ends.${key}`, { count }), names: namesOf(names, count) }) : t(`ends.${key}`, { count }) }];

    const around: Lines =
        workspace === null
            ? []
            : goes === 'private'
              ? [
                    ...named('rulesStop', workspace.rules),
                    ...named('webhooksStop', workspace.webhooks),
                    ...counted('apiKeysLose', workspace.apiKeys),
                    ...counted('viewsName', workspace.views),
                    ...counted('dashboardsName', workspace.dashboards),
                    ...counted('publicLinksEnd', workspace.publicLinks),
                    ...counted('olderProposals', workspace.olderProposals),
                ]
              : [...named('rulesHear', workspace.rules), ...named('webhooksHear', workspace.webhooks), ...counted('apiKeysGain', workspace.apiKeys)];
    const goesOn: Lines =
        workspace === null || goes !== 'private'
            ? []
            : [
                  ...counted('ownRules', workspace.ownRules),
                  ...counted('ownWebhooks', workspace.ownWebhooks),
                  ...named('ownChannels', workspace.ownChannels),
                  ...counted('makingItems', workspace.makingItems),
                  ...counted('deliveries', workspace.deliveries),
                  { key: 'auditStays', text: t('ends.auditStays') },
                  { key: 'answersStay', text: t('ends.answersStay') },
              ];
    return (
        <div className="space-y-default" data-testid="pm-access-ends">
            {(losing.count > 0 || goes !== 'open') && (
                <Section heading={losing.count === 0 ? t('ends.losingNobody') : t('ends.losing', { count: losing.count })}>
                    {losing.count > 0 && <p className="text-sm text-content-muted wrap-anywhere">{namesOf(losing.people.map((p) => p.name ?? p.email), losing.count)}</p>}
                </Section>
            )}
            {gaining > 0 && <p className="text-sm">{t('ends.gaining', { count: gaining })}</p>}
            {takenOff.length > 0 && (
                <Section heading={t('ends.takenOff')}>
                    <LineList lines={takenOff} />
                    <p className="text-sm text-content-muted">{t('ends.takenOffHow')}</p>
                </Section>
            )}
            {heldBy.length > 1 && (
                <details className="text-sm">
                    <summary className="cursor-pointer text-content-muted pointer-coarse:min-h-11">{heldBy.length < ENDS_SHOWN ? t('ends.byPerson') : t('ends.byPersonMost', { count: ENDS_SHOWN })}</summary>
                    <ul className="space-y-tight pt-tight">
                        {heldBy.map((h) => (
                            <li key={h.userId} className="wrap-anywhere">
                                <span className="font-medium">{h.name ?? t('someone')}</span>. {heldLines(h.held, [...TAKEN_OFF, ...STOPS]).map((l) => l.text).join('; ')}
                            </li>
                        ))}
                    </ul>
                </details>
            )}
            {stops.length > 0 && (
                <Section heading={t('ends.stops')}>
                    <LineList lines={stops} />
                </Section>
            )}
            {around.length > 0 && (
                <Section heading={t(goes === 'private' ? 'ends.workspaceLoses' : 'ends.workspaceGains')}>
                    <LineList lines={around} />
                </Section>
            )}
            {goesOn.length > 0 && (
                <Section heading={t('ends.goesOn')}>
                    <LineList lines={goesOn} />
                </Section>
            )}
        </div>
    );
}

/** What a move into or out of a private project changes for people: the question a refused move asks. */
export function MoveSightNotice({ sight }: { sight: MoveChangesSight }) {
    const t = useTranslations('modules.pm.projectAccess');
    const heldLines = useHeldLines();
    const namesOf = useNames();
    const taken = heldLines(sight.held, TAKEN_OFF);
    return (
        <div role="alert" className="space-y-tight rounded-md border border-border-subtle p-default text-sm" data-testid="pm-move-sight">
            <p className="font-medium">{t('move.heading')}</p>
            {sight.losing.count > 0 && (
                <p className="wrap-anywhere">
                    {t('move.losing', { count: sight.losing.count })}
                    {sight.losing.names.length > 0 && <>: {namesOf(sight.losing.names, sight.losing.count)}</>}
                </p>
            )}
            {sight.gaining > 0 && <p>{t('move.gaining', { count: sight.gaining })}</p>}
            {(sight.guests?.gaining ?? 0) > 0 && <p className="font-medium">{t('move.guestsGaining', { count: sight.guests!.gaining })}</p>}
            {(sight.guests?.losing ?? 0) > 0 && <p>{t('move.guestsLosing', { count: sight.guests!.losing })}</p>}
            {taken.length > 0 && (
                <>
                    <p>{t('move.takenOff')}</p>
                    <LineList lines={taken} />
                </>
            )}
        </div>
    );
}
