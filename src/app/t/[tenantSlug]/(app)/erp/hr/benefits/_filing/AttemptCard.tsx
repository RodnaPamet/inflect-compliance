'use client';

/** One filing: where it stands, what the portal said, and what comes next. */
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import type { AttemptView } from '@/app-layer/usecases/erp/hr/declarations/attempt-support';
import { ATTEMPT_STATUS_VARIANT, attemptActs, benefitPath } from '@/lib/erp/benefits/benefits-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { Facts } from '../../Facts';
import { useHrT } from '../../use-hr-ui';
import type { FilingAct } from './AttemptsPanel';

export function AttemptCard({ attempt: a, files, dispatchActive, onAct }: { attempt: AttemptView; files: boolean; dispatchActive: boolean; onAct: (act: FilingAct) => void }) {
    const t = useHrT();
    const apiUrl = useTenantApiUrl();
    const acts = attemptActs(a.status).filter((act) => act !== 'NOT_SENT' || a.notSentCodes.length > 0);
    return (
        <div className="space-y-compact py-3 first:pt-0 last:pb-0" data-attempt={a.attemptNo}>
            <div className="flex flex-wrap items-center gap-tight text-sm">
                <span className="font-medium text-content-default">{t('erp.benefits.filing.attempt', { number: a.attemptNo })}</span>
                <StatusBadge variant={ATTEMPT_STATUS_VARIANT[a.status]} size="sm">
                    {t(`erp.benefits.filing.status.${a.status}`)}
                </StatusBadge>
            </div>
            {a.status === 'UNKNOWN' ? (
                <InlineNotice variant="warning" id={`erp-benefit-attempt-unknown-${a.attemptNo}`} title={t('erp.benefits.filing.unknownTitle')}>
                    {t('erp.benefits.filing.says.UNKNOWN')}
                </InlineNotice>
            ) : (
                <p className="text-sm text-content-muted">{t(`erp.benefits.filing.says.${a.status}`)}</p>
            )}
            {(a.dispatchedAt || a.incomingNumber || a.settledAt) && (
                <Facts
                    items={[
                        ...(a.dispatchedAt ? [{ label: t('erp.benefits.filing.dispatchedAt'), value: formatDateTime(a.dispatchedAt) }] : []),
                        ...(a.incomingNumber ? [{ label: t('erp.benefits.filing.incomingNumber'), value: a.incomingNumber }] : []),
                        ...(a.receivedAt ? [{ label: t('erp.benefits.filing.receivedAt'), value: formatDateTime(a.receivedAt) }] : []),
                        ...(a.settledAt ? [{ label: t('erp.benefits.filing.settledAt'), value: formatDateTime(a.settledAt) }] : []),
                    ]}
                />
            )}
            {a.protocols.length > 0 && (
                <ul className="space-y-tight text-sm">
                    {a.protocols.map((p, i) => (
                        <li key={p.id}>
                            {files ? (
                                <a href={apiUrl(benefitPath.protocol(a.id, p.id))} download className="text-content-link hover:underline">
                                    {t('erp.benefits.filing.protocol.download', { number: i + 1, at: formatDateTime(p.recordedAt) })}
                                </a>
                            ) : (
                                <span className="text-content-muted">{t('erp.benefits.filing.protocol.kept', { number: i + 1, at: formatDateTime(p.recordedAt) })}</span>
                            )}
                        </li>
                    ))}
                </ul>
            )}
            {files && (
                <div className="flex flex-wrap gap-tight">
                    {a.status === 'READY' && dispatchActive && (
                        <Button variant="secondary" size="sm" onClick={() => onAct('HAND_OFF')} id="erp-benefit-filing-handoff">
                            {t('erp.benefits.filing.handoff.open')}
                        </Button>
                    )}
                    {acts.map((act, i) => (
                        <Button key={act} variant={i === 0 && a.status !== 'READY' ? 'secondary' : 'ghost'} size="sm" onClick={() => onAct(act)} id={`erp-benefit-filing-${act}`}>
                            {t(`erp.benefits.filing.act.${act}.open`)}
                        </Button>
                    ))}
                    {a.dispatchedAt && (
                        <Button variant="ghost" size="sm" onClick={() => onAct('PROTOCOL')} id="erp-benefit-filing-protocol">
                            {t('erp.benefits.filing.protocol.open')}
                        </Button>
                    )}
                </div>
            )}
            {files && a.status === 'READY' && !dispatchActive && <p className="text-sm text-content-muted">{t('erp.benefits.filing.handoffOff')}</p>}
        </div>
    );
}
