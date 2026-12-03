'use client';
import { useState, useMemo, useEffect, useRef } from 'react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantMutation } from '@/lib/hooks/use-tenant-mutation';
import { CACHE_KEYS } from '@/lib/swr-keys';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import type { CappedList } from '@/lib/list-backfill-cap';
import { TruncationBanner } from '@/components/ui/TruncationBanner';
import { StatusBadge } from '@/components/ui/status-badge';
import { EmptyState } from '@/components/ui/empty-state';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useToast } from '@inflect/ui/components/ui/hooks/use-toast';
import { Heading } from '@/components/ui/typography';
import { PageHeader } from '@/components/layout/PageHeader';
import { OverflowAction, PrimaryAction } from '@/components/layout/PageActions';
import { CardHeader } from '@/components/ui/card-header';
import { cardVariants } from '@/components/ui/card';
import { cn } from '@inflect/ui/lib/cn';
import { Plus } from '@inflect/ui/components/ui/icons/glyphs';
import { NewAuditModal } from './NewAuditModal';
import { NewFindingModal } from './NewFindingModal';
import { EditAuditModal } from './EditAuditModal';
// #6 — canonical audits status/result → badge-variant maps. The list and
// detail views (and the cycle page) now share one authoritative reading so
// CANCELLED can never disagree again.
import {
    AUDIT_STATUS_MOVES,
    AUDIT_STATUS_VARIANT,
    CHECKLIST_RESULT_VARIANT,
    DEFAULT_STATUS_VARIANT,
    NO_STATUS_MOVES,
} from './_lib/status-variants';
import { useCreateQueryParam } from '@inflect/ui/components/ui/hooks/use-create-query-param';
import { InlineNotice } from '@/components/ui/inline-notice';
import { isAuditReadOnly } from '@/lib/audit-lifecycle';
import { mayOpenExternalAuditorsPane } from '@/lib/external-audit/pane-access';
import {
    RECORDABLE_CHECKLIST_RESULTS,
    isChecklistResult,
    type ChecklistResultValue,
} from '@/lib/audit-checklist-results';
import { formatDate } from '@inflect/ui/lib/format-date';
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import { auditWriteErrorFrom, auditWriteFailureMessage } from './_lib/audit-write-error';
import { checklistPromptText } from './_lib/checklist-prompt';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Sheet } from '@/components/ui/sheet';
import { LazyCommentThread } from '@/components/comments/LazyCommentThread';
import dynamic from 'next/dynamic';
import { useContentText } from '@/lib/content-i18n/use-content-text';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { membershipOpensAdminConsole } from '@/lib/auth/edge-admin-roles';
import { mayOpenDsarRegister } from '@/lib/auth/dsar-register-access';

/**
 * The audit's evidence requests (#6039), loaded when an audit is open: the
 * request form brings the date and people pickers, which the hub itself never
 * needs, so they stay out of the page's first load.
 */
const AuditRequestsPanel = dynamic(
    () => import('./requests/_components/AuditRequestsPanel').then((m) => m.AuditRequestsPanel),
    { ssr: false },
);

// listAudits → AuditRepository.list (auditListSelect). The lighter LIST row
// (distinct from the detail AuditDetail). List map callback stays untyped.
interface AuditListRow {
    id: string;
    title: string;
    status: string;
    _count: { checklist: number; findings: number };
}

interface AuditsClientProps {
    initialAudits: AuditListRow[];
    tenantSlug: string;
    /** feat/audit-cycle-unify — when set, the list is scoped to one cycle's
     *  fieldwork audits (?cycleId), and a "viewing cycle" banner shows. */
    cycleId?: string;
    /** True when NIS2 is an installed framework — gates the NIS2 Gap Assessment
     *  entry button (absent, not disabled, when false). */
    hasNis2: boolean;
    /**
     * `ctx.permissions.canWrite` — the coarse tier `createAudit` and
     * `updateAudit` assert (`assertCanWrite`) for the audit's own fields. The
     * create button (and `?create=1`), the status buttons and Edit follow it.
     */
    canWrite: boolean;
    /**
     * The audit fieldwork floor (#6035, `mayDoAuditFieldwork`): `canWrite`, or
     * `canRead` and `audits.fieldwork`. The checklist result pickers and the
     * Finding button follow it, so the Auditor role records results and raises
     * findings while seeing the rest of the audit read-only. Defaults to
     * `canWrite`.
     */
    mayDoFieldwork?: boolean;
    /**
     * May raise a finding from the audit: `findings.create` (the key
     * `POST /findings` asks) and the fieldwork floor (#6035). Decides the
     * Finding button. Defaults to `canWrite`.
     */
    mayRaiseFindings?: boolean;
    translations: {
        title: string;
        listDescription: string;
        newAudit: string;
        auditTitle: string;
        auditors: string;
        scope: string;
        createAudit: string;
        cancel: string;
        planned: string;
        inProgress: string;
        completed: string;
        cancelled: string;
        notTested: string;
        pass: string;
        fail: string;
        notApplicable: string;
        checklist: string;
        findingsTab: string;
        selectAudit: string;
    };
}

// listAuditCycles row — the hub cycle picker only needs id + name to build
// options and name the active-filter banner.
interface CycleRow {
    id: string;
    name: string;
    frameworkKey: string;
    status: string;
}

// getAudit → AuditRepository.getById (full Audit + ordered checklist + findings).
interface AuditChecklistItemRow {
    id: string;
    prompt: string;
    result: string;
    notes: string | null;
    /** Its discussion threads (#6037), for the Comments button. */
    commentCount?: number;
}
interface AuditFindingRow {
    id: string;
    title: string;
    severity: string;
}
interface AuditDetail {
    id: string;
    title: string;
    status: string;
    auditScope: string | null;
    /** Free text collected at creation; shown in the pane and editable. */
    auditors?: string | null;
    // Editable metadata — carried so `<EditAuditModal>` can seed from the
    // audit already on screen instead of re-fetching it.
    criteria?: string | null;
    schedule?: string | null;
    departments?: string | null;
    frameworkKey?: string | null;
    auditCycleId?: string | null;
    checklist: AuditChecklistItemRow[];
    findings: AuditFindingRow[];
}

/**
 * A finding's severity tone, the same as the findings register's (#4962): the
 * pane drew HIGH amber and MEDIUM blue where the register draws them red and
 * amber, so one finding looked different on the two pages.
 */
const FINDING_SEVERITY_VARIANT: Record<string, StatusBadgeVariant> = {
    LOW: 'info',
    MEDIUM: 'warning',
    HIGH: 'error',
    CRITICAL: 'error',
};

/**
 * Client island for audits — handles master/detail, create form, checklist interactions.
 * Data is pre-fetched server-side and passed via props.
 */
export function AuditsClient({ initialAudits, tenantSlug, cycleId, hasNis2, canWrite, mayDoFieldwork = canWrite, mayRaiseFindings = canWrite, translations: t }: AuditsClientProps) {
    // `tx` covers strings not threaded through the server `translations` prop
    // (nav links, list counters) — mirrors the assets/risks island pattern.
    const tx = useTranslations('audits');
    const tComments = useTranslations('comments');
    // #6037 — the checklist item whose comments are open in the side panel.
    const [commentsItem, setCommentsItem] = useState<AuditChecklistItemRow | null>(null);
    // #6033 — the DSAR register, for a member the page admits who has no admin
    // console to reach it from (an Auditor). Asked with the predicate the
    // page's own gate reads, so the link is offered exactly where it opens.
    const tenantCtx = useTenantContext();
    const offersDsarRegister =
        mayOpenDsarRegister(tenantCtx) && !membershipOpensAdminConsole(tenantCtx.membershipRole);
    // #6034 — the workpapers page, on the gate its route asks: audits.manage or
    // its read half audits.workpaper_view (OWNER, ADMIN, AUDITOR).
    const offersWorkpapers =
        tenantCtx.appPermissions?.audits?.manage === true || tenantCtx.appPermissions?.audits?.workpaper_view === true;
    // #6045 — the External auditors pane replaced the retired auditor list.
    // Offered on the rule its own server gate reads.
    const offersExternalAuditors = mayOpenExternalAuditorsPane(tenantCtx);
    const tc = useContentText();
    const toast = useToast();
    const [selected, setSelected] = useState<AuditDetail | null>(null);
    const [isFindingOpen, setIsFindingOpen] = useState(false);
    const [isEditOpen, setIsEditOpen] = useState(false);
    const [isCancelOpen, setIsCancelOpen] = useState(false);

    // Modal-form follow-up — create-audit modal mounted off the list,
    // auto-opening on `?create=1` (the redirect target from
    // `/audits/new`). Mirrors NewVendorModal wiring.
    const [isCreateOpen, setIsCreateOpen] = useState(false);
    const searchParams = useSearchParams();
    const router = useRouter();
    // Only for a viewer who may create — otherwise an old `/audits/new`
    // bookmark opened a form whose submit the server refuses. The param is
    // stripped either way.
    useCreateQueryParam(() => {
        if (canWrite) setIsCreateOpen(true);
    }, `/t/${tenantSlug}/audits`);

    const apiUrl = (path: string) => `/api/t/${tenantSlug}${path}`;

    // PR-5 — API returns `{ rows, truncated }`; SSR initial wraps
    // with `truncated: false` (SSR cap < backfill cap).
    // feat/audit-cycle-unify — when scoped to a cycle, the SWR key carries
    // ?cycleId so the background revalidation stays filtered (not the whole
    // list); otherwise the static key seeds directly from the SSR payload.
    const auditsQuery = useTenantSWR<CappedList<AuditListRow>>(
        cycleId ? `${CACHE_KEYS.audits.list()}?cycleId=${cycleId}` : CACHE_KEYS.audits.list(),
        { fallbackData: { rows: initialAudits, truncated: false } },
    );
    const audits = auditsQuery.data?.rows ?? [];
    const truncated = auditsQuery.data?.truncated ?? false;

    // feat/audit-cycle-unify — cycle picker. Fetch the cycle list so the
    // hub can scope its fieldwork-audit list to one cycle (?cycleId) and
    // name the selected cycle in the context banner (instead of generic
    // "viewing one cycle" text).
    const cyclesQuery = useTenantSWR<CycleRow[]>(CACHE_KEYS.audits.cycles());
    const cycles = cyclesQuery.data ?? [];
    const selectedCycle = cycleId ? cycles.find((c) => c.id === cycleId) ?? null : null;
    // The open audit's own cycle and framework, by name (#4962).
    const selectedAuditCycle = selected?.auditCycleId
        ? cycles.find((c) => c.id === selected.auditCycleId) ?? null
        : null;
    const frameworksQuery = useTenantSWR<Array<{ key: string; name: string }>>(
        selected?.frameworkKey ? CACHE_KEYS.frameworks.list() : null,
    );
    const frameworkName = (key: string) =>
        tc(Array.isArray(frameworksQuery.data) ? frameworksQuery.data.find((f) => f.key === key)?.name : undefined) ?? key;
    const cycleOptions = useMemo<ComboboxOption[]>(
        () => [
            { value: '', label: tx('hub.cyclePickerAll') },
            ...cycles.map((c) => ({ value: c.id, label: c.name })),
        ],
        [cycles, tx],
    );
    const onCycleChange = (id: string) => {
        router.push(`/t/${tenantSlug}/audits${id ? `?cycleId=${id}` : ''}`, { scroll: false });
    };

    // #4 — a 500 envelope is not an audit. Guard on res.ok so a failed
    // detail fetch surfaces an error instead of blanking the pane with an
    // undefined title + empty checklist.
    // The latest audit asked for. Two quick clicks race: whichever response
    // arrives last used to win, so a slow first audit could replace the second
    // one the user chose (#4962). Only the latest request may fill the pane.
    const latestLoad = useRef(0);
    const loadAudit = async (id: string) => {
        const seq = ++latestLoad.current;
        try {
            const res = await fetch(apiUrl(`/audits/${id}`));
            if (seq !== latestLoad.current) return;
            if (!res.ok) {
                toast.error(tx('detail.loadError'));
                return;
            }
            const audit = (await res.json()) as AuditDetail;
            if (seq !== latestLoad.current) return;
            setSelected(audit);
        } catch {
            if (seq === latestLoad.current) toast.error(tx('detail.loadError'));
        }
    };

    /**
     * On a phone the list comes first and the detail below it (#5894), so
     * choosing an audit — a row, a deep link, a new audit — scrolls its detail
     * into view. Keyed on the audit's id: a re-read of the same audit (a status
     * move, an edit) does not move the page. From `md` up the detail sits
     * beside or below the list as before, and nothing scrolls.
     */
    const detailRef = useRef<HTMLDivElement>(null);
    const selectedId = selected?.id;
    useEffect(() => {
        if (!selectedId || !detailRef.current) return;
        if (typeof window.matchMedia !== 'function' || !window.matchMedia('(max-width: 767.98px)').matches) return;
        detailRef.current.scrollIntoView({ block: 'start' });
    }, [selectedId]);

    // The lifecycle guide is collapsed behind a disclosure on a phone, where
    // it sits below the list; from `md` up it is always open.
    const [guideOpen, setGuideOpen] = useState(false);

    /**
     * Deep-link into one audit: `/audits?selected=<auditId>` opens that audit
     * in the detail pane on arrival.
     *
     * The hub is a master-detail page, not a route per audit — there is no
     * `/audits/[id]`. Anything that wanted to point AT an audit (the findings
     * register's Source column, most visibly) had nowhere to point, so it
     * linked to a URL that 404s. This is the address that pane never had.
     *
     * Ref-guarded rather than effect-dependency-guarded: `selected` changes on
     * every row click, and re-running on that would drag the pane back to the
     * query param and make the list unclickable. Tracking the last id we
     * consumed means a browser back/forward to a different `?selected=` still
     * re-opens, while local clicks are left alone.
     */
    const consumedSelectedParam = useRef<string | null>(null);
    const selectedParam = searchParams.get('selected');
    useEffect(() => {
        if (!selectedParam || consumedSelectedParam.current === selectedParam) return;
        consumedSelectedParam.current = selectedParam;
        void loadAudit(selectedParam);
        // loadAudit is re-created every render; the ref guard is what makes
        // this run once.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selectedParam]);

    /**
     * The audit PUT, once.
     *
     * Both writes below hit the same endpoint with a different body, and both
     * previously hand-rolled the request, the `res.ok` branch, the error toast
     * and (for status) a manual snapshot/restore. That is the shape the whole
     * surface repeated thirty times.
     *
     * The detail pane is component state, not an SWR entry — the pane holds ONE
     * audit chosen by click, which is not a cache key. So `useTenantMutation`
     * owns the request lifecycle and the LIST invalidation, and the pane's own
     * optimistic flip stays local. Pretending the pane were a cache entry would
     * buy a rollback we already have and cost a key that nothing reads.
     */
    const auditWrite = useTenantMutation<
        CappedList<AuditListRow>,
        { auditId: string; body: Record<string, unknown> }
    >({
        key: cycleId ? `${CACHE_KEYS.audits.list()}?cycleId=${cycleId}` : CACHE_KEYS.audits.list(),
        mutationFn: async ({ auditId, body }) => {
            const res = await fetch(apiUrl(`/audits/${auditId}`), {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            // The refusal's reason rides the error, so each caller can show it
            // instead of its own generic sentence.
            if (!res.ok) throw await auditWriteErrorFrom(res);
            return res.json().catch(() => null);
        },
    });

    // #4 — a failed PUT used to silently drop the result; surface it and
    // only refresh the pane once the write actually succeeded.
    //
    // The update carries the RESULT only. `notes` is left out, not sent as
    // `''`: the usecase writes any string note it receives and leaves an
    // absent one alone, and this page has no way to write a note — so sending
    // a default here erased the item's note (written through the API) on the
    // first result change.
    const updateChecklist = async (itemId: string, result: string) => {
        if (!selected) return;
        try {
            await auditWrite.trigger({
                auditId: selected.id,
                body: { checklistUpdates: [{ id: itemId, result }] },
            });
            toast.success(tx('detail.checklistSaved'));
            void loadAudit(selected.id);
        } catch (err) {
            toast.error(auditWriteFailureMessage(err, tx('detail.checklistError'), tx));
        }
    };

    // #4 — flip the pill optimistically, but reconcile it back to the prior
    // status when the PUT fails so it never sticks on the un-saved value.
    // Resolves to whether the write landed, so the Cancel confirmation can
    // stay open on a refusal.
    const updateAuditStatus = async (status: string): Promise<boolean> => {
        if (!selected) return false;
        const prevStatus = selected.status;
        setSelected((s) => (s ? { ...s, status } : s));
        try {
            await auditWrite.trigger({ auditId: selected.id, body: { status } });
            toast.success(tx('detail.statusChanged', { status: statusLabel(status) }));
            return true;
        } catch (err) {
            setSelected((s) => (s ? { ...s, status: prevStatus } : s));
            toast.error(auditWriteFailureMessage(err, tx('detail.statusError'), tx));
            return false;
        }
    };

    const backLabel = (status: 'PLANNED' | 'IN_PROGRESS') =>
        status === 'PLANNED' ? tx('detail.backToPlanned') : tx('detail.backToInProgress');

    const statusMoves = selected ? (AUDIT_STATUS_MOVES[selected.status] ?? NO_STATUS_MOVES) : NO_STATUS_MOVES;
    // A completed or cancelled audit is read-only (#4531): no Edit, no result
    // pickers, no new finding. Its status moves (Completed → In Progress) stay,
    // because reopening is how a completed audit is changed. The server holds
    // the same rule (`auditWriteRefusal`).
    const readOnly = selected ? isAuditReadOnly(selected.status) : false;
    const forwardStatus = statusMoves.forward;
    const backStatus = statusMoves.back;

    const statusLabel = (status: string) => {
        const map: Record<string, string> = { PLANNED: t.planned, IN_PROGRESS: t.inProgress, COMPLETED: t.completed, CANCELLED: t.cancelled };
        return map[status] || status;
    };

    // Every stored result has a label (a missing one fails `tsc`), and the picker
    // offers only the results a person may record (#6035).
    const resultLabels = useMemo<Record<ChecklistResultValue, string>>(
        () => ({ NOT_TESTED: t.notTested, PASS: t.pass, FAIL: t.fail, NOT_APPLICABLE: t.notApplicable }),
        [t.notTested, t.pass, t.fail, t.notApplicable],
    );
    const resultLabel = (result: string) => (isChecklistResult(result) ? resultLabels[result] : result);

    const resultOptions = useMemo<ComboboxOption[]>(
        () => RECORDABLE_CHECKLIST_RESULTS.map((value) => ({ value, label: resultLabels[value] })),
        [resultLabels],
    );
    // A stored result the picker does not offer (one no writer may yet record)
    // is never handed to it as the selection: the Combobox lists its selection
    // among the options, which would offer the value for picking. The trigger
    // names it through the placeholder instead.
    const selectedResultOption = (result: string): ComboboxOption | null =>
        resultOptions.find((o) => o.value === result) ?? null;

    // The header's destinations, named once: each is both a desktop link and,
    // on a phone, an item of the "⋯" menu.
    const hubHref = {
        nis2Gap: `/t/${tenantSlug}/audits/nis2-gap`,
        businessContinuity: `/t/${tenantSlug}/audits/business-continuity`,
        frameworks: `/t/${tenantSlug}/frameworks`,
        scans: `/t/${tenantSlug}/security-testing`,
        findings: `/t/${tenantSlug}/findings`,
        incidents: `/t/${tenantSlug}/incidents`,
    };

    return (
        // A column with the page's section rhythm, so a phone can put the
        // list first and the lifecycle guide last with `order` alone (#5894);
        // from `md` up the order is the source order, as before.
        <div className="flex flex-col gap-section" data-testid="audits-hub">
            <PageHeader
                // The Internal Audit action row (6 pills + New Audit) is wide
                // enough to wrap onto its own header line; ml-auto keeps it
                // right-aligned there instead of landing left under
                // justify-between. `sm:` only — below sm the header is a
                // column and the row starts at the left edge.
                actionsClassName="sm:ml-auto"
                breadcrumbs={[
                    { label: tx('crumb.dashboard'), href: `/t/${tenantSlug}/dashboard` },
                    { label: t.title },
                ]}
                title={t.title}
                description={t.listDescription || undefined}
                actions={
                    // On a phone (#5815) this was nine links and a button in a
                    // pile. Now: "New audit" and a "⋯" menu that lists the two
                    // subpages, then the four related surfaces under their own
                    // "Related" heading. Desktop is unchanged.
                    <>
                        {/* PR-O — the actual /audits/* children of Internal Audit
                            (NIS2 Gap, Business Continuity). These live under
                            /audits and are true subpages. */}
                        {hasNis2 && (
                            <OverflowAction label={tx('nav.nis2Gap')} href={hubHref.nis2Gap} data-testid="audits-nis2-gap-menu-item">
                                <Link
                                    href={hubHref.nis2Gap}
                                    className={cn(buttonVariants({ variant: 'secondary' }))}
                                    id="audits-nis2-gap-link"
                                >
                                    {tx('nav.nis2Gap')}
                                </Link>
                            </OverflowAction>
                        )}
                        <OverflowAction label={tx('nav.businessContinuity')} href={hubHref.businessContinuity} data-testid="audits-business-continuity-menu-item">
                            <Link
                                href={hubHref.businessContinuity}
                                className={cn(buttonVariants({ variant: 'secondary' }))}
                                id="audits-business-continuity-link"
                            >
                                {tx('nav.businessContinuity')}
                            </Link>
                        </OverflowAction>

                        {/* PR-O — "Related" cross-links. These are SEPARATE
                            top-level routes (/frameworks, /security-testing,
                            /findings, /incidents), NOT subpages of Internal Audit
                            — they're surfaced here as useful shortcuts because
                            their data feeds the audit story (framework clauses,
                            scan findings as evidence, findings raised against
                            cycles, NIS2 Art.23 incidents), but they are not
                            /audits children. On a phone the "Related" label is
                            the menu's group heading instead. */}
                        <span className="ml-1 text-xs text-content-subtle max-md:hidden">{tx('hub.related')}</span>
                        <OverflowAction label={tx('nav.frameworks')} href={hubHref.frameworks} group={tx('hub.related')} data-testid="audits-frameworks-menu-item">
                            <Link
                                href={hubHref.frameworks}
                                className={cn(buttonVariants({ variant: 'ghost', size: 'sm' }))}
                                id="audits-frameworks-link"
                            >
                                {tx('nav.frameworks')}
                            </Link>
                        </OverflowAction>
                        <OverflowAction label={tx('nav.scans')} href={hubHref.scans} group={tx('hub.related')} data-testid="audits-scans-menu-item">
                            <Link
                                href={hubHref.scans}
                                className={cn(buttonVariants({ variant: 'ghost', size: 'sm' }))}
                                id="audits-scans-link"
                            >
                                {tx('nav.scans')}
                            </Link>
                        </OverflowAction>
                        <OverflowAction label={t.findingsTab} href={hubHref.findings} group={tx('hub.related')} data-testid="audits-findings-menu-item">
                            <Link
                                href={hubHref.findings}
                                className={cn(buttonVariants({ variant: 'ghost', size: 'sm' }))}
                                id="findings-link-btn"
                            >
                                {t.findingsTab}
                            </Link>
                        </OverflowAction>
                        <OverflowAction label={tx('nav.incidents')} href={hubHref.incidents} group={tx('hub.related')} data-testid="audits-incidents-menu-item">
                            <Link
                                href={hubHref.incidents}
                                className={cn(buttonVariants({ variant: 'ghost', size: 'sm' }))}
                                id="audits-incidents-link"
                            >
                                {tx('nav.incidents')}
                            </Link>
                        </OverflowAction>

                        {canWrite && (
                            <PrimaryAction>
                                <Button variant="primary" icon={<Plus />} onClick={() => setIsCreateOpen(true)} id="new-audit-btn">{t.newAudit}</Button>
                            </PrimaryAction>
                        )}
                    </>
                }
            />

            {/* The page has no filters, so the banner's default "refine your
                filters" would point at nothing. Its one narrowing control is
                the cycle picker: name it while it is shown and not yet used. */}
            <TruncationBanner
                truncated={truncated}
                hint={cycles.length > 0 && !cycleId ? tx('hub.truncatedHint') : false}
            />

            {/* Audit lifecycle — the PRIMARY path into the cycle → pack →
                readiness → share → findings → remediate flow. The header's
                "Related" pills (Frameworks / Scans / Findings / Incidents) are
                separate top-level surfaces cross-linked for convenience; this
                band is where an audit actually starts. */}
            <section
                className={cn(cardVariants(), 'space-y-default max-md:order-last')}
                aria-labelledby="audit-lifecycle-heading"
                id="audit-lifecycle"
            >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-compact">
                    <div>
                        <div className="flex flex-wrap items-center justify-between gap-x-compact">
                            <Heading level={2} id="audit-lifecycle-heading">{tx('hub.lifecycleTitle')}</Heading>
                            {/* Phone only: the guide is a disclosure there. */}
                            <Button
                                variant="ghost"
                                size="sm"
                                className="md:hidden"
                                aria-expanded={guideOpen}
                                aria-controls="audit-lifecycle-subtitle audit-lifecycle-links audit-lifecycle-steps"
                                onClick={() => setGuideOpen((o) => !o)}
                                data-testid="audit-lifecycle-toggle"
                            >
                                {guideOpen ? tx('hub.guideHide') : tx('hub.guideShow')}
                            </Button>
                        </div>
                        <p className={cn('text-sm text-content-muted', !guideOpen && 'max-md:hidden')} id="audit-lifecycle-subtitle">
                            {tx('hub.lifecycleSubtitle')}
                        </p>
                    </div>
                    <div className={cn('flex flex-wrap gap-tight', !guideOpen && 'max-md:hidden')} id="audit-lifecycle-links">
                        <Link href={`/t/${tenantSlug}/audits/cycles`} className={cn(buttonVariants({ variant: 'secondary' }))} id="audits-cycles-link">
                            {tx('hub.cycles')}
                        </Link>
                        <Link href={`/t/${tenantSlug}/audits/readiness`} className={cn(buttonVariants({ variant: 'secondary' }))} id="audits-readiness-link">
                            {tx('hub.readiness')}
                        </Link>
                        {/* #6045 — External auditors are invited, and their access
                            set, from Admin → External auditors; the old auditor
                            list was retired. Share links stay on each pack. */}
                        {offersExternalAuditors && (
                            <Link href={`/t/${tenantSlug}/admin/external-auditors`} className={cn(buttonVariants({ variant: 'secondary' }))} id="audits-external-auditors-link">
                                {tx('hub.externalAuditors')}
                            </Link>
                        )}
                        {/* #3677 — internal audit's queue of the auditor agent's
                            sampled workpapers. Every role may open it; it shows
                            only the reviews assigned to the viewer. */}
                        {/* #6039 — what the auditors have asked the client for. */}
                        <Link href={`/t/${tenantSlug}/audits/requests`} className={cn(buttonVariants({ variant: 'secondary' }))} id="audits-evidence-requests-link">
                            {tx('hub.evidenceRequests')}
                        </Link>
                        <Link href={`/t/${tenantSlug}/audits/workpaper-reviews`} className={cn(buttonVariants({ variant: 'secondary' }))} id="audits-workpaper-reviews-link">
                            {tx('hub.workpaperReviews')}
                        </Link>
                        {offersWorkpapers && (
                            <Link href={`/t/${tenantSlug}/audits/workpapers`} className={cn(buttonVariants({ variant: 'secondary' }))} id="audits-workpapers-link">
                                {tx('hub.workpapers')}
                            </Link>
                        )}
                        {offersDsarRegister && (
                            <Link href={`/t/${tenantSlug}/admin/dsar-requests`} className={cn(buttonVariants({ variant: 'secondary' }))} id="audits-dsar-register-link">
                                {tx('hub.dsarRegister')}
                            </Link>
                        )}
                    </div>
                </div>

                <div className={cn('space-y-tight', !guideOpen && 'max-md:hidden')} id="audit-lifecycle-steps">
                    <div>
                        <Heading level={3}>{tx('hub.startTitle')}</Heading>
                        <p className="text-sm text-content-muted">{tx('hub.startSubtitle')}</p>
                    </div>
                    <ol className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-tight">
                        {[
                            { title: tx('hub.step1Title'), desc: tx('hub.step1Desc'), href: `/t/${tenantSlug}/audits/cycles` },
                            { title: tx('hub.step2Title'), desc: tx('hub.step2Desc'), href: `/t/${tenantSlug}/audits/cycles` },
                            { title: tx('hub.step3Title'), desc: tx('hub.step3Desc'), href: `/t/${tenantSlug}/audits/cycles` },
                            { title: tx('hub.step4Title'), desc: tx('hub.step4Desc'), href: `/t/${tenantSlug}/audits/cycles` },
                            { title: tx('hub.step5Title'), desc: tx('hub.step5Desc'), href: `/t/${tenantSlug}/findings` },
                            { title: tx('hub.step6Title'), desc: tx('hub.step6Desc'), href: `/t/${tenantSlug}/tasks` },
                        ].map((step, i) => (
                            <li key={i}>
                                <Link
                                    href={step.href}
                                    id={`audit-step-${i + 1}`}
                                    className={cn(
                                        cardVariants({ density: 'compact' }),
                                        'flex items-start gap-compact hover:bg-bg-muted/50 hover:border-border-emphasis transition h-full',
                                    )}
                                >
                                    <span
                                        className="flex-shrink-0 flex h-7 w-7 items-center justify-center rounded-full border border-border-subtle bg-bg-elevated text-sm font-semibold text-content-default"
                                        aria-label={tx('hub.stepLabel', { n: i + 1 })}
                                    >
                                        {i + 1}
                                    </span>
                                    <span className="min-w-0">
                                        <span className="block text-sm font-medium text-content-default">{step.title}</span>
                                        <span className="block text-xs text-content-subtle mt-0.5">{step.desc}</span>
                                    </span>
                                </Link>
                            </li>
                        ))}
                    </ol>
                </div>
            </section>

            {/* feat/audit-cycle-unify — cycle picker + scoped context banner.
                The picker scopes the fieldwork-audit list to one cycle
                (?cycleId); the banner names the selected cycle so the scope
                is legible, not just "one cycle". */}
            {cycles.length > 0 && (
                <div className="flex flex-col gap-tight sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex items-center gap-compact">
                        <span className="text-xs font-medium text-content-muted">{tx('hub.cyclePickerLabel')}</span>
                        <Combobox
                            options={cycleOptions}
                            selected={cycleOptions.find((o) => o.value === (cycleId ?? '')) ?? cycleOptions[0]}
                            setSelected={(opt) => onCycleChange(opt?.value ?? '')}
                            matchTriggerWidth
                            // `aria-label` on `buttonProps`, where the Combobox reads it (#4531).
                            buttonProps={{ className: 'text-sm min-w-[14rem]', id: 'audits-cycle-picker', 'aria-label': tx('hub.cyclePickerLabel') }}
                            caret
                        />
                    </div>
                    {selectedCycle && (
                        <div
                            className="flex items-center justify-between gap-compact rounded-md border border-border-emphasis bg-bg-info/10 px-3 py-2 text-sm"
                            data-testid="audits-cycle-filter-banner"
                        >
                            <span className="text-content-default">{tx('hub.cycleFilterActiveNamed', { name: selectedCycle.name })}</span>
                            <Link href={`/t/${tenantSlug}/audits`} className="text-xs text-content-muted underline underline-offset-2" id="audits-clear-cycle-filter">
                                {tx('hub.clearCycleFilter')}
                            </Link>
                        </div>
                    )}
                </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-default">
                <div className="space-y-tight" data-testid="audits-list">
                    {/* #11a — the master list gets a real empty state instead of a
                        silently-blank column when the tenant (or the cycle filter)
                        has no audits. */}
                    {audits.length === 0 ? (
                        <EmptyState
                            size="sm"
                            title={tx('hub.emptyTitle')}
                            description={canWrite ? tx('hub.emptyDesc') : tx('hub.emptyDescReadOnly')}
                            primaryAction={canWrite ? { label: t.newAudit, onClick: () => setIsCreateOpen(true) } : undefined}
                        />
                    ) : (
                        audits.map((a) => (
                            <button key={a.id} onClick={() => loadAudit(a.id)}
                                className={cn(cardVariants({ density: 'compact' }), 'w-full text-left hover:bg-bg-muted/50 transition', selected?.id === a.id && 'ring-2 ring-[var(--ring)]')}>
                                <div className="flex items-center justify-between">
                                    <span className="font-medium text-sm">{a.title}</span>
                                    <StatusBadge variant={AUDIT_STATUS_VARIANT[a.status] ?? DEFAULT_STATUS_VARIANT}>{statusLabel(a.status)}</StatusBadge>
                                </div>
                                <p className="text-xs text-content-subtle mt-1">{tx('list.itemsCount', { count: a._count?.checklist || 0 })} · {tx('list.findingsCount', { count: a._count?.findings || 0 })}</p>
                            </button>
                        ))
                    )}
                </div>

                {/* No empty "select an audit" panel on a phone: the list is
                    the page there, and the detail appears below it once an
                    audit is chosen. */}
                <div className={cn('lg:col-span-2', !selected && 'max-md:hidden')}>
                    {selected ? (
                        <div
                            ref={detailRef}
                            className={cn(cardVariants(), 'animate-fadeIn space-y-default max-md:scroll-mt-20')}
                            data-testid="audit-detail"
                        >
                                <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-compact">
                                <Heading level={2}>{selected.title}</Heading>
                                <div className="flex flex-wrap gap-tight">
                                    {/* One step forward, one step back, and Cancel while
                                        the audit is not yet done (AUDIT_STATUS_MOVES). */}
                                    {canWrite && forwardStatus && (
                                        <Button variant="secondary" size="sm" id="audit-status-forward-btn" onClick={() => updateAuditStatus(forwardStatus)}>
                                            {statusLabel(forwardStatus)}
                                        </Button>
                                    )}
                                    {canWrite && backStatus && (
                                        <Button variant="ghost" size="sm" id="audit-status-back-btn" onClick={() => updateAuditStatus(backStatus)}>
                                            {backLabel(backStatus)}
                                        </Button>
                                    )}
                                    {canWrite && statusMoves.cancellable && (
                                        <Button variant="ghost" size="sm" id="cancel-audit-btn" onClick={() => setIsCancelOpen(true)}>
                                            {tx('detail.cancelAudit')}
                                        </Button>
                                    )}
                                    {canWrite && !readOnly && (
                                        <Button variant="ghost" size="sm" id="edit-audit-btn" onClick={() => setIsEditOpen(true)}>
                                            {tx('editModal.trigger')}
                                        </Button>
                                    )}
                                </div>
                            </div>
                            {readOnly && (
                                <InlineNotice variant="info" id="audit-read-only-notice">
                                    {tx(selected.status === 'CANCELLED' ? 'detail.readOnlyCancelled' : 'detail.readOnlyCompleted')}
                                </InlineNotice>
                            )}
                            {selected.auditScope && <p className="text-sm text-content-muted">{selected.auditScope}</p>}
                            {/* What the audit is against and when (#4962). Only the
                                edit form showed these, and roles that cannot edit
                                never saw them. */}
                            {(selected.frameworkKey || selectedAuditCycle || selected.schedule) && (
                                <dl className="grid grid-cols-[auto_1fr] gap-x-compact gap-y-1 text-sm" id="audit-context">
                                    {selected.frameworkKey && (
                                        <>
                                            <dt className="text-content-muted">{tx('newModal.framework')}</dt>
                                            <dd className="text-content-default">{frameworkName(selected.frameworkKey)}</dd>
                                        </>
                                    )}
                                    {selectedAuditCycle && (
                                        <>
                                            <dt className="text-content-muted">{tx('newModal.cycle')}</dt>
                                            <dd className="text-content-default">{selectedAuditCycle.name}</dd>
                                        </>
                                    )}
                                    {selected.schedule && (
                                        <>
                                            <dt className="text-content-muted">{tx('editModal.labelSchedule')}</dt>
                                            <dd className="text-content-default">{formatDate(selected.schedule)}</dd>
                                        </>
                                    )}
                                </dl>
                            )}
                            {selected.auditors && (
                                <dl className="flex flex-wrap gap-x-compact text-sm" id="audit-auditors">
                                    <dt className="text-content-muted">{t.auditors}</dt>
                                    <dd className="text-content-default">{selected.auditors}</dd>
                                </dl>
                            )}

                            <div>
                                <CardHeader title={`${t.checklist} (${selected.checklist?.length || 0})`} className="mb-3" />
                                <div className="space-y-tight">
                                    {selected.checklist?.map((item) => (
                                        <ShadedRow key={item.id} className="flex flex-col sm:flex-row items-start gap-compact">
                                            {/* A read-only viewer, or a completed or cancelled
                                                audit, gets no picker: the badge at the row's end
                                                already states the result. */}
                                            {mayDoFieldwork && !readOnly && (
                                                <Combobox
                                                    hideSearch
                                                    options={resultOptions}
                                                    selected={selectedResultOption(item.result)}
                                                    placeholder={resultLabel(item.result)}
                                                    setSelected={(opt) => opt && updateChecklist(item.id, opt.value)}
                                                    matchTriggerWidth
                                                    // On `buttonProps`: the Combobox names its trigger from
                                                    // there and ignores a top-level `aria-label` (#4531).
                                                    buttonProps={{
                                                        className: 'w-full sm:w-auto text-xs',
                                                        'aria-label': tx('list.resultFor', { prompt: checklistPromptText(item.prompt, tc) }),
                                                    }}
                                                    caret
                                                />
                                            )}
                                            <div className="flex-1">
                                                <p className="text-sm text-content-default">{checklistPromptText(item.prompt, tc)}</p>
                                                {item.notes && <p className="text-xs text-content-subtle mt-1">{item.notes}</p>}
                                            </div>
                                            {/* R8-PR5 — checklist result restates the Combobox above it. Demote to `tone="subtle"` so the row reads as one state signal, not two competing pills. */}
                                            <StatusBadge tone="subtle" variant={isChecklistResult(item.result) ? CHECKLIST_RESULT_VARIANT[item.result] : DEFAULT_STATUS_VARIANT}>{resultLabel(item.result)}</StatusBadge>
                                            {/* #6037 — the item's discussion, in a side panel. */}
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                id={`checklist-comments-${item.id}`}
                                                onClick={() => setCommentsItem(item)}
                                            >
                                                {tComments('open', { count: item.commentCount ?? 0 })}
                                            </Button>
                                        </ShadedRow>
                                    ))}
                                </div>
                            </div>

                            <AuditRequestsPanel
                                tenantSlug={tenantSlug}
                                auditId={selected.id}
                                readOnly={readOnly}
                                mayDoFieldwork={mayDoFieldwork}
                                checklistItems={selected.checklist.map((i) => ({ id: i.id, prompt: i.prompt }))}
                            />

                            <div>
                                <div className="mb-2 flex items-center justify-between gap-compact">
                                    <Heading level={3}>{t.findingsTab} ({selected.findings?.length || 0})</Heading>
                                    {mayRaiseFindings && !readOnly && (
                                        <Button
                                            variant="secondary"
                                            size="sm"
                                            icon={<Plus />}
                                            onClick={() => setIsFindingOpen(true)}
                                            id="new-audit-finding-btn"
                                        >
                                            {tx('findingModal.trigger')}
                                        </Button>
                                    )}
                                </div>
                                {selected.findings?.length > 0 && selected.findings.map((f) => (
                                    <ShadedRow key={f.id} className="mb-2">
                                        <div className="flex items-center justify-between">
                                            {/* Opens the finding in the register (#4962),
                                                which links back here by its source. */}
                                            <Link
                                                href={`/t/${tenantSlug}/findings?finding=${f.id}`}
                                                className="text-sm font-medium text-content-default underline-offset-2 hover:underline"
                                                id={`audit-finding-link-${f.id}`}
                                            >
                                                {tc(f.title)}
                                            </Link>
                                            {/* The severity's label, not the stored enum value. */}
                                            <StatusBadge variant={FINDING_SEVERITY_VARIANT[f.severity] ?? 'info'}>
                                                {tx.has(`findingModal.severityOptions.${f.severity}`) ? tx(`findingModal.severityOptions.${f.severity}`) : f.severity}
                                            </StatusBadge>
                                        </div>
                                    </ShadedRow>
                                ))}
                            </div>
                        </div>
                    ) : (
                        <div className={cn(cardVariants({ density: 'spacious' }), 'text-center text-content-subtle')}>{t.selectAudit}</div>
                    )}
                </div>
            </div>

            <NewAuditModal
                open={isCreateOpen}
                setOpen={setIsCreateOpen}
                tenantSlug={tenantSlug}
                onCreated={(a) => loadAudit(a.id)}
                labels={{
                    auditTitle: t.auditTitle,
                    auditors: t.auditors,
                    scope: t.scope,
                    cancel: t.cancel,
                    createAudit: t.createAudit,
                    newAudit: t.newAudit,
                }}
            />

            {selected && (
                <NewFindingModal
                    open={isFindingOpen}
                    setOpen={setIsFindingOpen}
                    auditId={selected.id}
                    apiUrl={apiUrl}
                    onCreated={() => {
                        // #8 — reload the detail AND revalidate the list key so the
                        // row's _count.findings stops showing a stale count.
                        void loadAudit(selected.id);
                        void auditsQuery.mutate();
                    }}
                />
            )}

            {selected && (
                <ConfirmDialog
                    showModal={isCancelOpen}
                    setShowModal={setIsCancelOpen}
                    tone="warning"
                    title={tx('detail.cancelConfirm.title')}
                    description={tx('detail.cancelConfirm.description')}
                    confirmLabel={tx('detail.cancelConfirm.confirm')}
                    cancelLabel={tx('detail.cancelConfirm.keep')}
                    onConfirm={async () => {
                        // A refusal keeps the dialog open; its toast says why.
                        if (!(await updateAuditStatus('CANCELLED'))) {
                            throw new Error('audit_cancel_refused');
                        }
                    }}
                />
            )}

            {selected && (
                <EditAuditModal
                    open={isEditOpen}
                    setOpen={setIsEditOpen}
                    audit={selected}
                    // The same PUT the checklist and status writes go through.
                    // The modal owns the form; the request stays here, where it
                    // is already keyed on the audits list — so the row the edit
                    // changed revalidates without the modal knowing whether the
                    // live key is `/audits` or the cycle-scoped variant.
                    save={(body) => auditWrite.trigger({ auditId: selected.id, body })}
                    onSaved={() => {
                        // Only the detail pane needs a nudge: it is component
                        // state, not a cache entry. The LIST revalidation is the
                        // mutation's own, so calling `auditsQuery.mutate()` here
                        // would just be a second request for the same key.
                        void loadAudit(selected.id);
                    }}
                />
            )}

            {/* #6037 — a checklist item's discussion. Closing it reloads the
                audit, so the row's count follows what was posted. */}
            <Sheet
                open={commentsItem !== null}
                onOpenChange={(open) => {
                    if (!open) {
                        setCommentsItem(null);
                        if (selected) void loadAudit(selected.id);
                    }
                }}
                size="md"
                title={tComments('sheetTitle')}
            >
                <Sheet.Header title={tComments('sheetTitle')} />
                <Sheet.Body>
                    {commentsItem && (
                        <div className="space-y-default">
                            <p className="text-sm text-content-default">{checklistPromptText(commentsItem.prompt, tc)}</p>
                            <LazyCommentThread
                                targetType="AUDIT_CHECKLIST_ITEM"
                                targetId={commentsItem.id}
                                idPrefix="checklist-item-comments"
                            />
                        </div>
                    )}
                </Sheet.Body>
            </Sheet>
        </div>
    );
}
