'use client';

/**
 * The identity write ladder — the control that decides whether this product may
 * disable or create accounts in a customer's own directory.
 *
 * ## Why it needed a page at all
 *
 * The route has existed since the ladder shipped; nothing in the product called
 * it. So the only way to move a tenant from DISABLED to DRY_RUN was a hand-made
 * HTTP request from someone holding an OWNER session — which meant the mandated
 * seven-day observation could not be STARTED through the product, and the
 * ladder's whole design argument (that widening must be a deliberate, reviewable
 * act) rested on folklore passed between operators.
 *
 * ## The three things this page must do that a generic settings form would not
 *
 * 1. **Show the refusal, not just the disabled button.** The GET returns
 *    `blockedReason` for each direction's next rung precisely so a control can
 *    explain itself. Greying one out with no reason is how an operator concludes
 *    the feature is broken and goes looking for a bug that is not there.
 *
 * 2. **Narrowing is one click and never confirmed.** Widening grants standing
 *    power over a customer's directory and is confirmed every time; narrowing
 *    takes it away and is the emergency stop. Putting a dialog in front of the
 *    stop is how you make someone hesitate at the moment they should not. The
 *    asymmetry is deliberate, not an oversight.
 *
 * 3. **Say when the rung is above what the runtime will honour.** The ladder is
 *    a statement of intent stored on the tenant; each pass enforces its own
 *    clamp (`LEAVER_MAX_MODE`, `JOINER_MAX_MODE`) and refuses anything above it.
 *    Both directions are implemented (`DIRECTION_IMPLEMENTED` is true for each)
 *    and both are settable here, up to `AUTOMATIC`: an Owner can widen the
 *    leaver until it DISABLES accounts in the customer's directory, and the
 *    joiner until it CREATES them (Entra, with the connection's own grants).
 *    Both clamps sit at `AUTOMATIC`, so no rung the ladder can reach is above
 *    either today; each clamp is kept as the brake, and the page shows the
 *    clamp notice only once one is lowered. A control that accepts a value the
 *    system ignores, silently, is worse than one that refuses.
 *
 * The page offers only the NEXT rung, never a jump. The usecase already refuses
 * skips and enforces the seven-day minimum — this surfaces those rules rather
 * than re-implementing them, so there is one place they can be wrong.
 */
import { useCallback, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { LABELLED_PROVIDERS } from '@/lib/integrations/provider-labels';
import { isAboveClamp, type IdentityWriteMode, type WriteModeRefusal } from '@/lib/identity/write-ladder';

import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl, useTenantHref } from '@/lib/tenant-context-provider';
import { Heading } from '@/components/ui/typography';
import { PageBreadcrumbs } from '@/components/layout/PageBreadcrumbs';
import { BackAffordance } from '@/components/nav/BackAffordance';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';

import { LadderRungCard } from '@/components/admin/LadderRungCard';
import { apiErrorMessage } from '@/lib/api-error';

// Imported, not respelled. This was a hand-written union of the same strings,
// which is how a client keeps offering a rung the ladder has retired: when
// PROPOSE was removed (#2241) a local copy would have gone on type-checking a
// `MODE_VARIANT` entry and a `writeLadder.mode.PROPOSE` lookup for a value the
// server can no longer send. Deriving it makes a retired rung a build error here.
type Mode = IdentityWriteMode;
type Direction = 'leaver' | 'joiner';

interface DirectionState {
    mode: Mode;
    dryRunSince: string | null;
    nextMode: Mode | null;
    /** The server's English sentence; shown only when no code came with it. */
    blockedReason: string | null;
    /** The refusal as a code, worded here in the reader's language (#4874). */
    blocked?: WriteModeRefusal | null;
    /** Completed passes in the dry-run window, when the direction is in one. */
    passesInWindow?: number | null;
}

interface HrisFeed {
    name: string;
    provider: string;
}

interface Directory extends HrisFeed {
    leaverWrites: boolean;
    joinerWrites: boolean;
}

interface LadderPayload {
    directions: Record<Direction, DirectionState>;
    dryRunMinDays: number;
    dryRunMinPasses?: number;
    /** The HR connections switched on: whom both passes believe. */
    hrisFeeds?: HrisFeed[];
    /** The directories switched on, and what Inflect may write to each. */
    directories?: Directory[];
    honoured: Record<Direction, { maxMode: Mode; implemented: boolean }>;
}

function writesOf({ leaverWrites, joinerWrites }: Directory): 'none' | 'leaver' | 'joiner' | 'both' {
    if (leaverWrites && joinerWrites) return 'both';
    if (leaverWrites) return 'leaver';
    return joinerWrites ? 'joiner' : 'none';
}

export function WriteLadderClient() {
    const t = useTranslations('admin');
    const apiUrl = useTenantApiUrl();
    const tenantHref = useTenantHref();
    const { data, error, isLoading, mutate } = useTenantSWR<LadderPayload>(
        '/admin/identity-write-policy',
    );

    const [pending, setPending] = useState<{ direction: Direction; mode: Mode } | null>(null);
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);

    /**
     * REJECTS on refusal, and that is load-bearing rather than sloppy.
     * `Modal.Confirm` closes itself when `onConfirm` resolves and keeps itself
     * open when it rejects — "so the caller can surface an error", in its own
     * words. Swallowing the failure here would resolve, so the dialog would
     * close over a refusal the operator never read; the widen path renders the
     * sentence inside the dialog instead. The narrow path has no dialog and
     * catches, reading the same message from the page-level notice.
     */
    const setMode = useCallback(
        async (direction: Direction, mode: Mode) => {
            setSaving(true);
            setSaveError(null);
            try {
                const res = await fetch(apiUrl('/admin/identity-write-policy'), {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ direction, mode }),
                });
                if (!res.ok) {
                    // The usecase refuses with a SENTENCE — "cannot widen more
                    // than one rung", "must sit in DRY_RUN for 7 days". Showing
                    // it beats a generic failure, because the refusal is the
                    // answer to the question the operator is about to ask.
                    const body: unknown = await res.json().catch(() => null);
                    const message = apiErrorMessage(body, t('writeLadder.saveError'));
                    setSaveError(message);
                    throw new Error(message);
                }
                setPending(null);
                setSaveError(null);
                await mutate();
            } finally {
                setSaving(false);
            }
        },
        [apiUrl, mutate, t],
    );

    /** Why the next rung is refused, in words — never the stored mode names. */
    const refusalText = (state: DirectionState): string | null => {
        const b = state.blocked;
        if (!b) return state.blocked === null ? null : state.blockedReason;
        const mode = (m: Mode) => t(`writeLadder.mode.${m}`);
        switch (b.code) {
            case 'NOT_IMPLEMENTED':
                return t('writeLadder.refusal.NOT_IMPLEMENTED');
            case 'ABOVE_CLAMP':
                return t('writeLadder.refusal.ABOVE_CLAMP', { next: mode(b.next), clamp: mode(b.clamp) });
            case 'MULTI_RUNG':
                return t('writeLadder.refusal.MULTI_RUNG', { from: mode(b.from), to: mode(b.to) });
            case 'NO_DRY_RUN_START':
                return t('writeLadder.refusal.NO_DRY_RUN_START', { mode: mode('DRY_RUN') });
            case 'TOO_FEW_PASSES':
                return t('writeLadder.refusal.TOO_FEW_PASSES', { passes: b.passes, required: b.required });
            case 'DWELL':
                return t('writeLadder.refusal.DWELL', { days: b.days, required: b.required, left: b.left });
        }
    };

    const integrationsLink = (
        <Link href={tenantHref('/admin/integrations')} className="font-medium text-content-info hover:underline">
            {t('crumb.integrations')}
        </Link>
    );

    /** A connection by its own name, with its provider's where they differ. */
    const connectionLabel = (c: HrisFeed) => {
        const label = LABELLED_PROVIDERS.has(c.provider)
            ? t(`integrations.providerLabels.${c.provider}` as Parameters<typeof t>[0])
            : c.provider;
        return c.name === label ? label : `${c.name} (${label})`;
    };

    /**
     * Whose word the passes act on. Named here because widening is what gives
     * that feed its effect, and an admin may have connected it while the policy
     * was Off.
     */
    const renderHrisFeeds = (feeds: HrisFeed[]) => (
        <InlineNotice
            variant={feeds.length === 0 ? 'warning' : 'info'}
            data-testid="write-ladder-hris-feed"
        >
            {feeds.length === 0
                ? t('writeLadder.hrisFeedNone')
                : t('writeLadder.hrisFeed', { feeds: feeds.map(connectionLabel).join(', ') })}{' '}
            {integrationsLink}
        </InlineNotice>
    );

    /**
     * Where the passes write, and what each directory permits. Named here for
     * the feed's reason: an admin may have connected one, or allowed writes to
     * it, while the policy was Off.
     */
    const renderDirectories = (directories: Directory[]) => (
        <InlineNotice
            variant={directories.length === 0 ? 'warning' : 'info'}
            data-testid="write-ladder-directory"
        >
            {directories.length === 0
                ? t('writeLadder.directoryNone')
                : t('writeLadder.directory', {
                      directories: directories
                          .map((d) => t(`writeLadder.directoryWrites.${writesOf(d)}`, { name: connectionLabel(d) }))
                          .join('; '),
                  })}{' '}
            {integrationsLink}
        </InlineNotice>
    );

    const renderDirection = (direction: Direction) => {
        if (!data) return null;
        const state = data.directions[direction];
        const honoured = data.honoured[direction];
        const passesHref = tenantHref(
            direction === 'leaver' ? '/admin/identity-leaver-passes' : '/admin/identity-joiner-passes',
        );
        // Above what the runtime will act on. Settable, and inert.
        const aboveClamp = isAboveClamp(state.mode, honoured.maxMode);

        return (
            <LadderRungCard
                key={direction}
                headingId={`write-ladder-${direction}`}
                title={t(`writeLadder.direction.${direction}`)}
                blurb={t(`writeLadder.blurb.${direction}`)}
                mode={state.mode}
                dryRunSince={state.dryRunSince}
                dryRunMinDays={data.dryRunMinDays}
                dryRunMinPasses={data.dryRunMinPasses}
                passesInWindow={state.passesInWindow}
                nextMode={state.nextMode}
                blockedReason={refusalText(state)}
                // Guarded on `implemented` so the unimplemented case shows
                // exactly ONE message. The notice below already states it, in
                // the operator's language, permanently; and `describeRefusal`
                // returns English prose interpolating the raw wire token, so
                // echoing it would put an untranslated paragraph under a
                // translated notice saying the same thing in different words.
                showBlockedReason={honoured.implemented}
                // `honoured.implemented` used to go unread here: the joiner's
                // widen control sat ENABLED beneath the notice saying the
                // subsystem does not exist. A direction the runtime cannot
                // honour is not widenable whatever `blockedReason` holds.
                widenRefused={!honoured.implemented}
                saving={saving}
                onWiden={(mode) => setPending({ direction, mode })}
                onNarrow={(mode) => void setMode(direction, mode).catch(() => {})}
                notices={
                    <>
                        {!honoured.implemented && (
                            <InlineNotice variant="warning">{t('writeLadder.notImplemented')}</InlineNotice>
                        )}
                        {honoured.implemented && aboveClamp && (
                            <InlineNotice variant="warning">
                                {t('writeLadder.aboveClamp', {
                                    mode: t(`writeLadder.mode.${honoured.maxMode}`),
                                })}
                            </InlineNotice>
                        )}
                        {/* WHAT AUTOMATIC STILL NEEDS (#4874). The policy is one
                            half; the connection is the other, and without it a
                            pass at Automatic writes nothing. Shown from the rung
                            below Automatic up, where it is the next question. */}
                        {honoured.implemented && (state.nextMode === 'AUTOMATIC' || state.mode === 'AUTOMATIC') && (
                            <InlineNotice variant="info" data-testid={`write-ladder-${direction}-automatic-needs`}>
                                {t(`writeLadder.automaticNeeds.${direction}`)}{' '}
                                <Link href={tenantHref('/admin/integrations')} className="font-medium text-content-info hover:underline">
                                    {t('crumb.integrations')}
                                </Link>
                            </InlineNotice>
                        )}
                    </>
                }
            >
                {/* Where each rung's effect is seen. */}
                <p className="text-sm text-content-muted" id={`write-ladder-${direction}-links`}>
                    <Link href={passesHref} className="font-medium text-content-info hover:underline">
                        {t(direction === 'leaver' ? 'leaverPasses.title' : 'joinerPasses.title')}
                    </Link>
                    {' · '}
                    <Link href={tenantHref('/admin/identity-write-journal')} className="font-medium text-content-info hover:underline">
                        {t('identityWriteJournal.title')}
                    </Link>
                </p>
            </LadderRungCard>
        );
    };

    return (
        <div className="space-y-section">
            <BackAffordance />
            <PageBreadcrumbs
                items={[
                    { label: t('crumb.dashboard'), href: tenantHref('/dashboard') },
                    { label: t('crumb.admin'), href: tenantHref('/admin') },
                    { label: t('crumb.integrations'), href: tenantHref('/admin/integrations') },
                    { label: t('writeLadder.breadcrumb') },
                ]}
            />

            <Heading level={1}>{t('writeLadder.title')}</Heading>
            <p className="max-w-3xl text-sm text-content-muted">{t('writeLadder.intro')}</p>

            {saveError && <InlineNotice variant="error">{saveError}</InlineNotice>}

            {error ? (
                <InlineNotice variant="error">{t('writeLadder.loadError')}</InlineNotice>
            ) : isLoading ? (
                <p className="text-sm text-content-muted">{t('writeLadder.loading')}</p>
            ) : (
                <div className="space-y-default">
                    {data?.hrisFeeds && renderHrisFeeds(data.hrisFeeds)}
                    {data?.directories && renderDirectories(data.directories)}
                    {(['leaver', 'joiner'] as const).map(renderDirection)}
                </div>
            )}

            {pending && (
                <ConfirmDialog
                    showModal
                    setShowModal={() => {
                        // Only ever called with `false` here — the dialog is
                        // mounted on `pending`, so dismissing it means dropping
                        // the pending rung. The refusal goes with it: a stale
                        // "must sit in DRY_RUN for 7 days" left on screen after
                        // the operator walked away reads as a fresh verdict on
                        // whatever they do next.
                        setPending(null);
                        setSaveError(null);
                    }}
                    // `warning`, not `danger`. The tone semantics in this repo
                    // reserve `danger` for the IRREVERSIBLE — delete, revoke,
                    // rotate. Widening is reversible by construction: narrowing
                    // is always allowed and sits beside this button. Dressing a
                    // reversible act as an irreversible one spends the strongest
                    // signal the design has on the wrong thing, and leaves
                    // nothing louder for the acts that really cannot be undone.
                    tone="warning"
                    title={t('writeLadder.confirmTitle', {
                        mode: t(`writeLadder.mode.${pending.mode}`),
                    })}
                    description={
                        <>
                            {pending.mode === 'AUTOMATIC'
                                ? t(`writeLadder.confirmBodyAutomatic.${pending.direction}`)
                                : t(`writeLadder.confirmBody.${pending.mode}`)}
                            {saveError && (
                                // A `span.block`, not an InlineNotice: the
                                // primitive renders `description` inside a <p>,
                                // and a div in there is invalid nesting that
                                // React reparents at runtime.
                                <span className="mt-compact block text-content-error">
                                    {saveError}
                                </span>
                            )}
                        </>
                    }
                    confirmLabel={t('writeLadder.widenTo', {
                        mode: t(`writeLadder.mode.${pending.mode}`),
                    })}
                    onConfirm={() => setMode(pending.direction, pending.mode)}
                />
            )}
        </div>
    );
}
