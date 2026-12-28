'use client';

/**
 * The status reports' reads and writes in the browser (Islestone module 7.4b).
 * Reads go through the tenant SWR cache at the routes' own paths. Every write of a
 * draft names the version the person saw (`If-Match`) and answers the whole report,
 * which becomes the page's.
 *
 * Nothing here decides who may write: the pages receive that from the server.
 */
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { useSWRConfig } from 'swr';

import { tooLargeOf } from '@/components/pm/analytics/use-analytics';
import { apiGet } from '@/lib/api-client';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { ApiClientError, pmSend, refusalReasonOf } from '@/lib/pm/data/api-client';
import { reportClock } from '@/lib/pm/status/report-clock';
import type {
    StatusReportData,
    StatusReportDefinitionData,
    StatusReportDefinitionList,
    StatusReportFrequencyName,
    StatusReportListRow,
    StatusReportPage,
    StatusReportPeriod,
    StatusReportSectionKey,
    StatusReportTextDraft,
    StatusReportTextOffer,
} from '@/lib/pm/status/report-types';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import type { SavedSection } from './text-draft';

const ofProject = (projectId: string, rest: string) => `/pm/projects/${encodeURIComponent(projectId)}/${rest}`;
export const STATUS_REPORT_API = {
    definitions: (projectId: string) => ofProject(projectId, 'status-report-definitions'),
    definition: (projectId: string, id: string) => ofProject(projectId, `status-report-definitions/${encodeURIComponent(id)}`),
    reports: (projectId: string) => ofProject(projectId, 'status-reports'),
    report: (id: string) => `/pm/status-reports/${encodeURIComponent(id)}`,
    draftText: (id: string) => `/pm/status-reports/${encodeURIComponent(id)}/draft-text`,
} as const;

/** The sentence a person reads when a write is refused: the server's, or `fallback`. */
export const reportRefusal = (err: unknown, fallback: string): string => (err instanceof ApiClientError && err.reason ? err.reason : fallback);

export const useStatusReportDefinitions = (projectId: string) => useTenantSWR<StatusReportDefinitionList>(STATUS_REPORT_API.definitions(projectId));

/** A project's reports, the last drafted first; the pages after the first are read as somebody asks for them. */
export function useStatusReportList(projectId: string) {
    const apiUrl = useTenantApiUrl();
    const path = STATUS_REPORT_API.reports(projectId);
    const { data, error, isLoading } = useTenantSWR<StatusReportPage>(path);
    const [more, setMore] = useState<StatusReportPage | null>(null);
    const nextCursor = more ? more.nextCursor : (data?.nextCursor ?? null);
    const reports = useMemo<StatusReportListRow[]>(() => [...(data?.reports ?? []), ...(more?.reports ?? [])], [data, more]);
    const loadMore = async () => {
        const page = await apiGet<StatusReportPage>(apiUrl(`${path}?cursor=${encodeURIComponent(nextCursor ?? '')}`));
        setMore({ ...page, reports: [...(more?.reports ?? []), ...page.reports] });
    };
    return { reports, clock: reportClock(data?.timeZone ?? 'UTC'), nextCursor, loadMore, error, isLoading };
}

export interface DefinitionInput {
    name: string;
    frequency: StatusReportFrequencyName;
    sections: StatusReportSectionKey[];
    ownerUserId: string | null;
    /** Sent only where the deployment sends reports (7.4c); left out, both stay as they are. */
    recipientListId?: string | null;
    autoDraft?: boolean;
}

export function useDefinitionWrites(projectId: string) {
    const apiUrl = useTenantApiUrl();
    const { mutate } = useSWRConfig();
    return useMemo(() => {
        const send = async <T,>(method: 'POST' | 'PUT', path: string, body: unknown, ifMatch?: number): Promise<T> => {
            try {
                return await pmSend<T>(method, apiUrl(path), body, ifMatch === undefined ? {} : { ifMatch });
            } finally {
                await mutate(apiUrl(STATUS_REPORT_API.definitions(projectId)));
            }
        };
        return {
            create: (input: DefinitionInput) => send<StatusReportDefinitionData>('POST', STATUS_REPORT_API.definitions(projectId), input),
            update: (d: StatusReportDefinitionData, input: DefinitionInput) => send<StatusReportDefinitionData>('PUT', STATUS_REPORT_API.definition(projectId, d.id), input, d.version),
            setArchived: (d: StatusReportDefinitionData, archived: boolean) => send<StatusReportDefinitionData>('POST', `${STATUS_REPORT_API.definition(projectId, d.id)}/archive`, { archived }),
            /** Start a draft; its page is opened next, so the list is read again when somebody comes back to it. */
            draft: (d: StatusReportDefinitionData, period: StatusReportPeriod) => send<StatusReportData>('POST', STATUS_REPORT_API.reports(projectId), { definitionId: d.id, ...period }),
        };
    }, [apiUrl, mutate, projectId]);
}

/** Whether "Draft the text" is there for this person; asked only on a draft they may write. */
export const useTextOffer = (id: string, writing: boolean) => useTenantSWR<StatusReportTextOffer>(writing ? STATUS_REPORT_API.draftText(id) : null).data?.offer ?? null;

/** One report and every write of it. */
export function useStatusReport(id: string) {
    const apiUrl = useTenantApiUrl();
    const t = useTranslations('modules.pm.statusReports');
    const path = STATUS_REPORT_API.report(id);
    const { data: report, error, isLoading, mutate } = useTenantSWR<StatusReportData>(path);
    const writes = useMemo(() => {
        const put = async (send: Promise<StatusReportData>) => {
            const saved = await send;
            await mutate(saved, { revalidate: false });
            return saved;
        };
        return {
            save: (sections: SavedSection[], version: number) => put(pmSend<StatusReportData>('PUT', apiUrl(path), { sections }, { ifMatch: version })),
            refresh: (version: number) => put(pmSend<StatusReportData>('POST', apiUrl(`${path}/figures`), undefined, { ifMatch: version })),
            file: (version: number) => put(pmSend<StatusReportData>('POST', apiUrl(`${path}/file`), undefined, { ifMatch: version })),
            discard: (version: number) => pmSend('DELETE', apiUrl(path), undefined, { ifMatch: version }),
            /** The correction's own report. */
            correct: () => pmSend<StatusReportData>('POST', apiUrl(`${path}/correct`)),
            /** Ask a model for the texts (7.4d); nothing is saved. */
            draftText: (version: number) => pmSend<StatusReportTextDraft>('POST', apiUrl(STATUS_REPORT_API.draftText(id)), undefined, { ifMatch: version }),
            takeBackText: (answerId: string) => pmSend('DELETE', apiUrl(`${STATUS_REPORT_API.draftText(id)}?answer=${encodeURIComponent(answerId)}`)),
            /** Read what somebody else saved. */
            reload: () => mutate(),
        };
    }, [apiUrl, id, mutate, path]);
    return {
        report,
        error,
        isLoading,
        missing: error instanceof ApiClientError && error.status === 404,
        pdfUrl: apiUrl(`${path}/pdf`),
        ...writes,
        /** The sentence for a refused write, and whether it was refused because somebody else wrote first. */
        refusalOf: (err: unknown) => ({ says: tooLargeOf(err) ? t('draft.tooLarge') : reportRefusal(err, t('failed')), conflict: refusalReasonOf(err) === 'VERSION_CONFLICT' }),
    };
}
