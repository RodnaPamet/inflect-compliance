'use client';

/**
 * A PM work item's agent among its properties (Islestone module 6.3b): beside
 * the assignee, who stays a person. Somebody who may hand work to agents picks
 * one, which opens the hand-over, or "No agent", which takes it off; everybody
 * else reads its name. Each agent offered says when it starts (`agentStart`). A workspace with no agent to hand work to sees no row.
 */
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';

import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { agentStart, delegateDoing, type AgentStart } from '@/lib/pm/delegate/doing';
import { isClosedCategory } from '@/lib/pm/work-items/field-sets';
import type { WorkItemDetailData } from '@/lib/pm/work-items/types';

import { DelegateMark } from '../badges';
import { useDelegateOptions, useDelegateWrites, useWorkItemDelegate } from '../data/use-delegate';
import { useWorkConfig } from '../data/use-work-config';
import { HandOverDialog } from './HandOverDialog';
import { PropertyRow } from './PropertyRow';

type AgentOption = ComboboxOption<{ starts: AgentStart }>;

const SAYS_WHEN = { NOW: 'startsHere', NEXT_MONTH: 'notThisMonth', ELSEWHERE: 'worksElsewhere' } as const satisfies Record<AgentStart, string>;

export function DelegateProperty({ item }: { item: WorkItemDetailData }) {
    const tProperty = useTranslations('modules.pm.workItems');
    const { data } = useWorkItemDelegate(item.id);
    const writes = useDelegateWrites(item.id);
    const may = data?.affordances.delegate === true && !isClosedCategory(item.stateCategory);
    const ready = useDelegateOptions(may);
    const mayAssign = useWorkConfig().affordances.assign;
    const [chosen, setChosen] = useState<{ id: string; name: string; starts: AgentStart } | null>(null);
    const current = data?.delegate ?? null;
    const options = useMemo<AgentOption[]>(() => {
        const agents: AgentOption[] = ready.map((a) => ({ value: a.id, label: a.name, meta: { starts: agentStart(a) } }));
        // The item's own agent stays named while it cannot take work.
        if (current && !agents.some((o) => o.value === current.id)) agents.unshift({ value: current.id, label: current.name ?? tProperty('delegateList.removedAgent') });
        return [{ value: '', label: tProperty('delegate.nobody') }, ...agents];
    }, [ready, current, tProperty]);

    if (!item.delegate && !(may && ready.length > 0)) return null;
    const id = `pm-delegate-${item.id}`;
    const live = data?.sessions[0]?.endedAt === null ? data.sessions[0] : null;
    const choose = (o: AgentOption | null) => {
        const agentId = o ? String(o.value) : '';
        if (!o || agentId === (current?.id ?? '')) return;
        if (agentId === '') void writes.takeOff(item.version);
        else setChosen({ id: agentId, name: String(o.label), starts: o.meta?.starts ?? 'ELSEWHERE' });
    };
    return (
        <PropertyRow label={tProperty('fields.delegate')} htmlFor={may ? id : undefined}>
            {may ? (
                <Combobox
                    id={id}
                    selected={options.find((o) => o.value === (current?.id ?? '')) ?? null}
                    setSelected={choose}
                    options={options}
                    optionDescription={(o) => (o.meta ? tProperty(`delegate.${SAYS_WHEN[o.meta.starts]}`) : null)}
                    caret
                    matchTriggerWidth
                    searchPlaceholder={tProperty('delegate.search')}
                />
            ) : (
                <DelegateMark delegate={item.delegate} doing={live && delegateDoing(live)} />
            )}
            {chosen && (
                <HandOverDialog
                    agentName={chosen.name}
                    starts={chosen.starts}
                    stops={live ? (live.agent.name ?? tProperty('delegateList.removedAgent')) : null}
                    unassigned={item.assigneeId === null && mayAssign}
                    onClose={() => setChosen(null)}
                    onHandOver={(text) => writes.handOver(item.version, chosen.id, text)}
                />
            )}
        </PropertyRow>
    );
}
