'use client';

/**
 * "Why is this late?" (roadmap 7.5a), on a work item's page and on a
 * milestone's: what the project's timeline says holds it up, the first cause
 * first, each link of the chain a link to its item. No model takes part; every
 * day in it is the scheduling engine's.
 *
 * It loads after the page and only shows once there is something to say
 * (`worthShowing`): nothing late, a failed read or a person without the right
 * leaves the page as it was, with no gap and no error of its own. The sentences
 * are `why-late-words.ts`'s, which the assistant's tool says too.
 */
import { useTranslations } from 'next-intl';
import { useId, useState } from 'react';

import { Button } from '@/components/ui/button';
import { TextLink } from '@/components/ui/text-link';
import { Heading } from '@/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { WHY_FIRST_STEPS, worthShowing, type WhyItemRef, type WhyLate, type WhyLink } from '@/lib/pm/work-items/why-late';
import { headLine, linkLines, missedLine, noteLines, type WhyTeller } from '@/lib/pm/work-items/why-late-words';

import { useWhyLate, type WhyLateAbout } from './use-why-late';
import { WhatIf } from './WhatIf';

const TITLES: Partial<Record<WhyLate['state'], 'late' | 'willBeLate' | 'holdsUp'>> = { WILL_BE_LATE: 'willBeLate', HOLDS_UP: 'holdsUp' };

function ItemLink({ item }: { item: WhyItemRef }) {
    const tenantHref = useTenantHref();
    return (
        <TextLink href={tenantHref(`/pm/work-items/${encodeURIComponent(item.key)}`)} className="max-w-full text-sm wrap-anywhere">
            <span className="tabular-nums">{item.key}</span> {item.title}
        </TextLink>
    );
}

function ChainLink({ link, asOf, tell }: { link: WhyLink; asOf: string; tell: WhyTeller }) {
    const { t, date } = tell;
    const span = link.startDate === link.finishDate ? date(link.startDate) : t('span', { start: date(link.startDate), finish: date(link.finishDate) });
    return (
        <li className="space-y-1 border-t border-border-subtle py-3 first:border-t-0 first:pt-0">
            <div className="flex flex-col gap-x-default gap-y-1 sm:flex-row sm:items-baseline sm:justify-between">
                <div className="min-w-0">
                    <ItemLink item={link.item} />
                </div>
                <p className="text-xs text-content-muted sm:shrink-0 sm:text-right">
                    {link.workingDays === 0 ? span : `${span} · ${t('days', { days: link.workingDays })}`}
                </p>
            </div>
            <p className="text-sm text-content-default">{linkLines(tell, link, asOf).join(' ')}</p>
        </li>
    );
}

function Chain({ why, tell }: { why: WhyLate; tell: WhyTeller }) {
    return (
        <ol aria-label={tell.t('chainLabel')} data-testid="pm-why-late-chain">
            {why.chain.flatMap((link, i) => [
                ...(why.leftOut > 0 && i === WHY_FIRST_STEPS
                    ? [
                          <li key="left-out" className="border-t border-border-subtle py-3 text-xs text-content-muted">
                              {tell.t('leftOut', { count: why.leftOut })}
                          </li>,
                      ]
                    : []),
                <ChainLink key={link.item.workItemId} link={link} asOf={why.asOf} tell={tell} />,
            ])}
        </ol>
    );
}

/** The other late items of a milestone: the chain is about the first of them. */
function LateItems({ late, tell }: { late: NonNullable<WhyLate['lateItems']>; tell: WhyTeller }) {
    const id = useId();
    const { t, date } = tell;
    return (
        <section aria-labelledby={id} className="space-y-tight">
            <Heading level={3} id={id}>
                {t('lateItems.title')} <span className="tabular-nums text-content-muted">({late.total})</span>
            </Heading>
            <ul className="space-y-tight">
                {late.items.map((l) => (
                    <li key={l.item.workItemId} className="flex flex-col gap-x-default gap-y-1 sm:flex-row sm:items-baseline sm:justify-between">
                        <div className="min-w-0">
                            <ItemLink item={l.item} />
                        </div>
                        <p className="text-xs text-content-muted sm:shrink-0 sm:text-right">{t('lateItems.line', { finish: date(l.finishDate), days: l.days })}</p>
                    </li>
                ))}
            </ul>
            {late.more > 0 && <p className="text-xs text-content-muted">{t('lateItems.more', { count: late.more })}</p>}
        </section>
    );
}

/** The panel. `stamp` changes with the record it is about: the answer is then asked for again. */
export function WhyLatePanel({ about, stamp }: { about: WhyLateAbout; stamp: string }) {
    const tWhy = useTranslations('modules.pm.whyLate');
    const why = useWhyLate(about, stamp);
    const [trying, setTrying] = useState(false);
    const headingId = useId();
    const whatIfId = useId();
    if (!why || !worthShowing(why)) return null;
    const tell: WhyTeller = { t: tWhy, date: (day) => formatDate(day) };
    const missed = why.affected?.missed ?? why.missed;
    const notes = noteLines(tell, why);
    const canTry = why.chain.some((l) => l.whatIf.length > 0);
    return (
        <section aria-labelledby={headingId} className="space-y-default rounded-lg border border-border-subtle p-4" data-testid="pm-why-late">
            <div className="flex flex-wrap items-start justify-between gap-default">
                <Heading level={3} as="h2" id={headingId}>
                    {tWhy(`title.${TITLES[why.state] ?? 'late'}`)}
                </Heading>
                {canTry && <Button variant="secondary" size="sm" text={tWhy('whatIf.open')} aria-expanded={trying} aria-controls={trying ? whatIfId : undefined} onClick={() => setTrying((open) => !open)} />}
            </div>
            <div className="space-y-1 text-sm text-content-default">
                <p>{headLine(tell, why)}</p>
                {missed.length > 0 && (
                    <ul className="list-disc pl-5">
                        {missed.map((m) => (
                            <li key={m.deadline}>{missedLine(tell, m)}</li>
                        ))}
                    </ul>
                )}
            </div>
            {why.chain.length > 0 && <Chain why={why} tell={tell} />}
            {why.lateItems && why.lateItems.total > 1 && <LateItems late={why.lateItems} tell={tell} />}
            {notes.length > 0 && (
                <ul className="space-y-1 text-xs text-content-muted">
                    {notes.map((note) => (
                        <li key={note}>{note}</li>
                    ))}
                </ul>
            )}
            {trying && canTry && (
                <div id={whatIfId}>
                    {/* A changed record starts it over: the lengths and dates it offers were the old ones. */}
                    <WhatIf key={stamp} about={about} why={why} tell={tell} />
                </div>
            )}
        </section>
    );
}
