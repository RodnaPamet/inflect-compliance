'use client';

/* TODO(swr-migration): this file has fetch-on-mount + setState
 * patterns flagged by react-hooks/set-state-in-effect. Each call site
 * carries an inline disable directive; collectively they should
 * migrate to useTenantSWR (Epic 69 shape) so the rule can lift. */

/**
 * Risk-matrix admin editor — Epic 44.5
 *
 * Lets a tenant admin edit:
 *   - dimensions (likelihood × impact, each 2..10)
 *   - axis titles (free text, max 64)
 *   - per-level labels (one input per row/column)
 *   - severity bands (name + min..max + colour)
 *
 * Live preview on the right uses the new `<RiskMatrix>` engine with
 * one example risk per cell so colour bands + axis labels are
 * immediately visible. Save POSTs the FULL effective config
 * (not a patch) so the merge result the user sees in preview is
 * exactly what lands in the DB.
 *
 * Validation runs in two passes:
 *   - client-side `bandCoverageIssues` + `levelLabelIssues` (fast inline
 *     feedback, each issue a code the page words in the reader's language,
 *     #4823)
 *   - server-side same Zod + cross-field via `updateRiskMatrixConfig`
 *     (defence-in-depth — same rules either way)
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useToast } from '@inflect/ui/components/ui/hooks/use-toast';

import { Button } from '@/components/ui/button';
import { Plus } from '@inflect/ui/components/ui/icons/glyphs';
import { NumberStepper } from '@/components/ui/number-stepper';
import { RiskMatrix } from '@/components/risks/RiskMatrix';
import { DEFAULT_RISK_MATRIX_CONFIG } from '@/lib/risk-matrix/defaults';
import { localizeRiskMatrixConfig } from '@/lib/risk-matrix/localize';
import {
    bandCoverageIssues,
    levelLabelIssues,
    type RiskMatrixIssue,
} from '@/lib/risk-matrix/schema';
import { risksOutsideGrid, type RiskLevelsInUse } from '@/lib/risk-matrix/levels-in-use';
import type {
    RiskMatrixBand,
    RiskMatrixConfigShape,
} from '@/lib/risk-matrix/types';
import { Heading } from '@/components/ui/typography';
import { Card } from '@/components/ui/card';
import { PageBreadcrumbs } from '@/components/layout/PageBreadcrumbs';
import { BackAffordance } from '@/components/nav/BackAffordance';
import { apiErrorMessage } from '@/lib/api-error';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { SettingRow } from '@/components/layout/SettingRow';

interface RiskMatrixAdminClientProps {
    tenantSlug: string;
    initialConfig: RiskMatrixConfigShape;
    /** The highest levels the workspace's risks use, to warn before a smaller grid is saved. */
    levelsInUse?: readonly RiskLevelsInUse[];
}

const NO_LEVELS: readonly RiskLevelsInUse[] = [];

// ─── Helpers ────────────────────────────────────────────────────────

function cloneConfig(c: RiskMatrixConfigShape): RiskMatrixConfigShape {
    return {
        likelihoodLevels: c.likelihoodLevels,
        impactLevels: c.impactLevels,
        axisLikelihoodLabel: c.axisLikelihoodLabel,
        axisImpactLabel: c.axisImpactLabel,
        levelLabels: {
            likelihood: [...c.levelLabels.likelihood],
            impact: [...c.levelLabels.impact],
        },
        bands: c.bands.map((b) => ({ ...b })),
    };
}

/**
 * Resize a label array to the new dimension. Preserves existing
 * labels at low indices, fills new tail entries with the numeric
 * fallback ("6", "7", …) and drops trailing entries when shrinking.
 */
function resizeLabels(prev: string[], next: number): string[] {
    if (prev.length === next) return prev;
    if (prev.length > next) return prev.slice(0, next);
    const out = [...prev];
    for (let i = prev.length; i < next; i += 1) {
        out.push(String(i + 1));
    }
    return out;
}

// ─── Component ──────────────────────────────────────────────────────

export function RiskMatrixAdminClient({
    tenantSlug,
    initialConfig,
    levelsInUse = NO_LEVELS,
}: RiskMatrixAdminClientProps) {
    const [config, setConfig] = useState<RiskMatrixConfigShape>(() =>
        cloneConfig(initialConfig),
    );
    const [saving, setSaving] = useState(false);
    const [serverError, setServerError] = useState<string | null>(null);
    const t = useTranslations('admin');
    const tDefaults = useTranslations('riskMatrixDefaults');
    const toast = useToast();

    // Synthetic preview cells — every (L, I) carries one risk so the
    // band colours light up across the whole matrix without needing
    // real data.
    const previewCells = useMemo(() => {
        const cells: { likelihood: number; impact: number; count: number }[] = [];
        for (let l = 1; l <= config.likelihoodLevels; l += 1) {
            for (let i = 1; i <= config.impactLevels; i += 1) {
                cells.push({ likelihood: l, impact: i, count: 1 });
            }
        }
        return cells;
    }, [config.likelihoodLevels, config.impactLevels]);

    // The preview is a DISPLAY of the draft, so the product's default words
    // ("Low", "Rare", "Likelihood") read in the viewer's language there, as
    // they do on every other matrix. The editor's fields keep the stored
    // values: those are what a save writes, and a name the tenant typed is
    // shown as typed in both places.
    const previewConfig = useMemo(
        () => localizeRiskMatrixConfig(config, (key) => tDefaults(key)),
        [config, tDefaults],
    );

    // ── Live validation ────────────────────────────────────────────
    const validationIssues = useMemo<RiskMatrixIssue[]>(
        () => [
            ...levelLabelIssues({
                levelLabels: config.levelLabels,
                likelihoodLevels: config.likelihoodLevels,
                impactLevels: config.impactLevels,
            }),
            ...bandCoverageIssues(config.bands, config.likelihoodLevels * config.impactLevels),
        ],
        [config],
    );
    // Each issue is a code with its numbers; the page words it (#4823). The
    // server's English sentence for the same issue is only the API's message.
    const issueText = (issue: RiskMatrixIssue): string => {
        switch (issue.code) {
            case 'noBands':
                return t('riskMatrix.issue.missingBands');
            case 'firstBandStart':
                return t('riskMatrix.issue.firstBandStart', { got: issue.got });
            case 'bandReversed':
                return t('riskMatrix.issue.bandReversed', { band: issue.band, min: issue.min, max: issue.max });
            case 'bandGapOverlap':
                return issue.toMin > issue.fromMax + 1
                    ? t('riskMatrix.issue.bandGap', { from: issue.from, to: issue.to, start: issue.fromMax + 1, end: issue.toMin - 1 })
                    : t('riskMatrix.issue.bandOverlap', { from: issue.from, to: issue.to });
            case 'lastBandEnd':
                return t('riskMatrix.issue.lastBandEnd', { got: issue.got, expected: issue.expected });
            case 'likelihoodLabelCount':
                return t('riskMatrix.issue.likelihoodLabelCount', { got: issue.got, expected: issue.expected });
            case 'impactLabelCount':
                return t('riskMatrix.issue.impactLabelCount', { got: issue.got, expected: issue.expected });
        }
    };

    // Risks keep the levels they were assessed with, so a smaller grid leaves
    // any risk above its edge with no cell on the heat map (#4823).
    const outsideCount = risksOutsideGrid(levelsInUse, config.likelihoodLevels, config.impactLevels);

    // ── Handlers ───────────────────────────────────────────────────
    const setLikelihoodLevels = (n: number) => {
        setConfig((p) => ({
            ...p,
            likelihoodLevels: n,
            levelLabels: {
                ...p.levelLabels,
                likelihood: resizeLabels(p.levelLabels.likelihood, n),
            },
        }));
    };
    const setImpactLevels = (n: number) => {
        setConfig((p) => ({
            ...p,
            impactLevels: n,
            levelLabels: {
                ...p.levelLabels,
                impact: resizeLabels(p.levelLabels.impact, n),
            },
        }));
    };

    const setLikelihoodLabel = (idx: number, value: string) =>
        setConfig((p) => ({
            ...p,
            levelLabels: {
                ...p.levelLabels,
                likelihood: p.levelLabels.likelihood.map((v, i) =>
                    i === idx ? value : v,
                ),
            },
        }));
    const setImpactLabel = (idx: number, value: string) =>
        setConfig((p) => ({
            ...p,
            levelLabels: {
                ...p.levelLabels,
                impact: p.levelLabels.impact.map((v, i) =>
                    i === idx ? value : v,
                ),
            },
        }));

    const updateBand = (idx: number, patch: Partial<RiskMatrixBand>) =>
        setConfig((p) => ({
            ...p,
            bands: p.bands.map((b, i) => (i === idx ? { ...b, ...patch } : b)),
        }));
    const addBand = () => {
        setConfig((p) => {
            const last = p.bands[p.bands.length - 1];
            const max = p.likelihoodLevels * p.impactLevels;
            const start = (last?.maxScore ?? 0) + 1;
            if (start > max) {
                toast.error(t('riskMatrix.toastNoRange'));
                return p;
            }
            return {
                ...p,
                bands: [
                    ...p.bands,
                    {
                        name: t('riskMatrix.bandNameDefault', { n: p.bands.length + 1 }),
                        minScore: start,
                        maxScore: max,
                        color: '#6b7280',
                    },
                ],
            };
        });
    };
    const removeBand = (idx: number) =>
        setConfig((p) => ({
            ...p,
            bands: p.bands.filter((_, i) => i !== idx),
        }));

    const restoreDefaults = () => {
        setConfig(cloneConfig(DEFAULT_RISK_MATRIX_CONFIG));
        setServerError(null);
    };

    const save = useCallback(async () => {
        if (validationIssues.length > 0) {
            toast.error(t('riskMatrix.toastFixValidation'));
            return;
        }
        setSaving(true);
        setServerError(null);
        try {
            const res = await fetch(
                `/api/t/${tenantSlug}/admin/risk-matrix-config`,
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        likelihoodLevels: config.likelihoodLevels,
                        impactLevels: config.impactLevels,
                        axisLikelihoodLabel: config.axisLikelihoodLabel,
                        axisImpactLabel: config.axisImpactLabel,
                        levelLabels: config.levelLabels,
                        bands: config.bands,
                    }),
                },
            );
            if (!res.ok) {
                // A refusal says why; a server fault says only that the save
                // failed, never its HTTP status (#4823).
                const body: unknown = res.status >= 500 ? null : await res.json().catch(() => null);
                throw new Error(apiErrorMessage(body, t('riskMatrix.saveFailedGeneric')));
            }
            const next = (await res.json()) as RiskMatrixConfigShape;
            setConfig(cloneConfig(next));
            toast.success(t('riskMatrix.toastSaved'));
        } catch (err) {
            const msg = err instanceof Error ? err.message : t('riskMatrix.saveFailedGeneric');
            setServerError(msg);
            toast.error(msg);
        } finally {
            setSaving(false);
        }
    }, [tenantSlug, config, validationIssues.length, t, toast]);

    // Re-sync if the prop ever changes (server-driven refresh).
    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setConfig(cloneConfig(initialConfig));
    }, [initialConfig]);

    const totalCells = config.likelihoodLevels * config.impactLevels;

    return (
        <div
            id="risk-matrix-admin"
            data-testid="risk-matrix-admin"
            className="animate-fadeIn space-y-section p-6"
        >
            <BackAffordance />
            {/* A title-plus-controls row: below `sm` the two buttons sit under
                the description and wrap, where a row that never wrapped pushed
                Save off the screen (#5874). From `sm` it wraps as it always
                did: the text keeps its own width (`flex-initial`), so the long
                description takes the line and the buttons go under it. */}
            <SettingRow
                as="header"
                align="end"
                gap="compact"
                className="sm:flex-wrap"
                textSpacing="micro"
                textClassName="sm:flex-initial"
                descriptionClassName="max-w-none"
                title={<>
                    <PageBreadcrumbs
                        items={[
                            { label: t('crumb.dashboard'), href: `/t/${tenantSlug}/dashboard` },
                            { label: t('crumb.admin'), href: `/t/${tenantSlug}/admin` },
                            { label: t('riskMatrix.crumb') },
                        ]}
                        className="mb-1"
                    />
                    <Heading level={1}>
                        {t('riskMatrix.title')}
                    </Heading>
                </>}
                description={t('riskMatrix.description')}
                control={<>
                    <Button
                        variant="secondary"
                        size="sm"
                        type="button"
                        id="risk-matrix-restore-defaults"
                        onClick={restoreDefaults}
                        disabled={saving}
                    >
                        {t('riskMatrix.restoreDefaults')}
                    </Button>
                    <Button
                        variant="primary"
                        size="sm"
                        type="button"
                        id="risk-matrix-save-btn"
                        onClick={save}
                        disabled={saving || validationIssues.length > 0}
                        loading={saving}
                    >
                        {saving ? t('riskMatrix.saving') : t('riskMatrix.saveChanges')}
                    </Button>
                </>}
            />

            {(validationIssues.length > 0 || serverError) && (
                <div
                    role="alert"
                    className="rounded-lg border border-border-error bg-bg-error p-3 text-sm text-content-error"
                    data-testid="risk-matrix-admin-error"
                >
                    {serverError && (
                        <p className="font-medium">{serverError}</p>
                    )}
                    {validationIssues.length > 0 && (
                        <ul className="list-inside list-disc">
                            {validationIssues.map((issue, i) => (
                                <li key={i}>{issueText(issue)}</li>
                            ))}
                        </ul>
                    )}
                </div>
            )}

            {outsideCount > 0 && (
                <div id="risk-matrix-outside-warning">
                    <InlineNotice variant="warning">
                        {t('riskMatrix.risksOutsideGrid', { count: outsideCount })}
                    </InlineNotice>
                </div>
            )}

            <div className="grid grid-cols-1 gap-section lg:grid-cols-2">
                {/* ── Editor ─────────────────────────────────────── */}
                <section className="space-y-section animate-fadeIn">
                    {/* Dimensions */}
                    <Card className="space-y-default">
                        <Heading level={3}>
                            {t('riskMatrix.dimensions')}
                        </Heading>
                        <div className="grid grid-cols-1 gap-default sm:grid-cols-2">
                            <label className="block" htmlFor="rm-likelihood-levels">
                                <span className="mb-1 block text-xs text-content-muted">
                                    {t('riskMatrix.likelihoodLevels')}
                                </span>
                                <NumberStepper
                                    id="rm-likelihood-levels"
                                    ariaLabel={t('riskMatrix.likelihoodLevels')}
                                    value={config.likelihoodLevels}
                                    min={2}
                                    max={10}
                                    onChange={setLikelihoodLevels}
                                />
                            </label>
                            <label className="block" htmlFor="rm-impact-levels">
                                <span className="mb-1 block text-xs text-content-muted">
                                    {t('riskMatrix.impactLevels')}
                                </span>
                                <NumberStepper
                                    id="rm-impact-levels"
                                    ariaLabel={t('riskMatrix.impactLevels')}
                                    value={config.impactLevels}
                                    min={2}
                                    max={10}
                                    onChange={setImpactLevels}
                                />
                            </label>
                        </div>
                        <p className="text-xs text-content-subtle">
                            {t('riskMatrix.totalCells', { count: totalCells })}
                        </p>
                    </Card>

                    {/* Axis titles */}
                    <Card className="space-y-default">
                        <Heading level={3}>
                            {t('riskMatrix.axisTitles')}
                        </Heading>
                        <div className="grid grid-cols-1 gap-default sm:grid-cols-2">
                            <label className="block">
                                <span className="mb-1 block text-xs text-content-muted">
                                    {t('riskMatrix.likelihoodAxisTitle')}
                                </span>
                                <input
                                    id="rm-axis-likelihood"
                                    type="text"
                                    className="input w-full"
                                    maxLength={64}
                                    value={config.axisLikelihoodLabel}
                                    onChange={(e) =>
                                        setConfig((p) => ({
                                            ...p,
                                            axisLikelihoodLabel: e.target.value,
                                        }))
                                    }
                                />
                            </label>
                            <label className="block">
                                <span className="mb-1 block text-xs text-content-muted">
                                    {t('riskMatrix.impactAxisTitle')}
                                </span>
                                <input
                                    id="rm-axis-impact"
                                    type="text"
                                    className="input w-full"
                                    maxLength={64}
                                    value={config.axisImpactLabel}
                                    onChange={(e) =>
                                        setConfig((p) => ({
                                            ...p,
                                            axisImpactLabel: e.target.value,
                                        }))
                                    }
                                />
                            </label>
                        </div>
                    </Card>

                    {/* Per-level labels */}
                    <Card className="space-y-default">
                        <Heading level={3}>
                            {t('riskMatrix.perLevelLabels')}
                        </Heading>
                        <div className="grid grid-cols-1 gap-default sm:grid-cols-2">
                            <div>
                                <p className="mb-2 text-xs text-content-muted">
                                    {t('riskMatrix.likelihood')}
                                </p>
                                <div className="space-y-tight">
                                    {config.levelLabels.likelihood.map(
                                        (label, idx) => (
                                            <input
                                                key={`l-${idx}`}
                                                type="text"
                                                className="input w-full text-sm"
                                                maxLength={64}
                                                value={label}
                                                onChange={(e) =>
                                                    setLikelihoodLabel(
                                                        idx,
                                                        e.target.value,
                                                    )
                                                }
                                                aria-label={t('riskMatrix.levelNameAria', { axis: t('riskMatrix.likelihood'), level: idx + 1 })}
                                                data-testid={`rm-label-likelihood-${idx}`}
                                            />
                                        ),
                                    )}
                                </div>
                            </div>
                            <div>
                                <p className="mb-2 text-xs text-content-muted">
                                    {t('riskMatrix.impact')}
                                </p>
                                <div className="space-y-tight">
                                    {config.levelLabels.impact.map(
                                        (label, idx) => (
                                            <input
                                                key={`i-${idx}`}
                                                type="text"
                                                className="input w-full text-sm"
                                                maxLength={64}
                                                value={label}
                                                onChange={(e) =>
                                                    setImpactLabel(
                                                        idx,
                                                        e.target.value,
                                                    )
                                                }
                                                aria-label={t('riskMatrix.levelNameAria', { axis: t('riskMatrix.impact'), level: idx + 1 })}
                                                data-testid={`rm-label-impact-${idx}`}
                                            />
                                        ),
                                    )}
                                </div>
                            </div>
                        </div>
                    </Card>

                    {/* Bands */}
                    <Card className="space-y-compact">
                        <div className="flex items-center justify-between">
                            <Heading level={3}>
                                {t('riskMatrix.severityBands')}
                            </Heading>
                            <Button
                                variant="primary"
                                icon={<Plus />}
                                type="button"
                                id="rm-add-band-btn"
                                onClick={addBand}
                            >
                                {t('riskMatrix.band')}
                            </Button>
                        </div>
                        <p className="text-xs text-content-subtle">
                            {t('riskMatrix.bandsCoverHint', { count: totalCells })}
                        </p>
                        <ul className="space-y-tight">
                            {config.bands.map((band, idx) => (
                                <ShadedRow as="li" padding="sm"
                                    key={`band-${idx}`}
                                    // Below `sm` a band takes three lines (name; low,
                                    // high and colour; remove): on one twelve-column
                                    // line a phone cut the name to four letters and
                                    // the scores to one digit.
                                    className="grid grid-cols-6 items-center gap-tight sm:grid-cols-12"
                                    data-testid={`rm-band-row-${idx}`}
                                >
                                    <input
                                        type="text"
                                        className="input col-span-6 text-sm sm:col-span-4"
                                        value={band.name}
                                        onChange={(e) =>
                                            updateBand(idx, {
                                                name: e.target.value,
                                            })
                                        }
                                        aria-label={t('riskMatrix.bandNameAria', { n: idx + 1 })}
                                        data-testid={`rm-band-name-${idx}`}
                                    />
                                    <input
                                        type="number"
                                        className="input col-span-2 text-sm tabular-nums"
                                        value={band.minScore}
                                        min={1}
                                        max={totalCells}
                                        onChange={(e) =>
                                            updateBand(idx, {
                                                minScore: Number(e.target.value),
                                            })
                                        }
                                        aria-label={t('riskMatrix.bandMinAria', { n: idx + 1 })}
                                        data-testid={`rm-band-min-${idx}`}
                                    />
                                    <input
                                        type="number"
                                        className="input col-span-2 text-sm tabular-nums"
                                        value={band.maxScore}
                                        min={1}
                                        max={totalCells}
                                        onChange={(e) =>
                                            updateBand(idx, {
                                                maxScore: Number(e.target.value),
                                            })
                                        }
                                        aria-label={t('riskMatrix.bandMaxAria', { n: idx + 1 })}
                                        data-testid={`rm-band-max-${idx}`}
                                    />
                                    <input
                                        type="color"
                                        className="col-span-2 h-9 w-full cursor-pointer rounded border border-border-default bg-transparent"
                                        value={
                                            // <input type="color"> only
                                            // accepts 6-digit hex.
                                            band.color.length === 7
                                                ? band.color
                                                : '#888888'
                                        }
                                        onChange={(e) =>
                                            updateBand(idx, {
                                                color: e.target.value,
                                            })
                                        }
                                        aria-label={t('riskMatrix.bandColorAria', { n: idx + 1 })}
                                        data-testid={`rm-band-color-${idx}`}
                                    />
                                    <Button
                                        variant="secondary"
                                        size="sm"
                                        type="button"
                                        className="col-span-6 justify-self-start sm:col-span-2 sm:justify-self-stretch"
                                        onClick={() => removeBand(idx)}
                                        aria-label={t('riskMatrix.removeBandAria', { n: idx + 1 })}
                                        data-testid={`rm-band-remove-${idx}`}
                                        disabled={config.bands.length <= 1}
                                    >
                                        {t('riskMatrix.remove')}
                                    </Button>
                                </ShadedRow>
                            ))}
                        </ul>
                    </Card>
                </section>

                {/* ── Live preview ───────────────────────────────── */}
                <aside className="space-y-tight">
                    <Heading level={3}>
                        {t('riskMatrix.preview')}
                    </Heading>
                    <p className="text-xs text-content-muted">
                        {t('riskMatrix.previewHint')}
                    </p>
                    <RiskMatrix
                        config={previewConfig}
                        cells={previewCells}
                        title={t('riskMatrix.preview')}
                        showSwapToggle={false}
                        data-testid="risk-matrix-admin-preview"
                    />
                </aside>
            </div>
        </div>
    );
}
