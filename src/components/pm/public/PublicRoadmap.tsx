/**
 * A project's roadmap as anyone with its link reads it (Islestone module 8.4e): its name,
 * when it is planned, when it is due, and its milestones. Drawn on the server, with no
 * script. The line of time is a picture of the list below it, so only the list is read
 * aloud.
 */
import type { PublicMilestoneState, PublicRoadmapView } from '@/app-layer/domain/pm/public-view';
import { StatusBadge } from '@/components/ui/status-badge';
import type { WorkspaceTranslator } from '@/lib/i18n/workspace-text';
import type { Locale } from '@/lib/locale-constants';
import { Heading } from '@inflect/ui/components/ui/typography';
import { dateFormattersFor } from '@inflect/ui/lib/format-date';

const VARIANTS = { planned: 'neutral', started: 'info', done: 'success' } as const satisfies Record<PublicMilestoneState, string>;

export function PublicRoadmap({ view, locale, t }: { view: PublicRoadmapView; locale: Locale; t: WorkspaceTranslator }) {
    const { formatDate } = dateFormattersFor(locale);
    return (
        <article className="space-y-section">
            <header className="space-y-tight">
                <Heading level={1} className="break-words">
                    {view.name}
                </Heading>
                <p className="text-sm text-content-muted">{view.planned ? t('planned', { from: formatDate(view.planned.start), to: formatDate(view.planned.end) }) : t('notPlanned')}</p>
                {view.due && <p className="text-sm text-content-muted">{t('due', { date: formatDate(view.due) })}</p>}
            </header>
            <TimeLine view={view} formatDate={formatDate} />
            <section aria-labelledby="milestones" className="space-y-default">
                <Heading level={2} id="milestones">
                    {t('milestones')}
                </Heading>
                {view.milestones.length === 0 ? (
                    <p className="text-sm text-content-muted">{t('noneYet')}</p>
                ) : (
                    <ul className="divide-y divide-border-subtle">
                        {view.milestones.map((m, i) => (
                            <li key={i} className="flex flex-wrap items-center justify-between gap-x-default gap-y-tight py-3">
                                <span className="min-w-0 break-words text-content-emphasis">{m.name}</span>
                                <span className="flex items-center gap-default text-sm text-content-muted">
                                    {m.due ? <time dateTime={m.due}>{formatDate(m.due)}</time> : t('undated')}
                                    <StatusBadge variant={VARIANTS[m.state]}>{t(`state.${m.state}`)}</StatusBadge>
                                </span>
                            </li>
                        ))}
                    </ul>
                )}
            </section>
        </article>
    );
}

const at = (day: string): number => Date.parse(`${day}T00:00:00Z`);

/** The planned time as a bar, the milestones and the due date on it. Nothing to draw with one day or none. */
function TimeLine({ view, formatDate }: { view: PublicRoadmapView; formatDate: (day: string) => string }) {
    const days = [...(view.planned ? [view.planned.start, view.planned.end] : []), ...(view.due ? [view.due] : []), ...view.milestones.flatMap((m) => m.due ?? [])].sort();
    const [first, last] = [days[0], days.at(-1)];
    if (!first || !last || first === last) return null;
    const place = (day: string) => `${((at(day) - at(first)) / (at(last) - at(first))) * 100}%`;
    return (
        <div aria-hidden="true" className="space-y-tight px-2">
            <div className="relative h-8">
                <div className="absolute inset-x-0 top-1/2 h-px bg-border-default" />
                {view.planned && (
                    <div className="absolute top-1/2 h-2 -translate-y-1/2 rounded-full bg-border-emphasis" style={{ left: place(view.planned.start), right: `calc(100% - ${place(view.planned.end)})` }} />
                )}
                {view.due && <div className="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-content-emphasis" style={{ left: place(view.due) }} />}
                {view.milestones.map(
                    (m, i) =>
                        m.due && (
                            <div
                                key={i}
                                className={`absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rotate-45 border-2 border-content-emphasis ${m.state === 'done' ? 'bg-content-emphasis' : 'bg-bg-default'}`}
                                style={{ left: place(m.due) }}
                            />
                        ),
                )}
            </div>
            <div className="flex justify-between gap-default text-xs text-content-muted">
                <span>{formatDate(first)}</span>
                <span>{formatDate(last)}</span>
            </div>
        </div>
    );
}
