'use client';

/**
 * Reads the marketing screens share (Inflect Business P09.1b): the lists in
 * use and a list's segments in use, as picker options. Each is the API's own
 * read, so a picker offers exactly what the server would take.
 */
import { useMemo } from 'react';
import { ApiClientError } from '@/lib/api-client';
import type { ComboboxOption } from '@/components/ui/combobox';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import type { CrmPage } from '../_shared/crm-ui';
import { useCrmT } from '../_shared/use-crm-ui';
import { segmentsPath, type MarketingListWire, type SegmentWire } from './marketing-ui';

/** The value a "whole list" choice carries in a segment picker. */
export const WHOLE_LIST = '';

/** The lists in use (the first hundred, by most recent change), as picker options. */
export function useListOptions(): { options: ComboboxOption[]; lists: MarketingListWire[]; loading: boolean; failed: boolean } {
    const read = useTenantSWR<CrmPage<MarketingListWire>>('/crm/marketing/lists?limit=100');
    const lists = useMemo(() => read.data?.items ?? [], [read.data]);
    const options = useMemo(() => lists.map((l) => ({ value: l.id, label: l.label })), [lists]);
    return { options, lists, loading: read.isLoading, failed: Boolean(read.error) && !read.data };
}

/** A list's segments in use, as picker options, the whole list first. */
export function useSegmentOptions(listId: string | null): { options: ComboboxOption[]; loading: boolean; failed: boolean } {
    const t = useCrmT();
    const read = useTenantSWR<{ items: SegmentWire[] }>(listId ? segmentsPath(listId) : null);
    const options = useMemo(
        () => [{ value: WHOLE_LIST, label: t('crm.marketing.campaigns.wholeList') }, ...(read.data?.items ?? []).map((s) => ({ value: s.id, label: s.label }))],
        [read.data, t],
    );
    return { options, loading: read.isLoading, failed: Boolean(read.error) && !read.data };
}

/** The server's own sentence for a failed read, when it gave one (a refusal worth showing as such). */
export function serverSentenceOf(error: unknown): string | null {
    return error instanceof ApiClientError ? error.reason ?? null : null;
}
