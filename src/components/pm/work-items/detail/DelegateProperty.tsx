'use client';

/**
 * A PM work item's agent among its properties (Islestone module 6.3b): beside
 * the assignee, who stays a person. Somebody who may hand work to agents picks
 * one, which opens the hand-over, or "No agent", which takes it off; everybody
 * else reads its name. A workspace with no agent to hand work to sees no row.
 */
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';

import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { isClosedCategory } from '@/lib/pm/work-items/field-sets';
import type { WorkItemDetailData } from '@/lib/pm/work-items/types';

import { DelegateMark } from '../badges';
import { useDelegateOptions, useDelegateWrites, useWorkItemDelegate } from '../data/use-delegate';
import { useWorkConfig } from '../data/use-work-config';
import { HandOverDialog } from './HandOverDialog';
import { PropertyRow } from './PropertyRow';

export function DelegateProperty({ item }: { item: WorkItemDetailData }) {
    const tProperty = useTranslations('modules.pm.workItems');
    const { data } = useWorkItemDelegate(item.id);
    const writes = useDelegateWrites(item.id);
    const may = data?.affordances.delegate === true && !isClosedCategory(item.stateCategory);
    const ready = useDelegateOptions(may);
    const mayAssign = useWorkConfig().affordances.assign;
    const [chosen, setChosen] = useState<{ id: string; name: string } | null>(null);
    const current = data?.delegate ?? null;
    const options = useMemo<ComboboxOption[]>(() => {
        const agents = ready.map((a) => ({ value: a.id, label: a.name }));
        // The item's own agent stays named while it cannot take work.
        if (current && !agents.some((o) => o.value === current.id)) agents.unshift({ value: current.id, label: current.name ?? tProperty('delegateList.removedAgent') });
        return [{ value: '', label: tProperty('delegate.nobody') }, ...agents];
    }, [ready, current, tProperty]);

    if (!item.delegate && !(may && ready.length > 0)) return null;
    const id = `pm-delegate-${item.id}`;
    const live = data?.sessions[0]?.endedAt === null ? data.sessions[0] : null;
    const choose = (o: ComboboxOption | null) => {
        const agentId = o ? String(o.value) : '';
        if (!o || agentId === (current?.id ?? '')) return;
        if (agentId === '') void writes.takeOff(item.version);
        else setChosen({ id: agentId, name: String(o.label) });
    };
    return (
        <PropertyRow label={tProperty('fields.delegate')} htmlFor={may ? id : undefined}>
            {may ? (
                <Combobox
                    id={id}
                    selected={options.find((o) => o.value === (current?.id ?? '')) ?? null}
                    setSelected={choose}
                    options={options}
                    caret
                    matchTriggerWidth
                    searchPlaceholder={tProperty('delegate.search')}
                />
            ) : (
                <DelegateMark delegate={item.delegate} />
            )}
            {chosen && (
                <HandOverDialog
                    agentName={chosen.name}
                    stops={live ? (live.agent.name ?? tProperty('delegateList.removedAgent')) : null}
                    unassigned={item.assigneeId === null && mayAssign}
                    onClose={() => setChosen(null)}
                    onHandOver={(text) => writes.handOver(item.version, chosen.id, text)}
                />
            )}
        </PropertyRow>
    );
}
