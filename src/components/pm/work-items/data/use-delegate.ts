'use client';

/**
 * A PM work item's agent and its sessions on the item's page (Islestone module
 * 6.3b): the read (`GET …/pm/work-items/:id/delegate`, one SWR key the page and
 * the sheet share, read again by the `delegate` part notice as the agent works)
 * and every write a person makes there. Each write is answered with the fresh
 * delegate, which replaces the cached one. What the page offers comes from the
 * answer's `affordances`; nothing here decides who may.
 *
 * Handing over and taking off name the item's version, so a person never
 * replaces an agent somebody else has put on the item meanwhile.
 */
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';

import { useToast } from '@/components/ui/hooks';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { ApiClientError, pmSend } from '@/lib/pm/data/api-client';
import type { DelegateOption, WorkItemDelegateDto } from '@/lib/pm/delegate/types';
import type { WorkItemDetailData } from '@/lib/pm/work-items/types';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { DELEGATES_IN_USE_PATH } from './use-delegates-in-use';
import { useRefusalText } from './use-field-sets';
import { itemPaths } from './use-work-item-collab';
import { toRow } from './use-work-item-mutations';
import { useWorkItemCache, workItemDetailPath } from './work-item-cache';

/** The delegate's path under the item (tenant-relative). */
export const delegatePath = (itemId: string) => `${workItemDetailPath(itemId)}/delegate`;

export function useWorkItemDelegate(itemId: string) {
    return useTenantSWR<WorkItemDelegateDto>(delegatePath(itemId));
}

const NO_OPTIONS: readonly DelegateOption[] = [];

/** The agents an item can be handed to now; read only for a person who may hand one over. */
export function useDelegateOptions(may: boolean): readonly DelegateOption[] {
    return useTenantSWR<{ items: DelegateOption[] }>(may ? '/pm/delegates' : null).data?.items ?? NO_OPTIONS;
}

/** A write's outcome: null when it was saved, else the sentence to show. */
export type DelegateWriteResult = string | null;

export function useDelegateWrites(itemId: string) {
    const cache = useWorkItemCache();
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const tWrites = useTranslations('modules.pm.workItems.delegate');
    const refusalText = useRefusalText();

    return useMemo(() => {
        const path = delegatePath(itemId);
        const url = (sub = '') => apiUrl(`${path}${sub}`);

        /** The item (its assignee, its version, its row in every list) and what is read beside it. */
        async function readAgain() {
            const fresh = (await cache.revalidateItem(itemId)) as WorkItemDetailData | undefined;
            if (fresh) cache.applyRow(toRow(fresh));
            void cache.revalidatePath(itemPaths(itemId).activity);
            // Who an agent asks is not on the row, so the client cannot place it there.
            cache.revalidateLists((f) => f.agentAsks !== undefined);
        }

        /** Send a write; its answer is the fresh delegate. A refusal reads everything again and returns the reason. */
        async function write(send: () => Promise<WorkItemDelegateDto>): Promise<DelegateWriteResult> {
            try {
                const answer = await send();
                await cache.setPath<WorkItemDelegateDto>(path, () => answer);
                await readAgain();
                return null;
            } catch (err) {
                void cache.revalidatePath(path);
                void readAgain();
                if (!(err instanceof ApiClientError)) throw err;
                return refusalText(err, tWrites('failed'));
            }
        }

        /** A write from a button: a refusal is a toast. */
        async function act(send: () => Promise<WorkItemDelegateDto>): Promise<void> {
            const failure = await write(send);
            if (failure) toast.error(failure);
        }

        return {
            /** Hand the item to an agent, with what the person asks of it (`PUT …/delegate`). */
            async handOver(version: number, agentId: string, text: string): Promise<DelegateWriteResult> {
                const failure = await write(() => pmSend<WorkItemDelegateDto>('PUT', url(), { agentId, text: text.trim() ? text : null }, { ifMatch: version }));
                if (!failure) void cache.revalidatePath(DELEGATES_IN_USE_PATH);
                return failure;
            },

            /** Write to the agent at work. */
            send(text: string): Promise<DelegateWriteResult> {
                return write(() => pmSend<WorkItemDelegateDto>('POST', url('/messages'), { text }));
            },

            /** Stop the agent; it stays the item's delegate. */
            stop(): Promise<void> {
                return act(() => pmSend<WorkItemDelegateDto>('POST', url('/stop')));
            },

            /** Take the agent off the item, stopping it when it is at work. */
            takeOff(version: number): Promise<void> {
                return act(() => pmSend<WorkItemDelegateDto>('DELETE', url(), undefined, { ifMatch: version }));
            },
        };
    }, [itemId, cache, apiUrl, toast, tWrites, refusalText]);
}
