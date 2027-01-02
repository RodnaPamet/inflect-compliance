'use client';

/** Who files with НАП for this company (Inflect Business): each record that has not been ended, what it covers, until when, and what may be done with it. */
import { formatDate } from '@inflect/ui/lib/format-date';
import { Button } from '@/components/ui/button';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import type { SetupAuthority } from '@/lib/erp/setup-ui';
import { useErpT, useMemberName } from '../_shared/use-erp-ui';

const STATE_VARIANT = { REQUESTED: 'warning', ACTIVE: 'success', EXPIRED: 'error', NOT_YET_VALID: 'info', REVOKED: 'neutral' } as const;
export type AuthorityAct = 'activate' | 'check' | 'revoke';

export function AuthorityRows({ authorities, canFile, mainId, onAct }: {
    authorities: readonly SetupAuthority[];
    canFile: boolean;
    /** The one the step's own button confirms; its row does not repeat the button. */
    mainId: string | null;
    onAct: (kind: AuthorityAct, authority: SetupAuthority) => void;
}) {
    const t = useErpT();
    const nameOf = useMemberName(t('erp.setup.formerMember'));
    const button = (kind: AuthorityAct, a: SetupAuthority) => (
        <Button variant="secondary" size="sm" onClick={() => onAct(kind, a)} aria-label={t(`erp.setup.authority.${kind}Of`, { who: a.representativeRef })} id={`erp-setup-nap-${kind}-${a.id}`}>
            {t(`erp.setup.authority.${kind}`)}
        </Button>
    );
    return (
        <ul className="space-y-compact" aria-label={t('erp.setup.authority.rows')} id="erp-setup-nap-rows">
            {authorities.map((a) => {
                const requested = a.state === 'REQUESTED';
                return (
                    <ShadedRow as="li" key={a.id} padding="none" className="space-y-compact p-default" data-testid="erp-setup-nap-row">
                        <div className="flex flex-wrap items-center justify-between gap-compact">
                            <p className="min-w-0 break-words text-sm font-medium text-content-emphasis">{a.representativeRef}</p>
                            <StatusBadge variant={STATE_VARIANT[a.state]}>{t(`erp.setup.napState.${a.state}`)}</StatusBadge>
                        </div>
                        <p className="text-sm text-content-default">{a.services.map((s) => t(`erp.setup.napService.${s}`)).join(', ')}</p>
                        <p className="text-sm text-content-muted">{t('erp.setup.authority.span', { from: formatDate(a.validFrom), to: formatDate(a.validTo) })}</p>
                        <p className="text-sm text-content-muted">
                            {t('erp.setup.authority.signsWith', { kind: a.credentialKind ? t(`erp.setup.napCredential.${a.credentialKind}`) : t('erp.setup.napCredential.unknown') })}
                        </p>
                        {requested && (
                            <p className="text-sm text-content-muted">
                                {a.canActivate ? t('erp.setup.authority.askedBy', { name: nameOf(a.requestedByUserId) ?? '—' }) : t('erp.setup.authority.askedByYou')}
                            </p>
                        )}
                        {a.lastCheckedAt && a.lastCheckOutcome && (
                            <p className="text-sm text-content-muted">
                                {t('erp.setup.authority.lastCheck', { date: formatDate(a.lastCheckedAt), outcome: t(`erp.setup.napOutcome.${a.lastCheckOutcome}`) })}
                            </p>
                        )}
                        {canFile && (
                            <div className="flex flex-wrap items-center gap-compact">
                                {requested && a.canActivate && a.id !== mainId && button('activate', a)}
                                {a.state === 'ACTIVE' && button('check', a)}
                                {button('revoke', a)}
                            </div>
                        )}
                    </ShadedRow>
                );
            })}
        </ul>
    );
}
