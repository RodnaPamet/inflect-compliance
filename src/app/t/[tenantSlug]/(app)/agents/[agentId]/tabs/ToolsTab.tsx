'use client';

/**
 * TOOLS — what this agent may reach, and whether the tools it reaches are the
 * ones anybody reviewed.
 *
 * Two resources, deliberately drawn apart on one panel:
 *
 *   • GRANTS (`/admin/agents/:id/tools`, key `admin.agent_tool_exposure`) —
 *     per-agent, deny-by-default. A tool absent from the list is unreachable
 *     however widely the credential is scoped.
 *   • MANIFEST PINS (`/admin/agents/tool-manifests`, key `admin.agent_registry`
 *     plus the role-tier admin check) — TENANT-WIDE, and rendered by
 *     `ToolManifestPins` under its own heading and scope badge. See that file
 *     for why a tenant-wide control inside a per-agent tab has to look like one.
 *
 * They share no id and no permission key, so they fail independently and are
 * gated independently: the grants half nulls its own read key and renders a
 * permission panel in its place, while the pins render on the register key —
 * the one this page already required to open at all.
 *
 * ## Why this tab is not disabled on `!canGrantTools`
 *
 * It was, briefly, and that was wrong. Disabling the tab on the NARROWER of
 * the two keys made a principal holding only the register key reach neither
 * half — including the definition pins, which are the only UI in this product
 * for the ASI04 tool-poisoning surface, and which that principal is entitled
 * to read. `EntityDetailLayout` makes a disabled tab click-inert, so there was
 * no way through and nothing on screen to say why.
 *
 * The tab therefore always opens, and the grants half renders the permission
 * panel below in place of its content. Two resources behind one tab must be
 * gated at the section, not at the tab — the tab is the wrong granularity the
 * moment its contents stop sharing a key.
 *
 * ## `canGrantTools` gates the READ
 *
 * The route rule carries no `methods` restriction, so the GET 403s as well.
 * The SWR key is nulled rather than the request being fired and swallowed —
 * a 403 the UI provoked on purpose is a hash-chained `AUTHZ_DENIED` row in
 * somebody's audit log for a page they only opened.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';

import { ApiClientError } from '@/lib/api-client';
import { apiErrorMessage } from '@/lib/api-error';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
// Zero-import leaf module — the catalogue exists precisely so a surface can
// learn a tool's rung without dragging the whole tool graph into the bundle.
import { RUN_CODE_TOOL, mcpToolCapabilityClass } from '@/lib/mcp/tool-catalogue';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { ErrorState } from '@/components/ui/error-state';
import { FormField } from '@/components/ui/form-field';
import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { Plug2 } from '@inflect/ui/components/ui/icons/glyphs';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { SkeletonCard } from '@/components/ui/skeleton';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';

import {
    ToolManifestPins,
    TOOL_MANIFEST_PATH,
    type ToolManifestState,
} from './ToolManifestPins';
import { ToolWithoutApproval } from './ToolWithoutApproval';
import type { ToolsTabProps } from './types';

/** One row of the `granted` array. There is no soft-delete rail: a revoke deletes. */
interface AgentToolGrant {
    id: string;
    toolName: string;
    grantedByUserId: string | null;
    createdAt: string;
    /** Since when the agent uses it without an approval, where an Owner let it (Islestone module 6.3e). */
    automaticAt?: string | null;
}

interface AgentToolsPayload {
    agentId: string;
    granted: AgentToolGrant[];
    /**
     * The LIVE catalogue, not the granted set — the picker's source, and the
     * only thing that tells an inert grant (a tool this build no longer
     * defines) apart from a working one.
     */
    available: string[];
    /**
     * WHAT THE RUNTIME HANDS A RUN THAT NOBODY GRANTED (#3569).
     *
     * Measured: a Flue run bound with no tools at all still reaches the model
     * with `task`, and with `activate_skill` once it mounts a skill. This
     * panel's claim is otherwise an intersection — a tool absent from the
     * grants is unreachable however widely the credential is scoped — and that
     * claim was true of the tools this product supplies and silent about these.
     *
     * Optional, so an older cached response renders the panel as it was rather
     * than crashing on a missing array.
     */
    runtimeProvided?: Array<{
        name: string;
        appearsWhen: 'always' | 'when-skills-mounted' | 'when-subagents-defined' | 'when-flow-has-checkpoints';
        boundedBy: string;
    }>;
    /**
     * The AGENT's effective autonomy ceiling — `min(registered autonomy, tier
     * cap)` — resolved server-side by the same helper the tool boundary uses.
     *
     * NOT the per-call ceiling: a credential carries its own maximum which is
     * minned in as well, so a tool within this ceiling can still be refused for
     * a particular API key. This is the number that is true of the agent
     * whoever calls it, which is the question a register page answers.
     *
     * Optional because a payload written before this field existed has none,
     * and a missing ceiling must read as "not known" rather than as zero — a
     * default of 0 would paint every grant as unreachable.
     */
    autonomyCeiling?: number;
    /** The rung each catalogue tool requires, keyed by tool name. */
    requiredAutonomy?: Record<string, number>;
    /**
     * The tools an Owner may let the agent use without an approval, and the
     * agent's own rules that ask for one all the same. Absent from an older
     * payload, which then offers the choice on no row.
     */
    automatic?: { tools: string[]; obstacles: string[] };
}

/**
 * The six comparisons `evaluateAssessmentStaleness` makes. Restated here
 * because the union lives in `@/lib/agentic/agent-assessment-staleness`
 * alongside the scorer, and this surface needs the NAMES, not the module.
 *
 * An unrecognised seventh is rendered, not dropped — see `stalenessTriggerOther`.
 */
const STALENESS_TRIGGERS = [
    'AUTONOMY_RAISED',
    'TOOL_GRANTED',
    'DATA_SCOPE_WIDENED',
    'REVERSIBILITY_WORSENED',
    'PROVENANCE_WIDENED',
    'MODEL_CHANGED',
] as const;

type StalenessTrigger = (typeof STALENESS_TRIGGERS)[number];

function isKnownTrigger(value: string): value is StalenessTrigger {
    return (STALENESS_TRIGGERS as readonly string[]).includes(value);
}

/**
 * The verdict `reassessAgentAfterChangeInTx` commits with the grant.
 *
 * `stale` is `triggers.length > 0` over the STANDING assessment's frozen
 * basis — NOT over the delta this request caused. An agent whose data scope
 * was widened last week comes back stale on the next grant, so the tool cannot
 * be named as the cause unless `TOOL_GRANTED` is actually among the triggers.
 *
 * `rescored` is non-null when the SAME transaction recomputed the tier upward.
 * The grant is not what did that — the tool list is not a scorer input — but
 * the reconcile runs on any change, so a widened axis can narrow the ceiling
 * in the step the operator thinks of as "granting a tool".
 */
interface GrantStaleness {
    stale: boolean;
    triggers: string[];
    rescored: { from: string; to: string } | null;
}

interface GrantResult {
    toolName: string;
    staleness: GrantStaleness | null;
}

/** The staleness notice, with the tool that provoked the reconcile. */
interface StaleNotice {
    toolName: string;
    verdict: GrantStaleness;
}

export function ToolsTab({ agentId, refreshToken, onChanged, canGrantTools, canReadRegistry = true, canWaiveApproval = false }: ToolsTabProps) {
    const t = useTranslations('admin');
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const triggerUndoToast = useToastWithUndo();

    const { data, error, isLoading, mutate } = useTenantSWR<AgentToolsPayload>(
        canGrantTools ? `/admin/agents/${agentId}/tools` : null,
    );

    /**
     * The SAME key `ToolManifestPins` reads, and therefore the same SWR cache
     * entry — the hook keys on the resolved URL, so this is not a second
     * request. Read here because "this agent can call these tools" and "the
     * boundary is currently refusing this tool for every agent" were otherwise
     * two facts on one panel that nothing joined, and the grants half then read
     * as live authority for a tool that cannot be called at all.
     *
     * Gated by `admin.agent_registry`. Not every mount holds it (#5313): the
     * shell opens this tab on the tool-exposure key alone, and a read the
     * route refuses writes an AUTHZ_DENIED row on every mount and focus. So it
     * is fired only with `canReadRegistry`; without it the blocked state is
     * unknown and the grants list says so.
     */
    const { data: manifests, error: manifestError } =
        useTenantSWR<ToolManifestState[]>(canReadRegistry ? TOOL_MANIFEST_PATH : null);

    useEffect(() => { void mutate(); }, [refreshToken, mutate]);

    const [selected, setSelected] = useState<ComboboxOption | null>(null);
    const [granting, setGranting] = useState(false);
    const [writeError, setWriteError] = useState<string | null>(null);
    const [stale, setStale] = useState<StaleNotice | null>(null);

    const granted = useMemo(() => data?.granted ?? [], [data]);
    const available = useMemo(() => data?.available ?? [], [data]);
    const ceiling = data?.autonomyCeiling;
    const requiredAutonomy = useMemo(() => data?.requiredAutonomy ?? {}, [data]);

    /**
     * Is this grant above what the agent's ceiling can reach?
     *
     * UNDEFINED, not false, when the answer is unknown — an older payload with
     * no ceiling, or a tool the catalogue no longer declares. The caller
     * renders nothing in that case rather than an "OK" it has not established,
     * because a reassuring badge nobody computed is worse than no badge.
     */
    const aboveCeiling = useCallback(
        (toolName: string): boolean | undefined => {
            if (typeof ceiling !== 'number') return undefined;
            const required = requiredAutonomy[toolName];
            if (typeof required !== 'number') return undefined;
            return required > ceiling;
        },
        [ceiling, requiredAutonomy],
    );

    const grantedNames = useMemo(() => new Set(granted.map((g) => g.toolName)), [granted]);
    const options = useMemo<ComboboxOption[]>(
        () =>
            available
                .filter((name) => !grantedNames.has(name))
                .map((name) => ({ value: name, label: name })),
        [available, grantedNames],
    );

    const blockedTools = useMemo(
        () => new Set((manifests ?? []).filter((m) => m.blocked).map((m) => m.toolName)),
        [manifests],
    );

    function capabilityLabel(toolName: string): string {
        return mcpToolCapabilityClass(toolName) === 'read'
            ? t('agentDetail.tools.capabilityRead')
            : t('agentDetail.tools.capabilityPropose');
    }

    async function grant(toolName: string) {
        if (granting) return;
        setGranting(true);
        setWriteError(null);
        setStale(null);
        try {
            const res = await fetch(apiUrl(`/admin/agents/${agentId}/tools`), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ toolName }),
            });
            const body: unknown = await res.json().catch(() => null);

            if (!res.ok) {
                // A 403 body is deliberately uninformative and never names the
                // key; every other refusal here is an authored sentence that
                // says which rung or which axis blocked the grant, and those
                // are worth reading verbatim.
                setWriteError(
                    res.status === 403
                        ? t('agentDetail.tools.grantForbidden')
                        : apiErrorMessage(body, t('agentDetail.tools.grantFailed')),
                );
                return;
            }

            const result = body as GrantResult | null;
            setSelected(null);
            // The write LANDED. Everything past this point is bookkeeping, and
            // a revalidation that fails must not be reported as a failed grant
            // — so the re-read is awaited for ordering but its rejection is
            // swallowed here rather than falling into the catch below. SWR
            // still records the failure on `error`, and the panel says so.
            await mutate().catch(() => undefined);
            onChanged?.();
            if (result?.staleness?.stale) {
                setStale({ toolName, verdict: result.staleness });
            }
            toast.success(t('agentDetail.tools.grantSuccess', { toolName }));
        } catch {
            // A rejected fetch — offline, DNS, a navigation that aborted the
            // request — never reaches the `!res.ok` branch above. Without this
            // the spinner simply stops and the panel says nothing at all.
            setWriteError(t('agentDetail.tools.grantFailed'));
        } finally {
            setGranting(false);
        }
    }

    /**
     * REVOKE — Epic 67 delayed commit (#2453).
     *
     * This deleted on one click, with no undo rail, and `AgentToolGrant` has no
     * soft-delete: the row is gone and re-granting is a new grant by a new
     * actor at a new time. A destructive action with no way back is precisely
     * what Epic 67 exists to replace.
     *
     * The row disappears IMMEDIATELY via a local SWR write, and the DELETE is
     * deferred. Undo cancels before anything reaches the server, so the grant
     * survives with its original `grantedByUserId` and `createdAt` — which a
     * re-grant could not preserve.
     *
     * Revoking is also the EMERGENCY direction, and a delay is exactly what an
     * emergency does not want. That tension is resolved in the operator's
     * favour rather than the abstraction's: the tool stops being reachable when
     * the DELETE lands, not when the toast appears, so the kill switch — which
     * is immediate and carries no delay — remains the control for "stop this
     * now". The copy for that distinction lives in the stop-comparison (#2459).
     */
    function revoke(toolName: string) {
        setWriteError(null);
        // The standing staleness notice names a tool the agent could reach. It
        // stops being true the moment one is taken back.
        setStale(null);

        const previous = data;
        // Optimistic, and local-only: `revalidate: false` or the pending row
        // reappears on the next focus revalidation and the undo window becomes
        // a flicker.
        if (previous) {
            void mutate(
                { ...previous, granted: previous.granted.filter((g) => g.toolName !== toolName) },
                { revalidate: false },
            );
        }
        const restore = () => {
            if (previous) void mutate(previous, { revalidate: false });
        };

        triggerUndoToast({
            message: t('agentDetail.tools.revokeScheduled', { toolName }),
            undoMessage: t('agentDetail.tools.revokeUndo'),
            action: async () => {
                const res = await fetch(
                    // The tool rides in the QUERY STRING, not a body: revocation
                    // is the emergency direction and has to work from anything
                    // that can form a URL, so the route reads `?tool=` and 400s
                    // without it.
                    apiUrl(`/admin/agents/${agentId}/tools?tool=${encodeURIComponent(toolName)}`),
                    { method: 'DELETE' },
                );
                if (!res.ok) {
                    if (res.status === 404) {
                        // NOT a failure: the revoke is not idempotent and a
                        // second one 404s, but the row being gone is what was
                        // asked for. Re-read and say so quietly rather than
                        // restoring a grant that does not exist.
                        toast.info(t('agentDetail.tools.revokeAlreadyGone', { toolName }));
                        await mutate().catch(() => undefined);
                        return;
                    }
                    const body: unknown = await res.json().catch(() => null);
                    setWriteError(
                        res.status === 403
                            ? t('agentDetail.tools.revokeForbidden')
                            : apiErrorMessage(body, t('agentDetail.tools.revokeFailed')),
                    );
                    // THROW so the rail's own error path runs: without it the
                    // toast reports a commit that did not happen and the row
                    // stays optimistically absent.
                    throw new Error('revoke failed');
                }
                await mutate().catch(() => undefined);
                onChanged?.();
            },
            undoAction: restore,
            onError: () => {
                restore();
                // Set only if `action` did not already say something more
                // specific — a network throw reaches here with nothing set.
                setWriteError((prev) => prev ?? t('agentDetail.tools.revokeFailed'));
            },
        });
    }

    function grantsBody() {
        if (error) {
            const status = error instanceof ApiClientError ? error.status : 0;
            if (status === 403) {
                return (
                    <InlineNotice variant="info" title={t('agentDetail.tools.forbiddenTitle')}>
                        {t('agentDetail.tools.forbiddenBody')}
                    </InlineNotice>
                );
            }
            if (status === 400) {
                // The only 400 `listAgentTools` raises today is the retired-
                // agent refusal — `assertCanRead` throws 403 and a missing
                // agent throws 404 — and `ValidationError` carries the generic
                // BAD_REQUEST code, so there is nothing to discriminate on.
                // The server's own sentence is therefore the body: a second 400
                // added later says what it is instead of being relabelled as
                // retirement under an authored headline.
                // `reason`, not `message`: with no envelope message the latter is the
                // synthesised status line, not the server's sentence (#4987).
                const refusal = error instanceof ApiClientError ? (error.reason ?? '') : '';
                return (
                    <InlineNotice variant="warning" title={t('agentDetail.tools.refusedTitle')}>
                        {refusal || t('agentDetail.tools.retiredBody')}
                    </InlineNotice>
                );
            }
            return (
                <ErrorState
                    title={t('agentDetail.tools.loadFailedTitle')}
                    description={t('agentDetail.tools.loadFailedBody')}
                    onRetry={() => void mutate()}
                    retryLabel={t('agentDetail.tools.retry')}
                />
            );
        }

        if (isLoading && !data) return <SkeletonCard lines={4} />;

        return (
            <div className="space-y-default">
                <div className="flex flex-wrap items-end gap-compact">
                    <FormField
                        label={t('agentDetail.tools.grantLabel')}
                        description={t('agentDetail.tools.grantHint')}
                        // Its own line on a phone, where the button beside it left the hint four words wide.
                        className="w-full min-w-0 sm:w-auto sm:flex-1"
                    >
                        <Combobox
                            id="agent-tool-grant-input"
                            name="toolName"
                            options={options}
                            selected={selected}
                            setSelected={setSelected}
                            placeholder={t('agentDetail.tools.grantPlaceholder')}
                            searchPlaceholder={t('agentDetail.tools.grantSearchPlaceholder')}
                            emptyState={t('agentDetail.tools.allGranted')}
                            // The rung the tool needs, beside the tool. The tier
                            // cap refuses a grant the agent could never exercise,
                            // and this is where that is cheap to notice.
                            optionRight={(option) => (
                                <span className="text-xs text-content-subtle">
                                    {capabilityLabel(option.value)}
                                </span>
                            )}
                            matchTriggerWidth
                            forceDropdown
                            buttonProps={{ className: 'w-full' }}
                            caret
                        />
                    </FormField>
                    {/*
                        WHAT THIS GRANT WIDENS, before the click (#2455).

                        The capability class was visible only INSIDE the dropdown,
                        beside each option — so it was gone by the time the
                        operator had chosen and was looking at the Grant button.
                        The moment that matters is the one before the press, and
                        at that moment the screen said nothing.

                        The two classes differ in the thing an operator most
                        needs to know and is most likely to assume wrongly: a
                        PROPOSE tool cannot commit. It queues, and a human
                        approves. Someone who reads "propose" as "write" refuses
                        grants that were safe; someone who reads it as "read"
                        grants more than they meant.
                    */}
                    {selected && (
                        <InlineNotice
                            variant="info"
                            icon={null}
                            data-testid="agent-tool-grant-widens"
                        >
                            {mcpToolCapabilityClass(selected.value) === 'read'
                                ? t('agentDetail.tools.widensRead', { tool: selected.value })
                                : t('agentDetail.tools.widensPropose', { tool: selected.value })}
                            {blockedTools.has(selected.value) && (
                                // The manifest gate refuses this tool outright
                                // right now, so the grant would be inert. Said
                                // here rather than discovered later by an agent
                                // that silently cannot reach it.
                                <span className="block mt-1 text-content-warning">
                                    {t('agentDetail.tools.widensBlocked')}
                                </span>
                            )}
                        </InlineNotice>
                    )}
                    {/*
                        SECONDARY, not primary. Widening what an agent may reach
                        is an everyday administrative edit, not the page's
                        centre of gravity — the register's emphasis belongs to
                        the moves that stop an agent, and the product-wide
                        primary ceiling is spent on those.
                    */}
                    <Button
                        variant="secondary"
                        size="sm"
                        loading={granting}
                        disabled={!selected}
                        onClick={() => {
                            if (selected) void grant(selected.value);
                        }}
                        data-testid="agent-tool-grant-submit"
                    >
                        {t('agentDetail.tools.grantAction')}
                    </Button>
                </div>

                {granted.length === 0 ? (
                    <InlineEmptyState
                        icon={Plug2}
                        title={t('agentDetail.tools.noTools')}
                        description={t('agentDetail.tools.noToolsDescription')}
                    />
                ) : (
                    <ul className="divide-y divide-border-subtle">
                        {granted.map((row) => {
                            // A grant naming a tool this build no longer defines
                            // is inert rather than dangerous — nothing can call a
                            // tool that is gone — but it reads as authority in the
                            // register, so it says what it is.
                            const unavailable = !available.includes(row.toolName);
                            // `run_code` (agent code execution, Step 4) leaves
                            // the catalogue while the code-execution switch is
                            // off: still this build's tool, so it says that
                            // rather than "not in this build".
                            const codeOff = unavailable && row.toolName === RUN_CODE_TOOL;
                            const inert = unavailable && !codeOff;
                            // A tool the MCP boundary is refusing outright: the
                            // grant is real, the authority is not exercisable
                            // until the definition below is pinned again.
                            const blocked = blockedTools.has(row.toolName);
                            return (
                                <li
                                    key={row.id}
                                    className="flex flex-wrap items-start justify-between gap-default py-compact"
                                    data-testid={`agent-tool-row-${row.toolName}`}
                                >
                                    <div className="space-y-tight">
                                        <div className="flex flex-wrap items-center gap-tight">
                                            <span className="font-mono text-sm text-content-emphasis">
                                                {row.toolName}
                                            </span>
                                            {codeOff || inert ? (
                                                // One warning badge, worded by why the grant does
                                                // nothing now: the code-execution switch is off, or
                                                // the tool left this build's catalogue.
                                                <StatusBadge variant="warning" size="sm">
                                                    {codeOff
                                                        ? t('agentDetail.tools.codeExecutionOffBadge')
                                                        : t('agentDetail.tools.inertBadge')}
                                                </StatusBadge>
                                            ) : (
                                                <StatusBadge variant="neutral" size="sm">
                                                    {capabilityLabel(row.toolName)}
                                                </StatusBadge>
                                            )}
                                            {aboveCeiling(row.toolName) === true && (
                                                /*
                                                  INLINE TEXT, not a badge. The
                                                  row already carries a loud
                                                  primary — the capability or
                                                  the inert warning — and a
                                                  refusing manifest adds a second
                                                  in red. A third competing badge
                                                  is what `badge-density` exists
                                                  to stop, and its advice is the
                                                  design advice too: one loud
                                                  badge per row, secondaries
                                                  quietened into the chrome.

                                                  THE THIRD WAY A GRANT IS DEAD.
                                                  `inert` means the tool is gone
                                                  and `blocked` means the manifest
                                                  refuses it; this one means the
                                                  tool exists, is pinned, and the
                                                  agent cannot reach its rung.

                                                  `assertGrantWithinTier` refuses
                                                  an over-TIER grant when it is
                                                  made, which is why this is not
                                                  already impossible — it never
                                                  checks the registered autonomy,
                                                  it does not run again when a
                                                  re-score narrows the cap, and it
                                                  deliberately passes every grant
                                                  on an unscored agent.
                                                */
                                                <span
                                                    className="text-xs text-content-warning"
                                                    data-testid={`agent-tool-above-ceiling-${row.toolName}`}
                                                >
                                                    {t('agentDetail.tools.aboveCeilingBadge', {
                                                        required: requiredAutonomy[row.toolName],
                                                        // `aboveCeiling` returned
                                                        // true, which it cannot do
                                                        // unless this is a number.
                                                        ceiling: ceiling ?? 0,
                                                    })}
                                                </span>
                                            )}
                                            {blocked && (
                                                <StatusBadge
                                                    variant="error"
                                                    tone="solid"
                                                    size="sm"
                                                    data-testid={`agent-tool-blocked-${row.toolName}`}
                                                >
                                                    {t('agentDetail.tools.manifests.blockedBadge')}
                                                </StatusBadge>
                                            )}
                                        </div>
                                        <p className="text-xs text-content-muted">
                                            {t('agentDetail.tools.grantedAt', {
                                                when: formatDateTime(row.createdAt),
                                            })}{' '}
                                            {row.grantedByUserId
                                                ? t('agentDetail.tools.grantedBy', {
                                                      user: row.grantedByUserId,
                                                  })
                                                : t('agentDetail.tools.grantedByUnrecorded')}
                                        </p>
                                        {inert && (
                                            <p className="max-w-prose text-xs text-content-subtle">
                                                {t('agentDetail.tools.inertHint')}
                                            </p>
                                        )}
                                        {codeOff && (
                                            <p className="max-w-prose text-xs text-content-subtle" data-testid="agent-tool-code-execution-off">
                                                {t('agentDetail.tools.codeExecutionOffHint')}
                                            </p>
                                        )}
                                        {blocked && (
                                            <p className="max-w-prose text-xs text-content-subtle">
                                                {t('agentDetail.tools.blockedHint')}
                                            </p>
                                        )}
                                        {data?.automatic?.tools.includes(row.toolName) && (
                                            <ToolWithoutApproval
                                                agentId={agentId}
                                                toolName={row.toolName}
                                                since={row.automaticAt ?? null}
                                                obstacles={data.automatic.obstacles}
                                                mayTurnOn={canWaiveApproval}
                                                onChanged={() => mutate()}
                                            />
                                        )}
                                    </div>
                                    <Button
                                        variant="destructive"
                                        size="sm"
                                        onClick={() => void revoke(row.toolName)}
                                        data-testid={`agent-tool-revoke-${row.toolName}`}
                                    >
                                        {t('agentDetail.tools.revokeAction')}
                                    </Button>
                                </li>
                            );
                        })}
                    </ul>
                )}

                {/*
                    An absent "refused at the boundary" badge otherwise reads as
                    "checked, and fine". When the pin states did not load it was
                    not checked, and the grants list must not be allowed to imply
                    the quieter of the two.
                */}
                {(manifestError || !canReadRegistry) && granted.length > 0 && (
                    <p className="max-w-prose text-xs text-content-subtle">
                        {t('agentDetail.tools.blockedUnknown')}
                    </p>
                )}
            </div>
        );
    }

    return (
        <div className="space-y-section">
            <Card as="section" density="compact" className="space-y-default">
                <div className="space-y-tight">
                    <div className="flex flex-wrap items-center gap-tight">
                        <Plug2 className="w-4 h-4 text-content-subtle" aria-hidden="true" />
                        <Heading level={2}>{t('agentDetail.tools.heading')}</Heading>
                        {/*
                            `!error` as well as `data`: the hook keeps previous
                            data across a failed revalidation, so without it a
                            count from the last good read sits in the heading
                            beside a body saying the list did not load.
                        */}
                        {canGrantTools && !error && data && (
                            <StatusBadge variant="neutral" size="sm">
                                {t('agentDetail.tools.grantCount', {
                                    granted: granted.length,
                                    total: available.length,
                                })}
                            </StatusBadge>
                        )}
                    </div>
                    <p className="max-w-prose text-sm text-content-muted">
                        {t('agentDetail.tools.intro')}
                    </p>
                </div>

                {writeError && (
                    <InlineNotice variant="error" onDismiss={() => setWriteError(null)}>
                        {writeError}
                    </InlineNotice>
                )}

                {stale?.verdict.stale && (
                    <InlineNotice
                        variant="warning"
                        title={t('agentDetail.tools.stalenessTitle')}
                        onDismiss={() => setStale(null)}
                    >
                        <div className="space-y-tight">
                            <p>
                                {/*
                                    Only the tool-attributed sentence when the
                                    grant is actually among the triggers. The
                                    verdict is computed against the standing
                                    assessment's frozen basis, so an axis widened
                                    last week returns `stale` on today's grant —
                                    and naming this tool as the cause would be
                                    the panel asserting something the API never
                                    said.
                                */}
                                {stale.verdict.triggers.includes('TOOL_GRANTED')
                                    ? t('agentDetail.tools.stalenessCauseTool', {
                                          toolName: stale.toolName,
                                      })
                                    : t('agentDetail.tools.stalenessCauseOther')}
                            </p>
                            {stale.verdict.triggers.length > 0 && (
                                <ul className="list-disc pl-4">
                                    {stale.verdict.triggers.map((trigger) => (
                                        <li key={trigger}>
                                            {isKnownTrigger(trigger)
                                                ? t(`agentDetail.tools.stalenessTrigger.${trigger}`)
                                                : t('agentDetail.tools.stalenessTriggerOther', {
                                                      trigger,
                                                  })}
                                        </li>
                                    ))}
                                </ul>
                            )}
                            <p>
                                {/*
                                    The reconcile runs `rescoreAgainstStandingAnswers`
                                    in the same transaction and CAN raise the
                                    tier. Claiming the tier did not move without
                                    reading `rescored` is the one sentence here
                                    that could send an operator away from a
                                    narrowed ceiling.
                                */}
                                {stale.verdict.rescored
                                    ? t('agentDetail.tools.stalenessRescored', {
                                          from: stale.verdict.rescored.from,
                                          to: stale.verdict.rescored.to,
                                      })
                                    : t('agentDetail.tools.stalenessNoRescore')}
                            </p>
                        </div>
                    </InlineNotice>
                )}

                {canGrantTools ? (
                    grantsBody()
                ) : (
                    // Not an error and not an empty list: the read itself needs
                    // a key this principal does not hold. Saying which authority
                    // is missing is the whole content of this panel — the 403
                    // body never names it. Reachable: the shell does not disable
                    // this tab, precisely so the pins below stay readable.
                    <InlineNotice variant="info" title={t('agentDetail.tools.forbiddenTitle')}>
                        {t('agentDetail.tools.forbiddenBody')}
                    </InlineNotice>
                )}
            </Card>

            {/*
                WHAT ARRIVES REGARDLESS (#3569).

                A SEPARATE CARD, never a section of the grants list above.
                Merging them would answer "what can this agent reach" with a
                true set and a false implication — that the register decided
                every entry on it. Three questions, three places: what was
                granted, what could be, and what the runtime hands over anyway.

                Rendered even though neither tool widens reach today, because
                the gap this closes is not a reach gap. It is that an operator
                reading this page saw a shorter list than the model does, and
                had no way to know.
            */}
            {(data?.runtimeProvided ?? []).length > 0 && (
                <Card className="space-y-tight p-4" data-testid="agent-runtime-tools">
                    <Heading level={3} className="text-sm">
                        {t('agentDetail.tools.runtimeTitle')}
                    </Heading>
                    <p className="text-content-muted text-xs">
                        {t('agentDetail.tools.runtimeBody')}
                    </p>
                    <ul className="space-y-compact">
                        {(data?.runtimeProvided ?? []).map((rt) => (
                            <li
                                key={rt.name}
                                data-testid={`runtime-tool-${rt.name}`}
                                data-appears-when={rt.appearsWhen}
                                className="space-y-tight"
                            >
                                <div className="flex items-center gap-tight">
                                    <code className="text-content-default text-xs">{rt.name}</code>
                                    {/*
                                        THE CONDITION, as quiet inline text and
                                        not a badge. `task` arrives on every run
                                        and `activate_skill` only once a skill is
                                        mounted, and that difference is why only
                                        one of them follows something this product
                                        declared — so it has to be legible.

                                        A badge is the wrong weight for it, and
                                        `badge-density` said so: this file was
                                        already at its budget of four, and the
                                        guard's prescription is the right call on
                                        the merits rather than a constraint to
                                        work around. The subject of the row is the
                                        TOOL; the condition qualifies it. One loud
                                        signal per row, secondaries in the chrome.
                                    */}
                                    <span className="text-content-subtle text-xs">
                                        {rt.appearsWhen === 'always'
                                            ? t('agentDetail.tools.runtimeAlways')
                                            : rt.appearsWhen === 'when-subagents-defined'
                                              ? t('agentDetail.tools.runtimeWhenSubagents')
                                              : rt.appearsWhen === 'when-flow-has-checkpoints'
                                                ? t('agentDetail.tools.runtimeWhenCheckpoints')
                                                : t('agentDetail.tools.runtimeWhenSkills')}
                                    </span>
                                </div>
                                {/* WHY IT IS NOT A HOLE, in the terms the
                                    intersection is stated in. Rendered rather
                                    than summarised: a reviewer checking this
                                    page needs the sentence, not a reassuring
                                    adjective. */}
                                <p className="text-content-muted text-xs">{rt.boundedBy}</p>
                            </li>
                        ))}
                    </ul>
                </Card>
            )}

            <ToolManifestPins refreshToken={refreshToken} canRead={canReadRegistry} />
        </div>
    );
}
