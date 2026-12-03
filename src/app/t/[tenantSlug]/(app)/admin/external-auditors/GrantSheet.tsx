'use client';

/**
 * One External auditor's grant (#6044, auditor step 15b): what it shares,
 * a change to it, and its revocation.
 *
 * Revoking stamps the grant and nothing else (owner decision 2026-12-03): the
 * membership stays, its pages say nothing is shared, and the grant cannot be
 * restored. Access comes back only by removing the member and inviting again,
 * which the confirmation says before anyone confirms.
 */
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { formatDate } from '@inflect/ui/lib/format-date';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Sheet } from '@/components/ui/sheet';
import type { ExternalAuditorRow } from '@/app-layer/usecases/external-auditors';

import { GrantFields, type LiveCycle } from './GrantFields';
import { formFromGrant, grantBody, grantFormProblem } from './grant-form';
import { refusalOf } from './refusal';

/** A grant in these states can no longer be changed (the server refuses). */
export const UNCHANGEABLE_STATES: ReadonlySet<ExternalAuditorRow['state']> = new Set(['REVOKED', 'CLOSED']);

export function auditorLabel(row: Pick<ExternalAuditorRow, 'name' | 'email' | 'grantId'>): string {
    return row.name ?? row.email ?? row.grantId;
}

export function GrantSheet({
    tenantSlug,
    row,
    cycles,
    now,
    onClose,
    onChanged,
}: {
    tenantSlug: string;
    row: ExternalAuditorRow | null;
    cycles: LiveCycle[];
    /** The client's clock, read after hydration (`useHydratedNow`); null until then. */
    now: Date | null;
    onClose: () => void;
    /** The grant changed or was revoked; the list should be read again. */
    onChanged: (what: 'updated' | 'revoked') => void;
}) {
    const t = useTranslations('admin');
    const tAreas = useTranslations('externalAudit');
    const liveIds = useMemo(() => new Set(cycles.map((c) => c.id)), [cycles]);
    const [grant, setGrant] = useState(() => (row ? formFromGrant(row, liveIds) : null));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [confirming, setConfirming] = useState(false);

    const changeable = row !== null && !UNCHANGEABLE_STATES.has(row.state);
    const problem = grant && now ? grantFormProblem(grant, now) : null;

    async function save() {
        if (!row || !grant || !now || problem) return;
        setSaving(true);
        setError(null);
        try {
            const res = await fetch(`/api/t/${tenantSlug}/admin/external-auditors/${encodeURIComponent(row.grantId)}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(grantBody(grant)),
            });
            if (!res.ok) {
                setError(await refusalOf(res, t('externalAuditors.sheet.failed')));
                return;
            }
            onChanged('updated');
        } catch {
            setError(t('externalAuditors.sheet.failed'));
        } finally {
            setSaving(false);
        }
    }

    async function revoke() {
        if (!row) return;
        const res = await fetch(`/api/t/${tenantSlug}/admin/external-auditors/${encodeURIComponent(row.grantId)}/revoke`, {
            method: 'POST',
        });
        if (!res.ok) {
            setError(await refusalOf(res, t('externalAuditors.revoke.failed')));
            return;
        }
        onChanged('revoked');
    }

    const fact = (label: string, value: string | null, testId?: string) => (
        <div className="flex flex-wrap justify-between gap-x-default">
            <dt className="text-content-muted">{label}</dt>
            <dd className="text-right" data-testid={testId}>{value ?? '—'}</dd>
        </div>
    );

    const shared = row
        ? row.areas
              .filter((a) => a.canView)
              .map((a) => (a.canDownload ? t('externalAuditors.areaWithDownload', { area: tAreas(`areas.${a.area}`) }) : tAreas(`areas.${a.area}`)))
              .join(', ')
        : '';

    return (
        <>
            <Sheet open={row !== null} onOpenChange={(v) => { if (!v && !saving) onClose(); }} size="md" title={row ? auditorLabel(row) : t('externalAuditors.title')}>
                {row && (
                    <>
                        <Sheet.Header title={auditorLabel(row)} />
                        <Sheet.Body>
                            <div className="space-y-section" data-testid="external-auditor-sheet">
                                <dl className="space-y-tight text-sm">
                                    {fact(t('externalAuditors.col.email'), row.email)}
                                    {fact(t('externalAuditors.col.state'), t(`externalAuditors.state.${row.state}`), 'external-auditor-sheet-state')}
                                    {fact(t('externalAuditors.col.areas'), shared || null)}
                                    {fact(
                                        t('externalAuditors.col.scope'),
                                        row.scopeMode === 'CYCLES'
                                            ? row.cycles.map((c) => c.name).join(', ') || t('externalAuditors.scope.CYCLES')
                                            : t('externalAuditors.scope.WORKSPACE'),
                                    )}
                                    {fact(t('externalAuditors.col.expires'), formatDate(row.expiresAt))}
                                    {row.revokedAt && fact(t('externalAuditors.sheet.revokedAt'), formatDate(row.revokedAt))}
                                </dl>

                                {row.state === 'REVOKED' && (
                                    <InlineNotice variant="info">{t('externalAuditors.sheet.revokedNotice')}</InlineNotice>
                                )}
                                {row.state === 'CLOSED' && (
                                    <InlineNotice variant="info">{t('externalAuditors.sheet.closedNotice')}</InlineNotice>
                                )}

                                {error && (
                                    <InlineNotice variant="error" icon={null}>
                                        <span data-testid="external-auditor-sheet-error">{error}</span>
                                    </InlineNotice>
                                )}

                                {changeable && grant && now && (
                                    <div className="space-y-default">
                                        <GrantFields idPrefix="external-auditor-edit" value={grant} onChange={setGrant} cycles={cycles} now={now} />
                                        {problem && problem !== 'NO_EXPIRY' && (
                                            <p className="text-sm text-content-muted">{t(`externalAuditors.problem.${problem}`)}</p>
                                        )}
                                        <div className="flex flex-wrap gap-tight">
                                            <Button
                                                variant="secondary"
                                                size="sm"
                                                onClick={() => void save()}
                                                disabled={saving || problem !== null}
                                                loading={saving}
                                                id="external-auditor-save"
                                            >
                                                {t('externalAuditors.sheet.save')}
                                            </Button>
                                            <Button variant="secondary" size="sm" onClick={() => setConfirming(true)} disabled={saving} id="external-auditor-revoke">
                                                {t('externalAuditors.revoke.button')}
                                            </Button>
                                        </div>
                                    </div>
                                )}
                            </div>
                        </Sheet.Body>
                    </>
                )}
            </Sheet>
            {row && (
                <ConfirmDialog
                    showModal={confirming}
                    setShowModal={setConfirming}
                    tone="danger"
                    title={t('externalAuditors.revoke.title', { name: auditorLabel(row) })}
                    description={
                        row.userId ? t('externalAuditors.revoke.descriptionMember') : t('externalAuditors.revoke.descriptionInvite')
                    }
                    confirmLabel={t('externalAuditors.revoke.confirm')}
                    onConfirm={revoke}
                />
            )}
        </>
    );
}
