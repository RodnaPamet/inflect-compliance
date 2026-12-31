'use client';

/**
 * The builder's choosers (Islestone module A35e; Islestone's
 * `builder/pickers.tsx`, sub-phase 5.1b, same licensor): one and many on the
 * shared `Combobox`, labelled through `FormField`, a small set of choices as
 * radio buttons, and the option lists the builder offers, from the page's view
 * configuration and the roster, never from the rows a list happens to show.
 */
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';

import { useProjectLabel } from '@/components/pm/projects/access/PrivateMark';
import { usePersonOptions, useWorkConfig, type PeopleOf } from '@/components/pm/work-items/data/use-work-config';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { WORK_ITEM_PRIORITIES } from '@/lib/pm/automation/action-config';
import type { RuleDraft } from '@/lib/pm/automation/rule-draft';
import { WORKFLOW_STATE_CATEGORIES } from '@/lib/pm/work-items/types';

import { fieldKind } from '../rule-words';

export interface Option {
    value: string;
    label: string;
}

interface ChooserProps {
    id?: string;
    options: readonly Option[];
    placeholder: string;
    disabled?: boolean;
}

/** One of `options`, or none (''). */
export function Choose({ value, options, onChange, ...rest }: ChooserProps & { value: string; onChange: (v: string) => void }) {
    const choices = useMemo<ComboboxOption[]>(() => options.map((o) => ({ ...o })), [options]);
    return <Combobox selected={choices.find((o) => o.value === value) ?? null} setSelected={(o) => onChange(o?.value ?? '')} options={choices} matchTriggerWidth caret {...rest} />;
}

/** Any of `options`. */
export function ChooseMany({ values, options, onChange, ...rest }: ChooserProps & { values: readonly string[]; onChange: (v: string[]) => void }) {
    const choices = useMemo<ComboboxOption[]>(() => options.map((o) => ({ ...o })), [options]);
    return <Combobox multiple selected={choices.filter((o) => values.includes(o.value))} setSelected={(chosen) => onChange(chosen.map((o) => o.value))} options={choices} matchTriggerWidth caret {...rest} />;
}

/** A few choices, all of them shown. */
export function ChooseRadio<T extends string>({ idPrefix, label, value, options, onChange }: { idPrefix: string; label: string; value: T; options: ReadonlyArray<{ value: T; label: string }>; onChange: (v: T) => void }) {
    return (
        <RadioGroup value={value} onValueChange={(v) => onChange(v as T)} aria-label={label}>
            {options.map((o) => (
                <label key={o.value} className="flex items-center gap-tight text-sm" htmlFor={`${idPrefix}-${o.value}`}>
                    <RadioGroupItem id={`${idPrefix}-${o.value}`} value={o.value} />
                    {o.label}
                </label>
            ))}
        </RadioGroup>
    );
}

/** Everybody a rule names, in its action and in its trigger's filter. */
export function peopleNamedIn(d: RuleDraft): string[] {
    const inFilter = d.filterRows.filter((r) => fieldKind(r.field) === 'person').flatMap((r) => r.value.split(','));
    const waitingOn = d.setField.field === 'waitingOn' ? [d.setField.targetId] : [];
    return [...d.notify.userIds, d.createItem.assigneeId, ...waitingOn, d.assign.userId, ...d.reviewStep.memberIds, ...inFilter].map((id) => id.trim()).filter((id) => id !== '');
}

/** Every option list the builder offers; `peopleOf`: the projects its people are chosen for; `named`: whom the rule names already. */
export function useBuilderOptions(peopleOf: PeopleOf, named: readonly string[]) {
    const t = useTranslations('modules.pm.automations');
    const tCycle = useTranslations('modules.pm.workItems.cycle');
    const config = useWorkConfig();
    const { options: people } = usePersonOptions(peopleOf, named);
    const labelOf = useProjectLabel();
    return useMemo(() => {
        const teamName = new Map(config.teams.map((team) => [team.id, team.name]));
        const withTeam = (name: string, teamId: string) => (teamName.has(teamId) ? `${name} (${teamName.get(teamId)})` : name);
        const live = config.projects.filter((p) => !p.archived);
        const milestones = (projectId: string | null) => config.milestones.filter((m) => !projectId || m.projectId === projectId).map((m) => ({ value: m.id, label: m.name }));
        const lists = {
            project: live.map((p) => ({ value: p.id, label: labelOf(p) })),
            team: config.teams.map((team) => ({ value: team.id, label: team.name })),
            type: config.types.map((type) => ({ value: type.id, label: type.name })),
            state: config.states.map((s) => ({ value: s.id, label: withTeam(s.name, s.teamId) })),
            label: config.labels.map((l) => ({ value: l.id, label: l.name })),
            cycle: config.cycles.filter((c) => c.status !== 'completed').map((c) => ({ value: c.id, label: withTeam(c.name?.trim() || tCycle('numbered', { number: c.number }), c.teamId) })),
            milestone: milestones(null),
            goal: (config.goals ?? []).map((g) => ({ value: g.id, label: g.title })),
            person: people,
            firm: (config.firms ?? []).filter((f) => !f.retired).map((f) => ({ value: f.id, label: f.name })),
            category: WORKFLOW_STATE_CATEGORIES.map((c) => ({ value: c, label: t(`categories.${c}`) })),
            priority: WORK_ITEM_PRIORITIES.map((p) => ({ value: p, label: t(`priorities.${p}`) })),
        };
        return {
            ...lists,
            milestonesOf: milestones,
            /** A project's own states: its team's. */
            statesOf: (projectId: string): Option[] => {
                const teamId = config.projectById.get(projectId)?.teamId;
                return teamId ? config.statesOfTeam(teamId).map((s) => ({ value: s.id, label: s.name })) : [];
            },
            /** The values an event's field may be tested against, or `null` for one that is typed. */
            valuesOf: (field: string): readonly Option[] | null => {
                const kind = fieldKind(field);
                if (kind === null || kind === 'list' || kind === 'rule' || kind === 'webhook' || kind === 'chatChannel' || kind === 'agent') return null;
                return typeof kind === 'string' ? lists[kind] : kind.map((v) => ({ value: v, label: t(`values.${v}`) }));
            },
        };
    }, [config, labelOf, people, t, tCycle]);
}

export type BuilderOptions = ReturnType<typeof useBuilderOptions>;
