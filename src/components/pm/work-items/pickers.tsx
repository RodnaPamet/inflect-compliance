'use client';

/**
 * The PM work-item pickers, each a `Combobox` over a small set the server page
 * read (states, types, labels) or the member roster (`/pm/members`)
 * (Islestone module A3; Islestone's `pickers.tsx`, same licensor, cut to A1's
 * fields).
 */
import { useTranslations } from 'next-intl';
import { useMemo, type ReactNode } from 'react';

import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { type FirmChoice, firmKey } from '@/lib/pm/firms/firm';
import type { WorkItemPriority } from '@/lib/pm/work-items/types';

import { memberChoice, useMembersOf, useWorkConfig, type PeopleOf } from './data/use-work-config';
import { PRIORITY_ORDER } from './presentation';

interface PickerCommon {
    id?: string;
    /** The accessible name of the trigger when no `<label>` points at it. */
    label?: string;
    disabled?: boolean;
    /** Put here by a `FormField` with a description, so that it is read out with the field. */
    'aria-describedby'?: string;
}

export function StatePicker({
    teamId,
    value,
    current,
    onChange,
    ...common
}: PickerCommon & {
    teamId: string;
    value: string;
    /** The item's current state, offered even when it is archived. */
    current?: { id: string; name: string };
    onChange: (stateId: string) => void;
}) {
    const config = useWorkConfig();
    const options = useMemo<ComboboxOption[]>(() => {
        const live = config.statesOfTeam(teamId).map((s) => ({ value: s.id, label: s.name }));
        if (current && !live.some((o) => o.value === current.id)) live.unshift({ value: current.id, label: current.name });
        return live;
    }, [config, teamId, current]);
    return (
        <Combobox
            id={common.id}
            disabled={common.disabled}
            aria-describedby={common['aria-describedby']}
            selected={options.find((o) => o.value === value) ?? null}
            setSelected={(o) => o && o.value !== value && onChange(o.value)}
            options={options}
            caret
            matchTriggerWidth
            buttonProps={common.label ? { 'aria-label': common.label } : undefined}
        />
    );
}

/**
 * The member an item is assigned to, or nobody. With `trigger` it is an action
 * on several items (the bulk bar), not a field: nothing reads as chosen and
 * every choice is told, "Unassigned" included. `projectId` is whose people it offers,
 * here and below: the item's project, or those of all the items.
 */
export function AssigneePicker({ projectId, value, onChange, trigger, ...common }: PickerCommon & { projectId: PeopleOf; value: string | null; onChange: (userId: string | null) => void; trigger?: ReactNode }) {
    const tAssignee = useTranslations('modules.pm.workItems');
    const { members, isLoading } = useMembersOf(projectId);
    const options = useMemo<ComboboxOption[]>(
        () => [{ value: '', label: tAssignee('detail.unassigned') }, ...members.map((m) => ({ value: m.id, label: memberChoice(m) ?? tAssignee('detail.unknownMember') }))],
        [members, tAssignee],
    );
    return (
        <Combobox
            id={common.id}
            disabled={common.disabled}
            selected={trigger ? null : (options.find((o) => o.value === (value ?? '')) ?? null)}
            setSelected={(o) => o && (trigger || (o.value || null) !== value) && onChange(o.value || null)}
            options={isLoading ? undefined : options}
            caret
            trigger={trigger}
            searchPlaceholder={tAssignee('detail.searchMembers')}
            buttonProps={common.label ? { 'aria-label': common.label } : undefined}
        />
    );
}

/** Adds one member at a time: the button says so, and the people already there are not offered. */
export function AddMemberPicker({ projectId, label, exclude, onAdd, id, disabled }: { projectId: PeopleOf; label: string; exclude: readonly string[]; onAdd: (userId: string) => void; id?: string; disabled?: boolean }) {
    const tAdd = useTranslations('modules.pm.workItems');
    const { members, isLoading } = useMembersOf(projectId);
    const options = useMemo<ComboboxOption[]>(
        () => members.filter((m) => !exclude.includes(m.id)).map((m) => ({ value: m.id, label: memberChoice(m) ?? tAdd('detail.unknownMember') })),
        [members, exclude, tAdd],
    );
    return (
        <Combobox
            id={id}
            disabled={disabled}
            selected={null}
            setSelected={(o) => o && onAdd(o.value)}
            options={isLoading ? undefined : options}
            caret
            placeholder={label}
            searchPlaceholder={tAdd('detail.searchMembers')}
        />
    );
}

/**
 * Whom an open item waits on (A10a; Islestone's 2.4b): an active member, or
 * nobody. The assignee's roster (its owner decision 103); it never makes the
 * person accountable. With `firms` (8.4h) the workspace's firms stand after the
 * people, and the value is a person's id or a firm's key (`waitingOnKeyOf`); a retired
 * one is offered only where it is the value. `firm` is the one the item waits on, for a
 * page opened before the workspace had it.
 */
export function WaitingOnPicker({ projectId, value, onChange, firms = false, firm = null, ...common }: PickerCommon & { projectId: PeopleOf; value: string | null; onChange: (key: string | null) => void; firms?: boolean; firm?: { id: string; name: string } | null }) {
    const tWaiting = useTranslations('modules.pm.workItems');
    const config = useWorkConfig();
    const { members, isLoading } = useMembersOf(projectId);
    const options = useMemo<ComboboxOption[]>(() => {
        const people = members.map((m) => ({ value: m.id, label: memberChoice(m) ?? tWaiting('detail.unknownMember') }));
        const known = firms ? (config.firms ?? []) : [];
        const offered: readonly FirmChoice[] = [...known.filter((f) => !f.retired || firmKey(f.id) === value), ...(firm && !known.some((f) => f.id === firm.id) ? [firm] : [])];
        return [
            { value: '', label: tWaiting('detail.waitingOnNobody') },
            ...people,
            ...offered.map((f) => ({ value: firmKey(f.id), label: tWaiting(f.retired ? 'detail.waitingOnRetiredFirm' : 'detail.waitingOnFirm', { name: f.name }) })),
        ];
    }, [members, config, firms, firm, value, tWaiting]);
    return (
        <Combobox
            id={common.id}
            disabled={common.disabled}
            selected={options.find((o) => o.value === (value ?? '')) ?? null}
            setSelected={(o) => o && (o.value || null) !== value && onChange(o.value || null)}
            options={isLoading ? undefined : options}
            caret
            searchPlaceholder={tWaiting('detail.searchMembers')}
            buttonProps={common.label ? { 'aria-label': common.label } : undefined}
        />
    );
}

export function PriorityPicker({ value, onChange, ...common }: PickerCommon & { value: WorkItemPriority; onChange: (p: WorkItemPriority) => void }) {
    const tPriority = useTranslations('modules.pm.workItems');
    const options = useMemo<ComboboxOption[]>(() => PRIORITY_ORDER.map((p) => ({ value: p, label: tPriority(`priority.${p}`) })), [tPriority]);
    return (
        <Combobox
            id={common.id}
            disabled={common.disabled}
            aria-describedby={common['aria-describedby']}
            selected={options.find((o) => o.value === value) ?? null}
            setSelected={(o) => o && o.value !== value && onChange(o.value as WorkItemPriority)}
            options={options}
            caret
            hideSearch
            buttonProps={common.label ? { 'aria-label': common.label } : undefined}
        />
    );
}

export function TypePicker({ value, onChange, ...common }: PickerCommon & { value: string; onChange: (typeId: string) => void }) {
    const config = useWorkConfig();
    const options = useMemo<ComboboxOption[]>(() => config.types.map((ty) => ({ value: ty.id, label: ty.name })), [config]);
    return (
        <Combobox
            id={common.id}
            disabled={common.disabled}
            aria-describedby={common['aria-describedby']}
            selected={options.find((o) => o.value === value) ?? null}
            setSelected={(o) => o && o.value !== value && onChange(o.value)}
            options={options}
            caret
            hideSearch
            buttonProps={common.label ? { 'aria-label': common.label } : undefined}
        />
    );
}

/** Labels usable on an item of `teamId`: workspace labels and the team's. */
export function LabelsPicker({ teamId, value, onChange, ...common }: PickerCommon & { teamId: string | null; value: string[]; onChange: (next: string[]) => void }) {
    const tLabels = useTranslations('modules.pm.workItems');
    const config = useWorkConfig();
    const options = useMemo<ComboboxOption[]>(
        () => config.labels.filter((l) => l.teamId === null || l.teamId === teamId).map((l) => ({ value: l.id, label: l.name })),
        [config, teamId],
    );
    return (
        <Combobox
            id={common.id}
            disabled={common.disabled}
            aria-describedby={common['aria-describedby']}
            multiple
            selected={options.filter((o) => value.includes(o.value))}
            setSelected={(opts) => onChange(opts.map((o) => o.value))}
            options={options}
            caret
            placeholder={tLabels('detail.noLabels')}
            buttonProps={common.label ? { 'aria-label': common.label } : undefined}
        />
    );
}

/**
 * The item's cycle (A6c; Islestone's 2.5a): the team's cycles that take
 * items, oldest first, and "No cycle". The held one stays offered when it has
 * completed, so the picker can show it.
 */
export function CyclePicker({
    teamId,
    value,
    onChange,
    ...common
}: PickerCommon & { teamId: string; value: string | null; onChange: (cycleId: string | null) => void }) {
    const tCycle = useTranslations('modules.pm.workItems');
    const config = useWorkConfig();
    const options = useMemo<ComboboxOption[]>(() => {
        const name = (c: { name: string | null; number: number }) => c.name?.trim() || tCycle('cycle.numbered', { number: c.number });
        const open = config.openCyclesOfTeam(teamId).map((c) => ({ value: c.id, label: c.status === 'current' ? tCycle('cycle.currentLabel', { name: name(c) }) : name(c) }));
        const held = value ? config.cycleById.get(value) : undefined;
        if (held && !open.some((o) => o.value === held.id)) open.unshift({ value: held.id, label: name(held) });
        return [{ value: '', label: tCycle('cycle.none') }, ...open];
    }, [config, teamId, value, tCycle]);
    return (
        <Combobox
            id={common.id}
            disabled={common.disabled}
            selected={options.find((o) => o.value === (value ?? '')) ?? null}
            setSelected={(o) => o && (o.value || null) !== value && onChange(o.value || null)}
            options={options}
            caret
            hideSearch
            buttonProps={common.label ? { 'aria-label': common.label } : undefined}
        />
    );
}

/**
 * The item's own goal (A16c; Islestone's 3.2a): the live, unarchived goals the
 * reader may see, nested by their parents, and "No goal". A goal the item
 * names that is no longer offered stays shown as such.
 */
export function GoalPicker({ value, onChange, ...common }: PickerCommon & { value: string | null; onChange: (goalId: string | null) => void }) {
    const tGoal = useTranslations('modules.pm.workItems');
    const config = useWorkConfig();
    const options = useMemo<ComboboxOption[]>(() => {
        const goals = config.goals ?? [];
        const byId = new Map(goals.map((g) => [g.id, g]));
        const depthOf = (id: string | null, d = 0): number => (id && byId.has(id) && d < 3 ? depthOf(byId.get(id)!.parentId, d + 1) : d);
        const out: ComboboxOption[] = [{ value: '', label: tGoal('goal.none') }];
        for (const g of goals) out.push({ value: g.id, label: `${'· '.repeat(depthOf(g.parentId))}${g.title}` });
        if (value && !byId.has(value)) out.push({ value, label: tGoal('goal.unavailable') });
        return out;
    }, [config, tGoal, value]);
    return (
        <Combobox
            id={common.id}
            disabled={common.disabled}
            selected={options.find((o) => o.value === (value ?? '')) ?? null}
            setSelected={(o) => o && (o.value || null) !== value && onChange(o.value || null)}
            options={options}
            caret
            buttonProps={common.label ? { 'aria-label': common.label } : undefined}
        />
    );
}

/**
 * The item's milestone (A7b; Islestone's 2.5b): its project's milestones in
 * the project's order, and "No milestone".
 */
export function MilestonePicker({
    projectId,
    value,
    onChange,
    ...common
}: PickerCommon & { projectId: string; value: string | null; onChange: (milestoneId: string | null) => void }) {
    const tMilestone = useTranslations('modules.pm.workItems');
    const config = useWorkConfig();
    const options = useMemo<ComboboxOption[]>(
        () => [{ value: '', label: tMilestone('milestone.none') }, ...config.milestonesOfProject(projectId).map((m) => ({ value: m.id, label: m.name }))],
        [config, projectId, tMilestone],
    );
    return (
        <Combobox
            id={common.id}
            disabled={common.disabled}
            selected={options.find((o) => o.value === (value ?? '')) ?? null}
            setSelected={(o) => o && (o.value || null) !== value && onChange(o.value || null)}
            options={options}
            caret
            hideSearch
            buttonProps={common.label ? { 'aria-label': common.label } : undefined}
        />
    );
}
