'use client';

/**
 * The year's reporting profile (Inflect Business P18.3): the framework, the
 * size of the company and what its statements must hold, on what evidence.
 * A person proposes it and another approves it; the statements are prepared
 * under the approved one.
 */
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { statementCodeKey, statementsRoot } from '@/lib/erp/statements/statements-ui';
import { OMISSION_CODES } from '@/lib/erp/statements/profile';
import { Fact } from './fields';
import { ProfileModal } from './ProfileModal';
import { ProposalCard } from './ProposalCard';
import type { StatementViewProps } from './StatementsClient';
import { StepModal, type StatementStep } from './StepModal';
import { useStatementDialog } from './use-statement-dialog';

export function ProfilesView({ scope, profiles, filterDefs, strip, notice, refresh }: StatementViewProps) {
    const t = useTranslations('modules.erp.financialStatements');
    const { dialog, open, close, done, stale } = useStatementDialog<'propose' | StatementStep>(refresh);
    const items = profiles?.items ?? [];
    return (
        <EntityListPage
            header={{
                title: t('title'),
                description: t('profile.description'),
                actions:
                    scope && profiles?.can.propose ? (
                        <Button variant="primary" icon={<Plus />} onClick={() => open('propose')} id="erp-statements-profile-new">
                            {t('profile.new')}
                        </Button>
                    ) : undefined,
            }}
            kpis={strip}
            banner={notice}
            filters={{ defs: filterDefs }}
            body={
                !scope ? (
                    <InlineEmptyState title={t('noPeriods')} description={t('noPeriodsDesc')} />
                ) : profiles && items.length === 0 ? (
                    <InlineEmptyState title={t('profile.noProfiles', { year: scope.year })} description={t('profile.noProfilesDesc')} />
                ) : (
                    <div className="space-y-section" id="erp-statements-profiles">
                        {items.map((p) => (
                            <ProposalCard
                                key={p.id}
                                kind="profile"
                                title={t('profile.cardTitle', { framework: t(`framework.${p.framework}`), year: String(p.fiscalYear) })}
                                proposal={{ ...p, status: p.profileStatus, canDecide: p.can.decide }}
                                onePersonAllowed={profiles?.onePersonAllowed ?? false}
                                decisionPath={`${statementsRoot(scope.bookId)}/profiles/${p.id}/decision`}
                                onDecide={open}
                            >
                                <dl className="grid grid-cols-1 gap-default md:grid-cols-3">
                                    <Fact label={t('profile.size')} value={t(`size.${p.entitySize}`)} />
                                    <Fact label={t('profile.activity')} value={t(`activity.${p.activityStatus}`)} />
                                    <Fact label={t('profile.group')} value={t(`group.${p.groupPosition}`)} />
                                    <Fact label={t('profile.audit')} value={t(p.auditRequired ? 'profile.auditYes' : 'profile.auditNo')} />
                                    <Fact label={t('profile.signers')} value={p.requiredSigners.map((r) => t(`signer.${r}`)).join(', ')} />
                                    <Fact label={t('paper.ref')} value={p.evidenceReference} />
                                </dl>
                                <ul className="space-y-tight text-sm" aria-label={t('profile.components')}>
                                    {p.components.map((c) => (
                                        <li key={c.component} className="flex flex-wrap gap-x-compact">
                                            <span className="text-content-emphasis">{t(`component.${c.component}`)}</span>
                                            <span className="text-content-muted">
                                                {c.included
                                                    ? t('profile.included')
                                                    : t('profile.leftOut', { ground: t(`omission.${statementCodeKey(OMISSION_CODES, c.omissionCode)}`), ref: c.omissionBasis ?? '—' })}
                                            </span>
                                        </li>
                                    ))}
                                </ul>
                            </ProposalCard>
                        ))}
                        {profiles?.truncated && <p className="text-sm text-content-muted">{t('proposal.newestOnly')}</p>}
                    </div>
                )
            }
        >
            {dialog === 'propose' && scope && <ProfileModal scope={scope} onClose={close} onDone={done} onStale={stale} />}
            {dialog && dialog !== 'propose' && <StepModal step={dialog} onClose={close} onDone={done} onStale={stale} onReread={refresh} />}
        </EntityListPage>
    );
}
