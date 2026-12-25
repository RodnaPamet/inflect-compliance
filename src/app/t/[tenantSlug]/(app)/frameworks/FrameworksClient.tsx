'use client';

/**
 * Epic 66 — frameworks page client island.
 *
 * Owns the table/cards view toggle and the rendering for both
 * variants. The server page (`page.tsx`) does the data fetch and
 * passes the resolved `frameworks` + `coverages` as props so this
 * component stays presentational.
 *
 * Cards view uses the shared `<CardList>` compound primitives.
 * Table view uses the shared `<DataTable>`. The toggle is the
 * shared `<ViewToggle>` + `useViewMode` hook so the preference
 * persists per-page in `localStorage` under
 * `inflect:view-mode:frameworks`.
 */

import Link from 'next/link';
import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { frameworkKindLabel } from './framework-kind-label';
import {
    BadgeCheck,
    Car,
    ClipboardList,
    Flag,
    Package,
    Plus,
    ShieldCheck,
    type LucideIcon,
} from 'lucide-react';
import { cardVariants } from '@/components/ui/card';
import { cn } from '@inflect/ui/lib/cn';

import { Button } from '@/components/ui/button';
import { TEXT_LINK_HIT_AREA } from '@/components/ui/text-link';
import { CardList } from '@/components/ui/card-list';
import { ProgressBar } from '@/components/ui/progress-bar';
import { StatusBadge } from '@/components/ui/status-badge';
import { Tooltip } from '@/components/ui/tooltip';
import { DataTable, createColumns, useColumnsDropdown } from '@/components/ui/table';
import { ViewToggle } from '@/components/ui/view-toggle';
import { useViewMode } from '@/components/ui/hooks';
import { Heading } from '@/components/ui/typography';
import { InlineNotice } from '@/components/ui/inline-notice';
import { TruncationBanner } from '@/components/ui/TruncationBanner';
import { MAPPING_EDGE_CAP } from '@/lib/mapping-edge-cap';
import { INHERITED_REACH_CUT_CAP, type InheritedReachCut } from '@/lib/inherited-reach-bounds';
import { INHERITED_LIST_CUT_HINT } from '@/lib/inherited-reach-cut-hints';
import { BackAffordance } from '@/components/nav/BackAffordance';
import { usePublishDisplayedOrder } from '@/lib/hooks/use-entity-list-ids';
import { CACHE_KEYS } from '@/lib/swr-keys';
import { useContentText } from '@/lib/content-i18n/use-content-text';
import { ContentText } from '@/components/ContentText';

import { frameworkOrderKey } from './framework-order';

const FW_META: Record<string, { icon: LucideIcon; color: string }> = {
    ISO27001: { icon: ShieldCheck, color: 'from-indigo-500 to-purple-600' },
    NIS2: { icon: Flag, color: 'from-blue-500 to-cyan-600' },
    ISO9001: { icon: BadgeCheck, color: 'from-emerald-500 to-green-600' },
    ISO28000: { icon: Package, color: 'from-orange-500 to-amber-600' },
    ISO39001: { icon: Car, color: 'from-rose-500 to-pink-600' },
};
const FW_DEFAULT: { icon: LucideIcon; color: string } = {
    icon: ClipboardList,
    color: 'from-slate-500 to-slate-600',
};

export interface FrameworksClientProps {
    frameworks: FrameworkListItem[];
    coverages: Record<string, { coveragePercent: number; mapped: number; total: number }>;
    /** R2-P3 — framework keys whose coverage failed to compute (≠ genuine 0%). */
    coverageErrors?: string[];
    /**
     * #6030 — framework key → requirements with no control of their own that the
     * tenant's controls on another framework reach through a crosswalk. Shown
     * beside the percentage, never added to it: inherited coverage is not
     * coverage. Absent or zero shows no hint.
     */
    inheritedReach?: Record<string, number>;
    /**
     * TRUE when the hints above were worked out from a cut read — the mapping
     * edges or requirements of a framework hit their cap, or more frameworks
     * qualified than the summary computes — so a count may be lower than the
     * truth, and a framework with no hint may have one. Shown as a banner over
     * the list; absent reads as not cut.
     */
    inheritedTruncated?: boolean;
    /**
     * WHICH bounds fired when `inheritedTruncated` (#6464): the mapping edges,
     * a framework's requirements, or the candidate frameworks. One banner per
     * bound, each with its own limit and sentence. Absent or empty with
     * `inheritedTruncated` set (an older payload) falls back to the one
     * general banner, never to none.
     */
    inheritedTruncatedBy?: readonly InheritedReachCut[];
    /**
     * TRUE when the hint of at least one framework (or of all of them) could
     * not be worked out. Such a row shows no hint, exactly as a row nothing
     * reaches does, so a notice over the list says some counts are missing.
     */
    inheritedFailed?: boolean;
    tenantSlug: string;
    /**
     * Whether the viewer holds `frameworks.install` — the key the install API
     * checks (`assertCanInstallFrameworkPack`). Resolved by the server page
     * from the request context; absent reads as `false`, so the Import
     * framework entry point is never offered to someone the server refuses.
     */
    canInstall?: boolean;
    /**
     * How many framework updates wait for review (#4736). The review page was
     * reachable only from its notification; above zero, a notice links it.
     */
    newUpdates?: number;
}

// listFrameworks row (Framework + _count).
interface FrameworkListItem {
    id: string;
    key: string;
    name: string;
    description: string | null;
    version: string | null;
    kind: string;
    /** JSON blob carrying provider / copyright / license provenance. */
    metadataJson?: string | null;
    _count: { requirements: number; packs: number };
}

/** Provenance surfaced on the framework card (e.g. OWASP attribution). */
interface FwProvenance {
    provider?: string;
    license?: string;
    sourceUrl?: string;
    /** When true, IC stores an index + links to canonical text (not the prose). */
    referenceIndexOnly?: boolean;
}

/**
 * Parse the framework's metadataJson into a small provenance object. Both the
 * library-importer and the seed write `{ provider, copyright, license?,
 * sourceUrl?, referenceIndexOnly? }`; we surface attribution + license on the
 * card so an upstream standard's terms (e.g. AISVS CC-BY-SA-4.0) are honoured.
 */
function parseProvenance(metadataJson?: string | null): FwProvenance | null {
    if (!metadataJson) return null;
    try {
        const m = JSON.parse(metadataJson) as Record<string, unknown>;
        const provider = typeof m.provider === 'string' ? m.provider : undefined;
        const license =
            typeof m.license === 'string'
                ? m.license
                : typeof m.copyright === 'string' && /CC-BY-SA-4\.0/i.test(m.copyright)
                ? 'CC-BY-SA-4.0'
                : undefined;
        const sourceUrl = typeof m.sourceUrl === 'string' ? m.sourceUrl : undefined;
        const referenceIndexOnly = m.referenceIndexOnly === true;
        if (!provider && !license) return null;
        return { provider, license, sourceUrl, referenceIndexOnly };
    } catch {
        return null;
    }
}

interface FwRow {
    id: string;
    key: string;
    name: string;
    description?: string;
    version?: string | null;
    kind?: string | null;
    requirementCount: number;
    packCount: number;
    coveragePercent: number;
    coverageError: boolean;
    mapped: number;
    total: number;
    isInstalled: boolean;
    inheritedReach: number;
    href: string;
    installHref: string;
    provenance: FwProvenance | null;
}

export function FrameworksClient({
    frameworks,
    coverages,
    coverageErrors = [],
    inheritedReach = {},
    inheritedTruncated = false,
    inheritedTruncatedBy = [],
    inheritedFailed = false,
    tenantSlug,
    canInstall = false,
    newUpdates = 0,
}: FrameworksClientProps) {
    const t = useTranslations('frameworks');
    const tc = useContentText();
    const [view, setView] = useViewMode('frameworks', 'cards');
    const href = (path: string) => `/t/${tenantSlug}${path}`;

    // R10-PR7 — column-visibility gear, table-mode only.
    const frameworkColumnList = useMemo(
        () => [
            { id: 'name', label: t('list.framework') },
            { id: 'kind', label: t('list.domain') },
            { id: 'requirementCount', label: t('list.requirements') },
            { id: 'coverage', label: t('list.coverage') },
            { id: 'status', label: t('list.status') },
        ],
        [t],
    );
    const {
        columnVisibility,
        setColumnVisibility,
        dropdown: columnsDropdown,
    } = useColumnsDropdown({
        storageKey: 'inflect:col-vis:frameworks',
        columns: frameworkColumnList,
    });

    // B8 — pick the first framework not yet in use as the "Import"
    // CTA target. Falls back to the first framework when everything
    // is already in use; if there are none at all the CTA hides. A
    // framework whose coverage failed to compute is unknown, not
    // unused, so it is never picked as the "not in use" target.
    const importHref = useMemo(() => {
        const uninstalled = frameworks.find((fw) => {
            if (coverageErrors.includes(fw.key)) return false;
            const cov = coverages[fw.key];
            return !cov || cov.mapped === 0;
        });
        const target = uninstalled ?? frameworks[0];
        return target ? href(`/frameworks/${target.key}/install`) : null;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [frameworks, coverages, coverageErrors]);

    const rows: FwRow[] = useMemo(
        () =>
            frameworks.map((fw): FwRow => {
                const cov = coverages[fw.key];
                const coveragePercent = cov?.coveragePercent ?? 0;
                return {
                    coverageError: coverageErrors.includes(fw.key),
                    id: fw.id,
                    key: fw.key,
                    name: fw.name,
                    description: fw.description ?? undefined,
                    version: fw.version,
                    kind: fw.kind,
                    // #4459 — the requirements the coverage figure beside it is
                    // worked out over: live (not deprecated) and, for a framework
                    // whose packs this workspace chose, in scope. The catalogue's
                    // `_count` counts every requirement row of every pack, so the
                    // two figures on one card described different populations.
                    // It is the fallback only where coverage is unknown, and
                    // then no percentage is shown beside it.
                    requirementCount: cov ? cov.total : (fw._count?.requirements ?? 0),
                    packCount: fw._count?.packs ?? 0,
                    coveragePercent,
                    mapped: cov?.mapped ?? 0,
                    total: cov?.total ?? 0,
                    isInstalled: !!(cov && cov.mapped > 0),
                    inheritedReach: inheritedReach[fw.key] ?? 0,
                    href: href(`/frameworks/${fw.key}`),
                    installHref: href(`/frameworks/${fw.key}/install`),
                    provenance: parseProvenance(fw.metadataJson),
                };
            }),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [frameworks, coverages, coverageErrors, inheritedReach],
    );

    // #98 — publish the order the page RENDERS so the framework detail page's
    // stepper walks it. `rows` is the single array both the cards view and the
    // table view map over, so it is the displayed order in either view.
    //
    // Two things differ from the other seven publishers. The order is keyed by
    // the framework SLUG (`frameworkOrderKey`), because that is what the
    // `[frameworkKey]` route carries. And there is no SWR read here at all —
    // this page is server-rendered and gets its rows as props — which the
    // publish hook does not care about: it takes rows, not a fetch.
    usePublishDisplayedOrder(CACHE_KEYS.frameworks.list(), rows, frameworkOrderKey);

    // #4125 — one rendering of the coverage figure and the status badge for
    // BOTH views. The cards view used to print a failed coverage calculation
    // as "0%" and the framework as Available, which reads exactly like a
    // framework nobody has started; only the table handled `coverageError`.
    const coverageUnknown = (
        <Tooltip content={t('list.coverageError')}>
            <span className="text-xs text-content-subtle underline decoration-dotted">
                {t('list.coverageUnknownShort')}
            </span>
        </Tooltip>
    );
    // #4459 — a framework with a mapped requirement is "In use", so its
    // coverage must never read 0%. The server rounds, and one requirement of
    // more than 200 rounds to 0; the figure says "<1%" instead.
    const coverageFigure = (row: FwRow) =>
        row.mapped > 0 && row.coveragePercent === 0
            ? t('list.coverageBelowOnePercent')
            : `${row.coveragePercent}%`;

    // #6030 — the crosswalk hint. It links to the Coverage tab, where the panel
    // names each requirement and the controls that reach it.
    const inheritedHint = (row: FwRow) =>
        row.coverageError || row.inheritedReach === 0 ? null : (
            <Link
                href={`${row.href}?tab=coverage`}
                // `inline-flex` because an inline <a> ignores a min-height, and
                // `pointer-coarse:min-h-11` so the 44px hit area is added on a
                // touch screen only: the link's own box is one 16px line, which
                // the audit measures as its tap target (#6010).
                className="inline-flex items-center text-xs text-content-muted underline decoration-dotted hover:text-content-default pointer-coarse:min-h-11"
                data-testid={`fw-inherited-reach-${row.key}`}
            >
                {t('list.inheritedReach', { count: row.inheritedReach })}
            </Link>
        );

    // #4459 — the framework's kind as a label, never the stored enum value
    // with its underscore turned into a space ("ISO STANDARD").
    const kindLabel = (kind?: string | null): string | undefined => frameworkKindLabel(t, kind);

    // "In use" rather than "Installed": the flag is derived from coverage
    // (at least one requirement has a mapped control), not from a pack
    // install, so the hint says what it actually means.
    const statusBadge = (row: FwRow) =>
        row.coverageError ? (
            coverageUnknown
        ) : row.isInstalled ? (
            <Tooltip content={t('list.inUseHint')}>
                <StatusBadge variant="success">{t('list.installed')}</StatusBadge>
            </Tooltip>
        ) : (
            <StatusBadge variant="warning">{t('list.available')}</StatusBadge>
        );

    return (
        <div className="space-y-section animate-fadeIn">
            <div className="flex items-end justify-between gap-default flex-wrap">
                <div>
                    <BackAffordance />
                    <Heading level={1} id="frameworks-heading">
                        {t('list.heading')}
                    </Heading>
                    <p className="text-sm text-content-muted mt-1">
                        {t('list.description')}
                    </p>
                </div>
                <div className="flex items-center gap-tight">
                    {view === 'table' && columnsDropdown}
                    <ViewToggle
                        view={view}
                        onChange={setView}
                        data-testid="frameworks-view-toggle"
                    />
                    {/* B8 — primary action: jump to the import flow
                        for the first uninstalled framework. Hides
                        when there's literally nothing in the
                        catalogue (seed not run). */}
                    {/* #4125 — shown only to a member who can install: the
                        install API checks `frameworks.install`, so offering
                        the wizard to anyone else ends in a refusal at its
                        last click. */}
                    {canInstall && importHref && (
                        <Link href={importHref}>
                            <Button
                                variant="primary"
                                size="sm"
                                icon={<Plus />}
                                id="import-framework-btn"
                                data-testid="import-framework-btn"
                            >
                                {t('list.importFramework')}
                            </Button>
                        </Link>
                    )}
                </div>
            </div>

            {newUpdates > 0 && (
                <InlineNotice variant="info" id="framework-updates-notice">
                    <Link href={href('/framework-updates')} className="font-medium hover:underline" id="framework-updates-link">
                        {t('list.updatesWaiting', { count: newUpdates })}
                    </Link>
                </InlineNotice>
            )}

            {inheritedTruncated && inheritedTruncatedBy.length > 0
                ? inheritedTruncatedBy.map((cut) => (
                      <div key={cut} data-testid={`inherited-cut-${cut}`}>
                          <TruncationBanner
                              truncated
                              cap={INHERITED_REACH_CUT_CAP[cut]}
                              lead="limit"
                              hint={t(INHERITED_LIST_CUT_HINT[cut])}
                          />
                      </div>
                  ))
                : (
                      <TruncationBanner
                          truncated={inheritedTruncated}
                          cap={MAPPING_EDGE_CAP}
                          lead="limit"
                          hint={t('list.inheritedTruncated')}
                      />
                  )}

            {inheritedFailed && (
                <InlineNotice variant="warning" data-testid="inherited-reach-failed">
                    <p>{t('list.inheritedFailed')}</p>
                </InlineNotice>
            )}

            {view === 'cards' && (
                <CardList aria-label={t('list.ariaLabel')} data-testid="frameworks-card-list">
                    {rows.map((row) => {
                        const meta = FW_META[row.key] || FW_DEFAULT;
                        const FwIcon = meta.icon;
                        return (
                            <CardList.Card
                                key={row.id}
                                data-testid={`fw-card-${row.key}`}
                                onClick={() => {
                                    if (typeof window !== 'undefined') {
                                        window.location.href = row.href;
                                    }
                                }}
                            >
                                <CardList.CardHeader
                                    title={
                                        <span className="inline-flex items-center gap-tight">
                                            <FwIcon
                                                className="w-5 h-5 shrink-0"
                                                aria-hidden="true"
                                            />
                                            {/* The card's title link is a line of its own:
                                                20px of text, so on a touch screen it
                                                answers a 44px square (#5924). */}
                                            <Link
                                                href={row.href}
                                                className={cn('text-content-emphasis hover:underline', TEXT_LINK_HIT_AREA)}
                                                data-testid={`fw-title-link-${row.key}`}
                                            >
                                                {tc(row.name)}
                                            </Link>
                                        </span>
                                    }
                                    subtitle={kindLabel(row.kind)}
                                    badge={statusBadge(row)}
                                />
                                <CardList.CardContent
                                    kv={[
                                        {
                                            label: t('list.requirements'),
                                            value: row.requirementCount,
                                        },
                                        {
                                            label: t('list.packs'),
                                            value: row.packCount,
                                        },
                                        {
                                            label: t('list.coverage'),
                                            value: row.coverageError
                                                ? coverageUnknown
                                                : coverageFigure(row),
                                        },
                                    ]}
                                >
                                    {row.description && (
                                        <p className="text-xs text-content-muted line-clamp-2">
                                            {tc(row.description)}
                                        </p>
                                    )}
                                    {row.provenance && (
                                        <p
                                            className="text-xs text-content-subtle"
                                            data-testid={`fw-provenance-${row.key}`}
                                        >
                                            {row.provenance.provider && (
                                                <>{t('list.source', { provider: row.provenance.provider })}</>
                                            )}
                                            {row.provenance.license && (
                                                <> · {row.provenance.license}</>
                                            )}
                                            {row.provenance.referenceIndexOnly && (
                                                <> · {t('list.referenceIndexNote')}</>
                                            )}
                                        </p>
                                    )}
                                    {!row.coverageError && (
                                        <ProgressBar
                                            value={row.coveragePercent}
                                            size="sm"
                                            variant={
                                                row.coveragePercent === 100
                                                    ? 'success'
                                                    : row.coveragePercent > 0
                                                    ? 'brand'
                                                    : 'neutral'
                                            }
                                            aria-label={t('list.coverageAria', { name: tc(row.name) })}
                                        />
                                    )}
                                    {inheritedHint(row)}
                                </CardList.CardContent>
                            </CardList.Card>
                        );
                    })}
                </CardList>
            )}

            {view === 'table' && (
                <DataTable<FwRow>
                    data={rows}
                    // #4459 — nothing on this page acts on ticked rows, and the
                    // select column is on by default (a row click ticked it).
                    selectionEnabled={false}
                    columnVisibility={columnVisibility}
                    onColumnVisibilityChange={setColumnVisibility}
                    columns={createColumns<FwRow>([
                        {
                            id: 'name',
                            header: t('list.framework'),
                            cell: ({ row }) => (
                                <Link
                                    href={row.original.href}
                                    className="font-medium text-content-emphasis hover:underline"
                                >
                                    <ContentText text={row.original.name} />
                                </Link>
                            ),
                        },
                        {
                            id: 'kind',
                            header: t('list.domain'),
                            cell: ({ row }) => {
                                const label = kindLabel(row.original.kind);
                                return label ? (
                                    <span className="text-xs text-content-muted">
                                        {label}
                                    </span>
                                ) : (
                                    <span className="text-content-subtle">—</span>
                                );
                            },
                        },
                        {
                            id: 'requirementCount',
                            header: t('list.requirements'),
                            cell: ({ row }) => (
                                <span className="tabular-nums text-xs text-content-default">
                                    {row.original.requirementCount}
                                </span>
                            ),
                        },
                        {
                            id: 'coverage',
                            header: t('list.coverage'),
                            cell: ({ row }) => (
                                row.original.coverageError ? (
                                    coverageUnknown
                                ) : (
                                    <div className="flex flex-col gap-tight">
                                        <span className="tabular-nums text-xs text-content-default">
                                            {coverageFigure(row.original)}
                                        </span>
                                        {inheritedHint(row.original)}
                                    </div>
                                )
                            ),
                        },
                        {
                            id: 'status',
                            header: t('list.status'),
                            cell: ({ row }) => statusBadge(row.original),
                        },
                    ])}
                />
            )}

            {rows.length === 0 && (
                <div className={cn(cardVariants({ density: 'none' }), 'text-center py-12')}>
                    <p className="text-content-subtle">
                        {t('list.empty')}
                    </p>
                </div>
            )}

        </div>
    );
}

export default FrameworksClient;
