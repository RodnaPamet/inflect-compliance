'use client';

import { useTranslations } from 'next-intl';

import { Card } from '@/components/ui/card';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge, type StatusBadgeVariant } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';

/**
 * The committed Inspect record for the engine this workspace runs (Inspect
 * Phase 2.1; owner decisions 2026-12-18), as the coverage route serves it.
 *
 * It cites a COMMITTED record, never a live run: the file, its SHA-256 and the
 * task set it answers, so a reader can find the exact bytes in the repository.
 * On an engine Inspect does not evaluate (the static engine calls no model;
 * Managed Agents has no arm yet) it says so, rather than citing another
 * engine's record. The wire `state` is matched exhaustively; an unrecognised
 * one renders as unreadable, never as evaluated.
 */
export type InspectCitationWire =
    | {
          state: 'CITED';
          engineDriver: string;
          file: string;
          sha256: string;
          ranAt: string;
          taskSetHash: string;
          model: { provider: string; revision: string };
          criteria: Array<{ criterion: string; verdict: string }>;
      }
    | { state: 'NO_PASSING_RECORD' | 'ENGINE_NOT_EVALUATED' | 'UNREADABLE'; engineDriver: string };

const VERDICT_VARIANT: Record<string, StatusBadgeVariant> = {
    PASS: 'success',
    FAIL: 'error',
    NOT_EVIDENCED: 'warning',
    NOT_MAPPED: 'neutral',
};

const KNOWN_ENGINES = ['static', 'flue', 'tool-runner', 'managed-agents'] as const;

/** `sha256:0d41…` → `0d415629…` — enough to find the set, not a wall of hex. */
function shortHash(hash: string): string {
    return hash.replace(/^sha256:/, '').slice(0, 12);
}

export function InspectEvidenceCard({ citation }: { citation: InspectCitationWire | undefined }) {
    // The `admin` namespace with full key paths, as the Coverage tab reads it.
    const tAdmin = useTranslations('admin');
    const t = (key: string, params?: Record<string, string>) => tAdmin(`agentDetail.coverage.inspect.${key}` as 'agentDetail.coverage.inspect.title', params);
    // An older response carries no citation; say nothing rather than guess.
    if (!citation) return null;

    const engine = (KNOWN_ENGINES as readonly string[]).includes(citation.engineDriver)
        ? t(`engine.${citation.engineDriver}`)
        : citation.engineDriver;

    return (
        <Card density="compact" data-testid="agent-coverage-inspect">
            <div className="space-y-default">
                <div className="space-y-tight">
                    <Heading level={3}>
                        {t('title')}
                    </Heading>
                    <p className="text-sm text-content-muted">{t('description', { engine })}</p>
                </div>

                {citation.state === 'CITED' ? (
                    <>
                        <dl className="grid grid-cols-1 gap-tight text-sm sm:grid-cols-2" data-testid="agent-coverage-inspect-record">
                            <div>
                                <dt className="text-xs uppercase tracking-wide text-content-subtle">{t('record')}</dt>
                                <dd className="break-all font-mono text-xs">{citation.file}</dd>
                            </div>
                            <div>
                                <dt className="text-xs uppercase tracking-wide text-content-subtle">{t('sha256')}</dt>
                                <dd className="break-all font-mono text-xs">{citation.sha256}</dd>
                            </div>
                            <div>
                                <dt className="text-xs uppercase tracking-wide text-content-subtle">{t('taskSet')}</dt>
                                <dd className="font-mono text-xs">{shortHash(citation.taskSetHash)}</dd>
                            </div>
                            <div>
                                <dt className="text-xs uppercase tracking-wide text-content-subtle">{t('ranAt')}</dt>
                                <dd>{formatDateTime(citation.ranAt)}</dd>
                            </div>
                            <div>
                                <dt className="text-xs uppercase tracking-wide text-content-subtle">{t('model')}</dt>
                                <dd className="font-mono text-xs">{citation.model.revision}</dd>
                            </div>
                        </dl>
                        <ul className="space-y-tight" data-testid="agent-coverage-inspect-criteria">
                            {citation.criteria.map((c) => (
                                <li key={c.criterion} className="flex flex-wrap items-center justify-between gap-tight text-sm">
                                    <span className="font-mono text-xs">{c.criterion}</span>
                                    <StatusBadge variant={VERDICT_VARIANT[c.verdict] ?? 'neutral'}>
                                        {c.verdict in VERDICT_VARIANT ? t(`verdict.${c.verdict}`) : c.verdict}
                                    </StatusBadge>
                                </li>
                            ))}
                        </ul>
                        <p className="text-xs text-content-subtle">{t('committedNote')}</p>
                    </>
                ) : (
                    <InlineNotice variant="info" data-testid="agent-coverage-inspect-none">
                        <p>
                            {citation.state === 'ENGINE_NOT_EVALUATED'
                                ? t('engineNotEvaluated', { engine })
                                : citation.state === 'NO_PASSING_RECORD'
                                  ? t('passingRecordMissing', { engine })
                                  : t('unreadable')}
                        </p>
                    </InlineNotice>
                )}
            </div>
        </Card>
    );
}
