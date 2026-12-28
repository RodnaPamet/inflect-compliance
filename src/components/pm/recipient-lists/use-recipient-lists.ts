'use client';

/**
 * The PM recipient lists' reads and writes in the browser (Islestone module
 * A12g2; Islestone's `use-recipient-lists.ts`, sub-phase 2.7e, same
 * licensor). Reads go through the tenant SWR cache at the routes' own paths,
 * so a write reads again exactly the lists it changed. Taking a person off a
 * list goes through the undo toast: they leave at once and the change is sent
 * when the window closes. Archiving is not a delete (Islestone's decision 141)
 * and is sent at once.
 *
 * Nothing here decides who may write: the pages receive that from the server.
 */
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';
import { useSWRConfig } from 'swr';

import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { ApiClientError, pmSend } from '@/lib/pm/data/api-client';
import type { RecipientListData } from '@/lib/pm/recipient-lists/types';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

/** The lists' paths: `projectId` null is the workspace's scope. */
export const RECIPIENT_LIST_PATHS = {
    scope: (projectId: string | null) => (projectId ? `/pm/projects/${encodeURIComponent(projectId)}/recipient-lists` : '/pm/recipient-lists'),
    scopeAll: (projectId: string | null) => `${RECIPIENT_LIST_PATHS.scope(projectId)}?includeArchived=1`,
    one: (list: Pick<RecipientListData, 'id' | 'projectId'>) => `${RECIPIENT_LIST_PATHS.scope(list.projectId)}/${encodeURIComponent(list.id)}`,
    /** The live lists usable on one project's items, or on any visible project's. */
    usableOn: (projectId: string) => `/pm/recipient-lists?projectId=${encodeURIComponent(projectId)}`,
    usable: '/pm/recipient-lists?usable=1',
} as const;

/** One scope's lists, archived included. */
export const useRecipientLists = (projectId: string | null) => useTenantSWR<RecipientListData[]>(RECIPIENT_LIST_PATHS.scopeAll(projectId));
/** The workspace's live lists: the picker of a type's default review steps (A13e). Read only while `enabled`. */
export const useWorkspaceRecipientLists = (enabled: boolean) => useTenantSWR<RecipientListData[]>(enabled ? RECIPIENT_LIST_PATHS.scope(null) : null);
/** The live lists usable on a project's items: the pickers of the watchers panel and of a review step. Read only while `projectId` is given. */
export const useUsableRecipientLists = (projectId: string | null) => useTenantSWR<RecipientListData[]>(projectId ? RECIPIENT_LIST_PATHS.usableOn(projectId) : null);
/** The live lists usable on any visible project's items: the intake settings' pickers. */
export const useAllUsableRecipientLists = (enabled: boolean) => useTenantSWR<RecipientListData[]>(enabled ? RECIPIENT_LIST_PATHS.usable : null);

const refusal = (err: unknown, fallback: string): string => (err instanceof ApiClientError && err.reason ? err.reason : fallback);

export function useRecipientListWrites(projectId: string | null) {
    const apiUrl = useTenantApiUrl();
    const { mutate } = useSWRConfig();
    const toast = useToast();
    const triggerUndo = useToastWithUndo();
    const t = useTranslations('modules.pm.recipientLists');

    return useMemo(() => {
        const key = apiUrl(RECIPIENT_LIST_PATHS.scopeAll(projectId));
        const reread = () => mutate(key);
        const setMembers = (listId: string, change: (ids: string[]) => string[]) =>
            mutate<RecipientListData[]>(key, (lists) => lists?.map((l) => (l.id === listId ? { ...l, memberUserIds: change(l.memberUserIds) } : l)), { revalidate: false });
        /** Send, then read again; a refusal answers its sentence. */
        const save = async (send: () => Promise<unknown>): Promise<string | null> => {
            try {
                await send();
                return null;
            } catch (err) {
                return refusal(err, t('failed'));
            } finally {
                await reread();
            }
        };
        const saveOrToast = async (send: () => Promise<unknown>): Promise<boolean> => {
            const refused = await save(send);
            if (refused) toast.error(refused);
            return refused === null;
        };
        return {
            create: (input: { name: string; description: string | null }) => save(() => pmSend('POST', apiUrl(RECIPIENT_LIST_PATHS.scope(projectId)), input)),
            update: (list: RecipientListData, input: { name: string; description: string | null }) => save(() => pmSend('PATCH', apiUrl(RECIPIENT_LIST_PATHS.one(list)), input)),
            addMember: (list: RecipientListData, userId: string) => saveOrToast(() => pmSend('PATCH', apiUrl(`${RECIPIENT_LIST_PATHS.one(list)}/members`), { add: [userId] })),
            removeMember(list: RecipientListData, userId: string, name: string) {
                const putBack = () => void setMembers(list.id, (ids) => (ids.includes(userId) ? ids : [...ids, userId]));
                void setMembers(list.id, (ids) => ids.filter((id) => id !== userId));
                triggerUndo({
                    message: t('memberRemoved', { name, list: list.name }),
                    undoMessage: t('undo'),
                    action: () => pmSend('PATCH', apiUrl(`${RECIPIENT_LIST_PATHS.one(list)}/members`), { remove: [userId] }),
                    undoAction: putBack,
                    onCommit: () => void reread(),
                    onError: (err) => {
                        putBack();
                        void reread();
                        toast.error(refusal(err, t('failed')));
                    },
                });
            },
            async setArchived(list: RecipientListData, archived: boolean) {
                const done = await saveOrToast(() => pmSend('POST', apiUrl(`${RECIPIENT_LIST_PATHS.one(list)}/archive`), { archived }));
                if (done) toast.success(archived ? t('archived', { name: list.name }) : t('restored', { name: list.name }));
            },
        };
    }, [apiUrl, mutate, projectId, t, toast, triggerUndo]);
}
