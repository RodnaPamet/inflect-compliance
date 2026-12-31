'use client';

/**
 * The PM module's settings → Workload (Islestone module A21c; Islestone's
 * `components/workload/WorkloadSettings.tsx`, sub-phase 3.5, same licensor;
 * its owner decisions 284, 285, 288 and 298): the workspace's default weekly
 * hours; a members table (name, capacity in force, its calendar, the next
 * change) with "Change capacity" (from a Monday, hours, calendar) and removing
 * a future change through the undo toast; and any member's time off as the
 * same month of dates, with its types. Every write follows
 * `workloadAffordances`, asked on the server; nothing here asks a role or a
 * key.
 */
import { useTranslations } from 'next-intl';
import { useMemo, useState, type FormEvent } from 'react';

import { DashboardLayout } from '@/components/layout/DashboardLayout';
import type { PageHeaderBack } from '@/components/layout/PageHeader';
import { TimeOffCalendar } from '@/components/pm/workload/TimeOffCalendar';
import { useHoursText } from '@/components/pm/workload/use-hours-text';
import { useWorkloadMembers, useWorkloadSettings, useWorkloadWrites } from '@/components/pm/workload/use-workload';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import { Input } from '@/components/ui/input';
import { DataTable, createColumns } from '@/components/ui/table';
import { addDays, isoWeekday, weekStartOf } from '@/lib/pm/time/week';
import { parseDuration } from '@/lib/pm/work-items/estimate';
import { WORKLOAD_LIMITS } from '@/lib/pm/workload/time-off';
import type { WorkloadAffordances, WorkloadMemberRow, WorkloadMembersData } from '@/lib/pm/workload/types';
import { Card } from '@inflect/ui/components/ui/card';
import { Heading } from '@inflect/ui/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';

import { SettingsFormModal } from './SettingsFormModal';
import { WhoMayChange } from './WhoMayChange';

/** Weekly minutes from what was typed, or `null` when they are not 0 to 100 hours. */
function weeklyOf(text: string): number | null {
    const m = parseDuration(text);
    return m === null || m < 0 || m > WORKLOAD_LIMITS.weeklyMinutesMax ? null : m;
}

export function WorkloadSettings({ affordances, today, back }: { affordances: WorkloadAffordances; today: string; back?: PageHeaderBack }) {
    const t = useTranslations('modules.pm.settings.workload');
    const { manage } = affordances;
    const { data: members, error } = useWorkloadMembers(manage);
    return (
        <DashboardLayout header={{ title: t('title'), description: t('description'), back }} data-testid="pm-workload-settings">
            {!manage && <WhoMayChange>{t('readOnly')}</WhoMayChange>}
            <DefaultCapacity canManage={manage} />
            {error && (
                <p role="alert" className="text-sm text-content-error">
                    {t('members.loadFailed')}
                </p>
            )}
            {members && <MembersCapacity data={members} />}
            {members && <MembersTimeOff data={members} today={today} />}
        </DashboardLayout>
    );
}

function DefaultCapacity({ canManage }: { canManage: boolean }) {
    const tDefault = useTranslations('modules.pm.settings.workload.default');
    const hours = useHoursText();
    const toast = useToast();
    const { data, error } = useWorkloadSettings();
    const writes = useWorkloadWrites();
    const [typed, setTyped] = useState<string | null>(null);
    const [refusal, setRefusal] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const value = typed ?? (data ? hours(data.defaultWeeklyMinutes) : '');

    const submit = async (e: FormEvent) => {
        e.preventDefault();
        if (!data) return;
        const minutes = weeklyOf(value);
        if (minutes === null) return setRefusal(tDefault('invalid'));
        setSaving(true);
        const refused = await writes.setDefault(minutes, data.version);
        setSaving(false);
        setRefusal(refused);
        if (refused) return;
        setTyped(null);
        toast.success(tDefault('saved'));
    };

    return (
        <Card as="section" aria-labelledby="pm-workload-default-heading" className="space-y-default">
            <Heading level={2} id="pm-workload-default-heading">
                {tDefault('heading')}
            </Heading>
            <p className="text-sm text-content-muted">{tDefault('body')}</p>
            {error && (
                <p role="alert" className="text-sm text-content-error">
                    {tDefault('loadFailed')}
                </p>
            )}
            {data && !canManage && (
                <p className="text-sm" data-testid="pm-workload-default-value">
                    {tDefault('value', { hours: hours(data.defaultWeeklyMinutes) })}
                </p>
            )}
            {data && canManage && (
                <form onSubmit={submit} className="space-y-default">
                    <FormField label={tDefault('label')} description={tDefault('hint')} error={refusal ?? undefined}>
                        <Input id="pm-workload-default-hours" value={value} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
                    </FormField>
                    <Button id="pm-workload-default-save" type="submit" variant="primary" text={tDefault('save')} loading={saving} />
                </form>
            )}
        </Card>
    );
}

function MembersCapacity({ data }: { data: WorkloadMembersData }) {
    const tMembers = useTranslations('modules.pm.settings.workload.members');
    const hours = useHoursText();
    const writes = useWorkloadWrites();
    const [changing, setChanging] = useState<WorkloadMemberRow | null>(null);

    const columns = useMemo(() => {
        const nameOf = (m: WorkloadMemberRow) => m.name ?? tMembers('unnamed');
        const calendarOf = (teamId: string | null | undefined) => (teamId ? (data.teams.find((x) => x.id === teamId)?.name ?? tMembers('teamGone')) : tMembers('workspaceCalendar'));
        return createColumns<WorkloadMemberRow>([
            { id: 'name', header: tMembers('name'), cell: ({ row }) => nameOf(row.original) },
            {
                id: 'capacity',
                header: tMembers('capacity'),
                cell: ({ row: { original: m } }) => <span className="tabular-nums">{m.inForce ? hours(m.inForce.weeklyMinutes) : tMembers('usesDefault', { hours: hours(data.defaultWeeklyMinutes) })}</span>,
            },
            { id: 'calendar', header: tMembers('calendar'), cell: ({ row }) => calendarOf(row.original.inForce?.calendarTeamId) },
            {
                id: 'next',
                header: tMembers('next'),
                cell: ({ row: { original: m } }) => {
                    const { next } = m;
                    if (!next) return <span className="text-content-muted">{tMembers('none')}</span>;
                    return (
                        <span className="flex flex-wrap items-center gap-tight">
                            {tMembers('nextValue', { hours: hours(next.weeklyMinutes), date: formatDate(next.effectiveFrom) })}
                            <Button variant="ghost" size="sm" text={tMembers('removeNext')} aria-label={tMembers('removeNextNamed', { name: nameOf(m) })} onClick={() => writes.removeCapacity(next)} />
                        </span>
                    );
                },
            },
            {
                id: 'actions',
                header: tMembers('actions'),
                cell: ({ row: { original: m } }) => (
                    <Button variant="secondary" size="sm" text={tMembers('change')} aria-label={tMembers('changeNamed', { name: nameOf(m) })} onClick={() => setChanging(m)} />
                ),
            },
        ]);
    }, [data, hours, tMembers, writes]);

    return (
        <Card as="section" aria-labelledby="pm-workload-members-heading" className="space-y-default">
            <Heading level={2} id="pm-workload-members-heading">
                {tMembers('heading')}
            </Heading>
            <p className="text-sm text-content-muted">{tMembers('body')}</p>
            <DataTable<WorkloadMemberRow>
                data={data.members}
                columns={columns}
                getRowId={(m) => m.userId}
                selectionEnabled={false}
                emptyState={tMembers('empty')}
                resourceName={(plural) => (plural ? tMembers('resourcePlural') : tMembers('resource'))}
                data-testid="pm-workload-members"
            />
            {changing && <CapacityDialog member={changing} data={data} onClose={() => setChanging(null)} />}
        </Card>
    );
}

function CapacityDialog({ member, data, onClose }: { member: WorkloadMemberRow; data: WorkloadMembersData; onClose: () => void }) {
    const tCapacity = useTranslations('modules.pm.settings.workload.capacity');
    const hoursText = useHoursText();
    const writes = useWorkloadWrites();
    const [from, setFrom] = useState(addDays(weekStartOf(data.currentWeek), 7));
    const [hours, setHours] = useState(hoursText(member.inForce?.weeklyMinutes ?? data.defaultWeeklyMinutes));
    /** The team whose calendar counts; '' the workspace's. */
    const [team, setTeam] = useState(member.inForce?.calendarTeamId ?? '');
    const options = [{ value: '', label: tCapacity('workspaceCalendar') }, ...data.teams.map((x) => ({ value: x.id, label: x.name }))];

    const submit = async (): Promise<string | null> => {
        if (!from || isoWeekday(from) !== 1) return tCapacity('notMonday');
        const minutes = weeklyOf(hours);
        if (minutes === null) return tCapacity('invalid');
        const sameMonday = [member.inForce, member.next].find((r) => r?.effectiveFrom === from);
        return writes.setCapacity(member.userId, { effectiveFrom: from, weeklyMinutes: minutes, calendarTeamId: team || null }, sameMonday?.version);
    };

    return (
        <SettingsFormModal open onOpenChange={(open) => !open && onClose()} title={tCapacity('title', { name: member.name ?? tCapacity('unnamed') })} description={tCapacity('description')} submitLabel={tCapacity('save')} onSubmit={submit}>
            <FormField label={tCapacity('from')} description={tCapacity('fromHint')}>
                <DatePicker id="pm-capacity-from" value={parseYMD(from)} onChange={(d) => setFrom(toYMD(d) ?? '')} />
            </FormField>
            <FormField label={tCapacity('hours')} description={tCapacity('hoursHint')}>
                <Input id="pm-capacity-hours" value={hours} onChange={(e) => setHours(e.target.value)} autoComplete="off" />
            </FormField>
            <FormField label={tCapacity('calendar')} description={tCapacity('calendarHint')}>
                <Combobox id="pm-capacity-calendar" selected={options.find((o) => o.value === team) ?? null} setSelected={(o) => o && setTeam(o.value)} options={options} caret />
            </FormField>
        </SettingsFormModal>
    );
}

function MembersTimeOff({ data, today }: { data: WorkloadMembersData; today: string }) {
    const tTimeOff = useTranslations('modules.pm.settings.workload.timeOff');
    const [userId, setUserId] = useState<string | null>(data.members[0]?.userId ?? null);
    const options = data.members.map((m) => ({ value: m.userId, label: m.name ?? tTimeOff('unnamed') }));
    return (
        <Card as="section" aria-labelledby="pm-workload-time-off-heading" className="space-y-default">
            <Heading level={2} id="pm-workload-time-off-heading">
                {tTimeOff('heading')}
            </Heading>
            <p className="text-sm text-content-muted">{tTimeOff('body')}</p>
            <FormField label={tTimeOff('member')}>
                <Combobox id="pm-workload-time-off-member" selected={options.find((o) => o.value === userId) ?? null} setSelected={(o) => o && setUserId(o.value)} options={options} caret />
            </FormField>
            {/* The page's main act is the default capacity's save. */}
            {userId && <TimeOffCalendar key={userId} userId={userId} personId={userId} today={today} canWrite idPrefix="pm-member-time-off" addVariant="secondary" />}
        </Card>
    );
}
