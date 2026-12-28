'use client';

/**
 * The PM module's intake reads and writes (Islestone module A8; Islestone's
 * `intake-data.ts`, same licensor, without the attachments, which come with
 * A31). Reads go through the tenant SWR cache
 * at the routes' own paths; writes go through `pmSend` and then revalidate
 * every intake read. Every triage write sends the version the person read in
 * `If-Match`. Nothing here decides who may write: the pages receive
 * `IntakeAffordances`, asked on the server.
 */
import { useCallback } from 'react';
import { useSWRConfig } from 'swr';

import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { ApiClientError, pmSend } from '@/lib/pm/data/api-client';
import type { IntakeBlockedSenderView, IntakeFormData, IntakeRequestDetail, IntakeRequestPage, IntakeView, OpenIntakeForm, ProjectIntakeSettings, SimilarRecords } from '@/lib/pm/intake/types';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

export const INTAKE_PATHS = {
    requests: (view: IntakeView, projectId?: string) =>
        `/pm/intake/requests?view=${view}${projectId ? `&projectId=${encodeURIComponent(projectId)}` : ''}&limit=100`,
    request: (id: string) => `/pm/intake/requests/${encodeURIComponent(id)}`,
    similar: (id: string) => `/pm/intake/requests/${encodeURIComponent(id)}/similar`,
    suggestion: (id: string) => `/pm/intake/requests/${encodeURIComponent(id)}/suggestion`,
    dismissSuggestion: (id: string) => `/pm/intake/requests/${encodeURIComponent(id)}/suggestion/dismiss`,
    count: (projectId: string) => `/pm/intake/requests/count?projectId=${encodeURIComponent(projectId)}`,
    forms: '/pm/intake/forms?includeArchived=1',
    form: (id: string) => `/pm/intake/forms/${encodeURIComponent(id)}`,
    openForms: '/pm/intake/open-forms',
    projects: '/pm/intake/projects',
    projectIntake: (projectId: string) => `/pm/projects/${encodeURIComponent(projectId)}/intake`,
    emailAddress: (projectId: string) => `/pm/projects/${encodeURIComponent(projectId)}/intake/email-address`,
    blockedSenders: '/pm/intake/blocked-senders',
    findBlockedSender: '/pm/intake/blocked-senders/find',
    blockedSender: (id: string) => `/pm/intake/blocked-senders/${encodeURIComponent(id)}`,
    send: (formId: string) => `/pm/intake/forms/${encodeURIComponent(formId)}/requests`,
} as const;

export const useIntakeRequests = (view: IntakeView, projectId?: string) => useTenantSWR<IntakeRequestPage>(INTAKE_PATHS.requests(view, projectId));
export const useIntakeRequest = (id: string | null) => useTenantSWR<IntakeRequestDetail>(id ? INTAKE_PATHS.request(id) : null);
/**
 * What looks like a request (7.2a). Asked once for a request that is shown and
 * again after a decision, not on focus and not after a failure: the server
 * compares a few hundred texts for it.
 */
export const useSimilarToRequest = (id: string) =>
    useTenantSWR<SimilarRecords>(INTAKE_PATHS.similar(id), { revalidateOnFocus: false, revalidateOnReconnect: false, shouldRetryOnError: false, keepPreviousData: false });
export const useIntakeForms = (enabled = true) => useTenantSWR<IntakeFormData[]>(enabled ? INTAKE_PATHS.forms : null);
export const useOpenIntakeForms = () => useTenantSWR<OpenIntakeForm[]>(INTAKE_PATHS.openForms);
export const useProjectIntakes = (enabled = true) => useTenantSWR<ProjectIntakeSettings[]>(enabled ? INTAKE_PATHS.projects : null);
export const useBlockedSenders = (enabled = true) => useTenantSWR<IntakeBlockedSenderView[]>(enabled ? INTAKE_PATHS.blockedSenders : null);
/** How many requests of a project wait for a decision (f5); undefined until they are counted, and when they could not be. */
export const useNewRequestCount = (projectId: string): number | undefined => useTenantSWR<{ total: number }>(INTAKE_PATHS.count(projectId)).data?.total;

/** The refusal a person reads: the server's sentence, or `fallback`. */
export function intakeRefusal(err: unknown, fallback: string): string {
    return err instanceof ApiClientError && err.reason ? err.reason : fallback;
}

/**
 * The writes, each followed by a revalidation of every intake read (lists,
 * counts, the request's detail), so the page and the rail agree.
 */
export function useIntakeApi() {
    const apiUrl = useTenantApiUrl();
    const { mutate } = useSWRConfig();
    const prefix = apiUrl('/pm/intake/');
    const projectsPrefix = apiUrl('/pm/projects/');
    const revalidateIntake = useCallback(
        () => mutate((key) => typeof key === 'string' && (key.startsWith(prefix) || (key.startsWith(projectsPrefix) && key.endsWith('/intake')))),
        [mutate, prefix, projectsPrefix],
    );
    const send = useCallback(
        async <T = unknown,>(method: 'POST' | 'PUT' | 'PATCH', path: string, body?: unknown, ifMatch?: number): Promise<T> => {
            const result = await pmSend<T>(method, apiUrl(path), body, ifMatch !== undefined ? { ifMatch } : {});
            await revalidateIntake();
            return result;
        },
        [apiUrl, revalidateIntake],
    );
    return { send, revalidateIntake };
}
