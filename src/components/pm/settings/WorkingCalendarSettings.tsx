'use client';

/**
 * The PM module's settings → Working calendars (Islestone module A14c;
 * Islestone's `WorkingCalendarSettings.tsx`, same licensor; its owner
 * decisions 189 to 193): the workspace's working calendar (time zone, working
 * weekdays, holidays) and, on a team's page, the team's own calendar, which
 * replaces the workspace's for the team's items.
 *
 * A workspace that never saved one shows the default (Monday to Friday, no
 * holidays, the deployment's zone) as editable; the first change saves it.
 * Holidays are entered by hand, with "Copy last year's" and, for a team,
 * "Copy the workspace's holidays" (decision 190): the browser computes the
 * dates (`copyHolidaysToYear`) and posts them to the add route, which skips
 * a date already there. Removing a holiday, and a team going back to the
 * workspace's calendar, go through the undo toast (`use-undo-delete.ts`).
 *
 * Every write is offered only with `manageWorkConfig`, the predicate the
 * usecases assert (asked on the server); refusals are shown as the server
 * words them. Changing a calendar changes no stored date.
 */
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';

import { Card } from '@inflect/ui/components/ui/card';
import { Heading } from '@inflect/ui/components/ui/typography';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import type { PageHeaderBack } from '@/components/layout/PageHeader';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import { takeBackRemoval } from '@/components/ui/hooks/use-toast-with-undo';
import { Input } from '@/components/ui/input';
import { createColumns, DataTable } from '@/components/ui/table';
import { TextLink } from '@/components/ui/text-link';
import { formatDate } from '@inflect/ui/lib/format-date';
import { copyHolidaysToYear } from '@/app-layer/domain/pm/schedule/calendar';
import {
    WEEKDAY_ORDER,
    WORKING_CALENDAR_LIMITS,
    type HolidaysAdded,
    type IsoWeekday,
    type TeamWorkingCalendarData,
    type WorkingCalendarData,
    type WorkingCalendarHolidayData,
    type WorkingCalendarsOverview,
} from '@/lib/pm/scheduling/working-calendar';
import { useTenantHref } from '@/lib/tenant-context-provider';

import {
    PM_SETTINGS_PAGES,
    refusalText,
    SETTINGS_PATHS,
    type PmSettingsAffordances,
    useSettingsApi,
    useTeamWorkingCalendar,
    useWorkingCalendars,
} from './settings-data';
import { useUndoDelete } from './use-undo-delete';
import { WhoMayChange } from './WhoMayChange';

/** The IANA zones the browser knows, with the calendar's own first if the list lacks it. */
function timeZoneOptions(current: string): ComboboxOption[] {
    const zones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
    const all = [...new Set([current, 'UTC', ...zones])].filter(Boolean);
    return all.map((z) => ({ value: z, label: z }));
}

/** The calendar's time zone, weekdays and name: one form, saved with one PUT. */
function CalendarForm({ calendar, idPrefix, canManage, onSave }: {
    calendar: Pick<WorkingCalendarData, 'name' | 'timeZone' | 'workingWeekdays'>;
    idPrefix: string;
    canManage: boolean;
    onSave: (input: { name: string; timeZone: string; workingWeekdays: IsoWeekday[] }) => Promise<string | null>;
}) {
    const tForm = useTranslations('modules.pm.settings.workingCalendars');
    const [name, setName] = useState(calendar.name);
    const [timeZone, setTimeZone] = useState(calendar.timeZone);
    const [weekdays, setWeekdays] = useState<IsoWeekday[]>(calendar.workingWeekdays);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const zones = useMemo(() => timeZoneOptions(calendar.timeZone), [calendar.timeZone]);

    // Other settings from the server (another tab, a first save) reset the form;
    // a holiday added or removed beside it keeps what the person typed.
    const settings = JSON.stringify([calendar.name, calendar.timeZone, calendar.workingWeekdays]);
    const [seen, setSeen] = useState(settings);
    if (seen !== settings) {
        setSeen(settings);
        setName(calendar.name);
        setTimeZone(calendar.timeZone);
        setWeekdays(calendar.workingWeekdays);
    }

    const submit = async () => {
        if (!name.trim()) return setError(tForm('nameRequired'));
        if (weekdays.length === 0) return setError(tForm('weekdaysRequired'));
        setBusy(true);
        const failure = await onSave({ name: name.trim(), timeZone, workingWeekdays: [...weekdays].sort((a, b) => a - b) });
        setBusy(false);
        setError(failure);
    };

    return (
        <form
            className="space-y-default"
            onSubmit={(e) => {
                e.preventDefault();
                void submit();
            }}
        >
            <FormField label={tForm('name')}>
                <Input id={`${idPrefix}-name`} value={name} maxLength={WORKING_CALENDAR_LIMITS.nameMax} disabled={!canManage} onChange={(e) => setName(e.target.value)} />
            </FormField>
            <FormField label={tForm('timeZone')} hint={tForm('timeZoneHint')}>
                <Combobox
                    id={`${idPrefix}-time-zone`}
                    selected={zones.find((z) => z.value === timeZone) ?? null}
                    setSelected={(o) => o && setTimeZone(o.value)}
                    options={zones}
                    caret
                    disabled={!canManage}
                />
            </FormField>
            <div role="group" aria-labelledby={`${idPrefix}-weekdays`} className="space-y-tight">
                <p id={`${idPrefix}-weekdays`} className="text-sm font-medium">
                    {tForm('workingWeekdays')}
                </p>
                <div className="flex flex-wrap gap-default">
                    {WEEKDAY_ORDER.map((d) => (
                        <label key={d} className="flex items-center gap-tight text-sm">
                            <Checkbox
                                id={`${idPrefix}-weekday-${d}`}
                                checked={weekdays.includes(d)}
                                disabled={!canManage}
                                onCheckedChange={(c) => setWeekdays((w) => (c === true ? [...new Set([...w, d])] : w.filter((x) => x !== d)))}
                            />
                            {tForm(`weekday.${d}`)}
                        </label>
                    ))}
                </div>
            </div>
            {error && (
                <p role="alert" className="text-sm text-content-error">
                    {error}
                </p>
            )}
            {canManage && <Button id={`${idPrefix}-save`} type="submit" variant="primary" text={tForm('save')} loading={busy} />}
        </form>
    );
}

/** A calendar's holidays: the list, removal through the undo toast, and the add form. */
function HolidaysPanel({ calendar, idPrefix, cachePath, basePath, canManage, extraCopy }: {
    calendar: WorkingCalendarData;
    idPrefix: string;
    /** The cache entry the calendar is shown in. */
    cachePath: string;
    /** The calendar's route (`/working-calendar` or a team's). */
    basePath: string;
    canManage: boolean;
    /** "Copy the workspace's holidays" on a team's calendar. */
    extraCopy?: { label: string; holidays: ReadonlyArray<{ day: string; name: string }> };
}) {
    const tHolidays = useTranslations('modules.pm.settings.workingCalendars');
    const toast = useToast();
    const { send, revalidate } = useSettingsApi();
    const undoDelete = useUndoDelete();
    const [day, setDay] = useState<string | null>(null);
    const [name, setName] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    const columns = useMemo(
        () =>
            createColumns<WorkingCalendarHolidayData>([
                { id: 'day', header: tHolidays('holidayDay'), cell: ({ row }) => <span className="tabular-nums">{formatDate(row.original.day)}</span> },
                { id: 'name', header: tHolidays('holidayName'), cell: ({ row }) => row.original.name },
                ...(canManage
                    ? [
                          {
                              id: 'actions',
                              header: tHolidays('actions'),
                              cell: ({ row }: { row: { original: WorkingCalendarHolidayData } }) => {
                                  const h = row.original;
                                  return (
                                      <Button
                                          variant="ghost"
                                          size="sm"
                                          text={tHolidays('removeHoliday')}
                                          aria-label={tHolidays('removeHolidayNamed', { name: h.name, day: formatDate(h.day) })}
                                          onClick={() =>
                                              undoDelete<WorkingCalendarsOverview | TeamWorkingCalendarData>({
                                                  path: cachePath,
                                                  without: (current) => withoutHoliday(current, h.id),
                                                  deletePath: `${basePath}/holidays/${encodeURIComponent(h.id)}`,
                                                  subject: `${basePath}/holidays/${h.day}`,
                                                  message: tHolidays('holidayRemoved', { name: h.name, day: formatDate(h.day) }),
                                              })
                                          }
                                      />
                                  );
                              },
                          },
                      ]
                    : []),
            ]),
        [tHolidays, canManage, undoDelete, cachePath, basePath],
    );

    const years = [...new Set(calendar.holidays.map((h) => Number(h.day.slice(0, 4))))].sort((a, b) => a - b);
    const lastYear = years[years.length - 1];

    const add = async (holidays: Array<{ day: string; name: string }>, okMessage?: (r: HolidaysAdded) => string) => {
        // One holiday a day: the server passes over a day whose holiday still waits to be removed.
        for (const h of holidays) takeBackRemoval(`${basePath}/holidays/${h.day}`);
        setBusy(true);
        try {
            const result = await send<HolidaysAdded>('POST', `${basePath}/holidays`, { holidays });
            await revalidate(cachePath, SETTINGS_PATHS.workingCalendars);
            if (okMessage) toast.success(okMessage(result));
            setError(null);
            return true;
        } catch (err) {
            setError(refusalText(err, tHolidays('failed')));
            return false;
        } finally {
            setBusy(false);
        }
    };

    const copy = (source: ReadonlyArray<{ day: string; name: string }>, fromYear: number, toYear: number) => {
        const have = new Set(calendar.holidays.map((h) => h.day));
        const next = copyHolidaysToYear(source, fromYear, toYear, have).slice(0, WORKING_CALENDAR_LIMITS.holidaysPerRequest);
        if (next.length === 0) {
            toast.info(tHolidays('nothingToCopy'));
            return;
        }
        void add(next, (r) => tHolidays('copied', { count: r.added.length }));
    };

    return (
        <div className="space-y-default">
            {calendar.holidays.length === 0 ? (
                <p className="text-sm text-content-muted">{tHolidays('noHolidays')}</p>
            ) : (
                <DataTable<WorkingCalendarHolidayData>
                    data={calendar.holidays}
                    columns={columns}
                    getRowId={(h) => h.id}
                    selectionEnabled={false}
                    resourceName={(plural) => (plural ? tHolidays('holidaysResource') : tHolidays('holidayResource'))}
                    data-testid={`${idPrefix}-holidays`}
                />
            )}
            {canManage && (
                <>
                    <form
                        className="flex flex-wrap items-end gap-default"
                        aria-label={tHolidays('addHoliday')}
                        onSubmit={(e) => {
                            e.preventDefault();
                            if (!day) return setError(tHolidays('dayRequired'));
                            if (!name.trim()) return setError(tHolidays('holidayNameRequired'));
                            void add([{ day, name: name.trim() }]).then((ok) => {
                                if (ok) {
                                    setDay(null);
                                    setName('');
                                }
                            });
                        }}
                    >
                        <FormField label={tHolidays('holidayDay')}>
                            <DatePicker id={`${idPrefix}-holiday-day`} value={parseYMD(day)} onChange={(d) => setDay(toYMD(d))} clearable />
                        </FormField>
                        <FormField label={tHolidays('holidayName')}>
                            <Input id={`${idPrefix}-holiday-name`} value={name} maxLength={WORKING_CALENDAR_LIMITS.holidayNameMax} onChange={(e) => setName(e.target.value)} />
                        </FormField>
                        <Button id={`${idPrefix}-holiday-add`} type="submit" variant="secondary" text={tHolidays('addHoliday')} loading={busy} />
                    </form>
                    <div className="flex flex-wrap gap-tight">
                        {lastYear !== undefined && (
                            <Button
                                id={`${idPrefix}-copy-year`}
                                variant="secondary"
                                size="sm"
                                text={tHolidays('copyYear', { from: lastYear, to: lastYear + 1 })}
                                disabled={busy}
                                onClick={() => copy(calendar.holidays, lastYear, lastYear + 1)}
                            />
                        )}
                        {extraCopy && extraCopy.holidays.length > 0 && (
                            <Button
                                id={`${idPrefix}-copy-workspace`}
                                variant="secondary"
                                size="sm"
                                text={extraCopy.label}
                                disabled={busy}
                                onClick={() => {
                                    const have = new Set(calendar.holidays.map((h) => h.day));
                                    const next = extraCopy.holidays
                                        .filter((h) => !have.has(h.day))
                                        .slice(0, WORKING_CALENDAR_LIMITS.holidaysPerRequest)
                                        .map((h) => ({ day: h.day, name: h.name }));
                                    if (next.length === 0) toast.info(tHolidays('nothingToCopy'));
                                    else void add(next, (r) => tHolidays('copied', { count: r.added.length }));
                                }}
                            />
                        )}
                    </div>
                    {error && (
                        <p role="alert" className="text-sm text-content-error">
                            {error}
                        </p>
                    )}
                </>
            )}
        </div>
    );
}

/** A cache entry without one holiday: the workspace's page, or a team's. */
function withoutHoliday(
    current: WorkingCalendarsOverview | TeamWorkingCalendarData | undefined,
    id: string,
): WorkingCalendarsOverview | TeamWorkingCalendarData | undefined {
    if (!current) return current;
    const strip = (c: WorkingCalendarData): WorkingCalendarData => ({ ...c, holidays: c.holidays.filter((h) => h.id !== id) });
    if ('workspace' in current) return { ...current, workspace: strip(current.workspace) };
    return { ...current, calendar: current.calendar ? strip(current.calendar) : null };
}

/** Settings → Working calendars: the workspace's calendar and the teams. */
export function WorkingCalendarsSettings({ affordances, back }: { affordances: PmSettingsAffordances; back?: PageHeaderBack }) {
    const tPage = useTranslations('modules.pm.settings.workingCalendars');
    const toast = useToast();
    const tenantHref = useTenantHref();
    const { data, error } = useWorkingCalendars();
    const { send, revalidate } = useSettingsApi();
    const canManage = affordances.manageWorkConfig;

    const save = async (input: { name: string; timeZone: string; workingWeekdays: IsoWeekday[] }) => {
        try {
            await send('PUT', SETTINGS_PATHS.workingCalendars, input);
            await revalidate(SETTINGS_PATHS.workingCalendars);
            toast.success(tPage('saved'));
            return null;
        } catch (err) {
            return refusalText(err, tPage('failed'));
        }
    };

    return (
        <DashboardLayout header={{ title: tPage('title'), description: tPage('description'), back }} data-testid="pm-working-calendars-page">
            {!canManage && <WhoMayChange>{tPage('readOnly')}</WhoMayChange>}
            {error && <p role="alert">{refusalText(error, tPage('loadFailed'))}</p>}
            {data && (
                <>
                    <Card as="section" aria-labelledby="pm-working-calendar-workspace" className="space-y-default">
                        <Heading level={2} id="pm-working-calendar-workspace">
                            {tPage('workspaceHeading')}
                        </Heading>
                        {data.workspace.isDefault && <p className="text-sm text-content-muted">{tPage('defaultNote', { timeZone: data.workspace.timeZone })}</p>}
                        <CalendarForm calendar={data.workspace} idPrefix="pm-workspace-calendar" canManage={canManage} onSave={save} />
                    </Card>
                    <Card as="section" aria-labelledby="pm-working-calendar-holidays" className="space-y-default">
                        <Heading level={2} id="pm-working-calendar-holidays">
                            {tPage('holidaysHeading')}
                        </Heading>
                        <HolidaysPanel
                            calendar={data.workspace}
                            idPrefix="pm-workspace-calendar"
                            cachePath={SETTINGS_PATHS.workingCalendars}
                            basePath={SETTINGS_PATHS.workingCalendars}
                            canManage={canManage}
                        />
                    </Card>
                    <Card as="section" aria-labelledby="pm-working-calendar-teams-heading" className="space-y-default">
                        <Heading level={2} id="pm-working-calendar-teams-heading">
                            {tPage('teamsHeading')}
                        </Heading>
                        <p className="text-sm text-content-muted">{tPage('teamsBody')}</p>
                        {data.teams.length === 0 ? (
                            <p className="text-sm text-content-muted">{tPage('noTeams')}</p>
                        ) : (
                            <ul className="space-y-tight text-sm" data-testid="pm-working-calendar-teams">
                                {data.teams.map((team) => (
                                    <li key={team.teamId} className="flex flex-wrap items-center gap-default">
                                        <TextLink href={tenantHref(PM_SETTINGS_PAGES.teamWorkingCalendar(team.teamId))} tone="underline" className="text-content-emphasis">
                                            {team.teamName}
                                        </TextLink>
                                        <span className="text-content-muted">{team.calendarId ? tPage('teamOwn') : tPage('teamUsesWorkspace')}</span>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </Card>
                </>
            )}
        </DashboardLayout>
    );
}

/** Settings → Working calendars → a team: its own calendar, or the workspace's. */
export function TeamWorkingCalendarSettings({ teamId, affordances, back }: { teamId: string; affordances: PmSettingsAffordances; back?: PageHeaderBack }) {
    const tTeam = useTranslations('modules.pm.settings.workingCalendars');
    const toast = useToast();
    const { data, error } = useTeamWorkingCalendar(teamId);
    const { data: overview } = useWorkingCalendars();
    const { send, revalidate } = useSettingsApi();
    const undoDelete = useUndoDelete();
    const [busy, setBusy] = useState(false);
    const canManage = affordances.manageWorkConfig;
    const path = SETTINGS_PATHS.teamWorkingCalendar(teamId);
    const title = data ? tTeam('teamTitle', { team: data.teamName }) : tTeam('title');

    const save = async (input: { name: string; timeZone: string; workingWeekdays: IsoWeekday[] }) => {
        try {
            await send('PUT', path, input);
            await revalidate(path, SETTINGS_PATHS.workingCalendars);
            toast.success(tTeam('saved'));
            return null;
        } catch (err) {
            return refusalText(err, tTeam('failed'));
        }
    };

    const giveOwn = async () => {
        // Given up a moment ago: the server still has it, with its holidays.
        if (takeBackRemoval(path)) return;
        const ws = overview?.workspace;
        setBusy(true);
        const failure = await save({
            name: data?.teamName ?? tTeam('title'),
            timeZone: ws?.timeZone ?? 'UTC',
            workingWeekdays: ws?.workingWeekdays ?? [1, 2, 3, 4, 5],
        });
        setBusy(false);
        if (failure) toast.error(failure);
    };

    return (
        <DashboardLayout header={{ title, description: tTeam('teamDescription'), back }} data-testid="pm-team-working-calendar-page">
            {error && <p role="alert">{refusalText(error, tTeam('loadFailed'))}</p>}
            {data && !data.calendar && (
                <Card as="section" aria-labelledby="pm-team-calendar-none" className="space-y-default">
                    <Heading level={2} id="pm-team-calendar-none">
                        {tTeam('teamUsesWorkspaceHeading')}
                    </Heading>
                    <p className="text-sm text-content-muted">{tTeam('teamUsesWorkspaceBody')}</p>
                    {canManage && <Button id="pm-team-calendar-give" variant="secondary" text={tTeam('giveOwn')} loading={busy} onClick={() => void giveOwn()} />}
                </Card>
            )}
            {data?.calendar && (
                <>
                    <Card as="section" aria-labelledby="pm-team-calendar-heading" className="space-y-default">
                        <Heading level={2} id="pm-team-calendar-heading">
                            {tTeam('teamCalendarHeading')}
                        </Heading>
                        <CalendarForm calendar={data.calendar} idPrefix="pm-team-calendar" canManage={canManage} onSave={save} />
                        {canManage && (
                            <Button
                                id="pm-team-calendar-remove"
                                variant="secondary"
                                text={tTeam('useWorkspace')}
                                onClick={() =>
                                    undoDelete<TeamWorkingCalendarData>({
                                        path,
                                        without: (current) => (current ? { ...current, calendar: null } : current),
                                        deletePath: path,
                                        message: tTeam('teamCalendarRemoved', { team: data.teamName }),
                                        alsoRevalidate: [SETTINGS_PATHS.workingCalendars],
                                    })
                                }
                            />
                        )}
                    </Card>
                    <Card as="section" aria-labelledby="pm-team-calendar-holidays" className="space-y-default">
                        <Heading level={2} id="pm-team-calendar-holidays">
                            {tTeam('holidaysHeading')}
                        </Heading>
                        <HolidaysPanel
                            calendar={data.calendar}
                            idPrefix="pm-team-calendar"
                            cachePath={path}
                            basePath={path}
                            canManage={canManage}
                            extraCopy={overview ? { label: tTeam('copyWorkspace'), holidays: overview.workspace.holidays } : undefined}
                        />
                    </Card>
                </>
            )}
        </DashboardLayout>
    );
}
