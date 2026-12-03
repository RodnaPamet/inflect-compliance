'use client';

/**
 * One area of the External auditor's namespace (#6043, auditor step 14b): a
 * read-only list over `/api/t/:slug/external-audit/<area>`, paged by the
 * read's cursor, searched by its `q`, with a side sheet holding the record's
 * detail read. Nothing on it writes; the only action is an evidence file's
 * download, shown when the grant allows it.
 *
 * An audit pack opens its own page (the share page's view) instead of a sheet.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { EmptyState } from '@/components/ui/empty-state';
import { Sheet } from '@/components/ui/sheet';
import { buttonVariants } from '@/components/ui/button';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { SkeletonCard } from '@/components/ui/skeleton';
import { apiErrorMessage } from '@/lib/api-error';
import type { ExternalAuditAreaName } from '@/lib/external-audit/areas';
import {
    externalAuditColumns,
    externalAuditRowTitle,
    externalAuditSheetFields,
    type ExternalAuditRow,
} from './area-views';

export interface ExternalAuditAreaClientProps {
    tenantSlug: string;
    area: ExternalAuditAreaName;
    areaSlug: string;
    /** The grant allows downloading this area's files (EVIDENCE only). */
    canDownload: boolean;
}

interface PageResponse {
    items: ExternalAuditRow[];
    pageInfo: { nextCursor?: string; hasNextPage: boolean };
}

const SEARCH_DEBOUNCE_MS = 300;

export function ExternalAuditAreaClient(props: ExternalAuditAreaClientProps) {
    const filterCtx = useFilterContext([], []);
    return (
        <FilterProvider value={filterCtx}>
            <AreaInner {...props} />
        </FilterProvider>
    );
}

function AreaInner({ tenantSlug, area, areaSlug, canDownload }: ExternalAuditAreaClientProps) {
    const t = useTranslations('externalAudit');
    const tr = t as unknown as (key: string, values?: Record<string, string | number>) => string;
    const push = useGuardedPush();
    const { search } = useFilters();
    const base = `/api/t/${encodeURIComponent(tenantSlug)}/external-audit/${areaSlug}`;

    const [q, setQ] = useState(search.trim());
    useEffect(() => {
        const timer = setTimeout(() => setQ(search.trim()), SEARCH_DEBOUNCE_MS);
        return () => clearTimeout(timer);
    }, [search]);

    const [rows, setRows] = useState<ExternalAuditRow[]>([]);
    const [nextCursor, setNextCursor] = useState<string | undefined>();
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    // Each fetch is tagged; a reply to an older query is dropped.
    const generation = useRef(0);

    // The fallback message, read when a fetch fails; held in a ref so the
    // fetch depends on the URL and the search alone.
    const loadErrorRef = useRef('');
    loadErrorRef.current = t('loadError');

    const fetchPage = useCallback(
        async (cursor: string | undefined, append: boolean) => {
            const gen = append ? generation.current : ++generation.current;
            setLoading(true);
            setError(null);
            const params = new URLSearchParams();
            if (cursor) params.set('cursor', cursor);
            if (q) params.set('q', q);
            try {
                const res = await fetch(`${base}${params.size ? `?${params}` : ''}`);
                const body: unknown = await res.json().catch(() => null);
                if (gen !== generation.current) return;
                if (!res.ok) {
                    setError(apiErrorMessage(body, loadErrorRef.current));
                    return;
                }
                const page = body as PageResponse;
                setRows((prev) => (append ? [...prev, ...page.items] : page.items));
                setNextCursor(page.pageInfo.hasNextPage ? page.pageInfo.nextCursor : undefined);
            } catch {
                if (gen === generation.current) setError(loadErrorRef.current);
            } finally {
                if (gen === generation.current) setLoading(false);
            }
        },
        [base, q],
    );

    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch on mount and on a new search; the reply's setState lands async.
        void fetchPage(undefined, false);
    }, [fetchPage]);

    const loadMore = useCallback(() => {
        if (nextCursor && !loading) void fetchPage(nextCursor, true);
    }, [fetchPage, loading, nextCursor]);

    const columns = useMemo(() => externalAuditColumns(area, tr), [area, tr]);
    const [openId, setOpenId] = useState<string | null>(null);

    const areaName = t(`areas.${area}`);
    return (
        <EntityListPage<ExternalAuditRow>
            header={{ title: areaName, description: t('readOnly') }}
            filters={{
                defs: [],
                searchId: 'external-audit-search',
                searchPlaceholder: t('searchPlaceholder', { area: areaName.toLowerCase() }),
            }}
            table={{
                data: rows,
                columns,
                loading: loading && rows.length === 0,
                error: error ?? undefined,
                getRowId: (r) => r.id,
                // Nothing here acts on a selection: a click opens the row.
                selectionEnabled: false,
                onRowClick: (row) => {
                    if (area === 'AUDIT_PACKS') {
                        push(`/t/${encodeURIComponent(tenantSlug)}/external-audit/${areaSlug}/${encodeURIComponent(row.original.id)}`);
                    } else {
                        setOpenId(row.original.id);
                    }
                },
                onReachEnd: nextCursor ? loadMore : undefined,
                resourceName: () => areaName.toLowerCase(),
                emptyState: (
                    <EmptyState
                        title={q ? t('emptyMatchingTitle') : t('emptyTitle')}
                        description={q ? t('emptyMatchingDesc') : t('emptyDesc')}
                    />
                ),
                'data-testid': 'external-audit-table',
            }}
        >
            {openId && (
                <RecordSheet
                    url={`${base}/${encodeURIComponent(openId)}`}
                    area={area}
                    downloadBase={canDownload ? `/api/t/${encodeURIComponent(tenantSlug)}/external-audit/files` : null}
                    onClose={() => setOpenId(null)}
                />
            )}
        </EntityListPage>
    );
}

function RecordSheet({
    url,
    area,
    downloadBase,
    onClose,
}: {
    url: string;
    area: ExternalAuditAreaName;
    /** Set only when the grant allows downloads. */
    downloadBase: string | null;
    onClose: () => void;
}) {
    const t = useTranslations('externalAudit');
    const tr = t as unknown as (key: string, values?: Record<string, string | number>) => string;
    const [row, setRow] = useState<ExternalAuditRow | null>(null);
    const [error, setError] = useState<string | null>(null);
    const loadErrorRef = useRef('');
    loadErrorRef.current = t('loadError');

    useEffect(() => {
        let live = true;
        fetch(url)
            .then(async (res) => {
                const body: unknown = await res.json().catch(() => null);
                if (!live) return;
                if (!res.ok) setError(apiErrorMessage(body, loadErrorRef.current));
                else setRow(body as ExternalAuditRow);
            })
            .catch(() => live && setError(loadErrorRef.current));
        return () => {
            live = false;
        };
    }, [url]);

    const fileId = typeof row?.fileRecordId === 'string' ? row.fileRecordId : null;
    const showDownload = area === 'EVIDENCE' && row?.type === 'FILE' && !!fileId && !!downloadBase;

    return (
        <Sheet open onOpenChange={(o) => { if (!o) onClose(); }} title={row ? externalAuditRowTitle(row) : t(`areas.${area}`)}>
            <Sheet.Header title={row ? externalAuditRowTitle(row) : t(`areas.${area}`)} />
            <Sheet.Body>
                <div data-testid="external-audit-sheet">
                    {error && <p className="text-sm text-content-error">{error}</p>}
                    {!error && !row && <SkeletonCard lines={4} />}
                    {row && (
                        <dl className="space-y-default text-sm">
                            {externalAuditSheetFields(area, row, tr).map((f, i) =>
                                f.block ? (
                                    <div key={i}>
                                        <dt className="text-xs text-content-muted mb-1">{f.label}</dt>
                                        <dd className="whitespace-pre-wrap break-words text-content-default">{f.value}</dd>
                                    </div>
                                ) : (
                                    <div key={i} className="flex flex-wrap items-baseline justify-between gap-tight">
                                        <dt className="text-xs text-content-muted">{f.label}</dt>
                                        <dd className="text-content-default text-right">{f.value}</dd>
                                    </div>
                                ),
                            )}
                        </dl>
                    )}
                </div>
            </Sheet.Body>
            {showDownload && (
                <Sheet.Actions>
                    <a
                        href={`${downloadBase}/${encodeURIComponent(fileId!)}/download`}
                        download
                        id="external-audit-download"
                        className={buttonVariants({ variant: 'primary' })}
                    >
                        {t('download')}
                    </a>
                </Sheet.Actions>
            )}
        </Sheet>
    );
}
