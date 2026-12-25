'use client';

/**
 * Proposing the year's reporting profile (Inflect Business P18.3). A part of
 * the statements is left out only on a ground the company's size, activity
 * or audit gives it, and only the grounds that hold are offered: the form
 * asks the server's own rule.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import {
    ACTIVITY_STATUSES,
    ENTITY_SIZES,
    GROUP_POSITIONS,
    OMISSION_CODES,
    profileProblem,
    REPORTING_COMPONENTS,
    REPORTING_FRAMEWORKS,
    type OmissionCode,
    type ProfileFacts,
    type ReportingComponent,
} from '@/lib/erp/statements/profile';
import { isStatementRef, statementsRoot } from '@/lib/erp/statements/statements-ui';
import { ChoiceField, ReferenceField } from './fields';
import { StatementFormModal } from './StatementFormModal';
import type { StatementScope } from './StatementsClient';
import { useStatementSend } from './use-statement-send';

const INCLUDED = 'INCLUDED';

/** The grounds on which this company may leave the component out. */
export function omissionGrounds(facts: Omit<ProfileFacts, 'components'>, component: ReportingComponent): OmissionCode[] {
    return OMISSION_CODES.filter(
        (omissionCode) =>
            profileProblem({
                ...facts,
                components: REPORTING_COMPONENTS.map((c) => (c === component ? { component: c, included: false, omissionCode, omissionBasis: 'x' } : { component: c, included: true })),
            }) === null,
    );
}

export function ProfileModal({ scope, onClose, onDone, onStale }: { scope: StatementScope; onClose: () => void; onDone: (message: string) => void; onStale: () => void }) {
    const t = useTranslations('modules.erp.financialStatements');
    const [commandId] = useState(() => newErpCommandId('profile'));
    const [framework, setFramework] = useState<string>('NAS');
    const [entitySize, setSize] = useState('');
    const [audit, setAudit] = useState('');
    const [activityStatus, setActivity] = useState<string>('ACTIVE');
    const [groupPosition, setGroup] = useState<string>('NONE');
    const [evidenceReference, setEvidence] = useState('');
    const [choice, setChoice] = useState<Partial<Record<ReportingComponent, string>>>({});
    const [basis, setBasis] = useState<Partial<Record<ReportingComponent, string>>>({});
    const { saving, error, send } = useStatementSend({ onStale });

    const facts = {
        entitySize: entitySize as ProfileFacts['entitySize'],
        auditRequired: audit === 'YES',
        activityStatus: activityStatus as ProfileFacts['activityStatus'],
    };
    const answered = entitySize !== '' && audit !== '';
    // A ground that stopped holding when a fact changed counts as "included" again.
    const parts = REPORTING_COMPONENTS.map((component) => {
        const grounds = answered ? omissionGrounds(facts, component) : [];
        const omissionCode = grounds.find((g) => g === choice[component]);
        return { component, grounds, omissionCode };
    });
    const missingBasis = parts.some((p) => p.omissionCode && !isStatementRef(basis[p.component] ?? ''));

    const confirm = async () => {
        const answer = await send(`${statementsRoot(scope.bookId)}/profiles`, {
            commandId,
            fiscalYear: Number(scope.year),
            framework,
            ...facts,
            groupPosition,
            evidenceReference: evidenceReference.trim(),
            components: parts.map(({ component, omissionCode }) =>
                omissionCode ? { component, included: false, omissionCode, omissionBasis: (basis[component] ?? '').trim() } : { component, included: true },
            ),
        });
        if (answer) onDone(t('profile.proposed'));
    };
    const words = (prefix: 'framework' | 'size' | 'activity' | 'group', values: readonly string[]) =>
        values.map((value) => ({ value, label: t(`${prefix}.${value}` as Parameters<typeof t>[0]) }));
    return (
        <StatementFormModal
            id="erp-statements-profile-form"
            title={t('profile.formTitle', { year: scope.year })}
            description={t('profile.formDesc')}
            confirmLabel={t('profile.propose')}
            disabled={!answered || missingBasis || !isStatementRef(evidenceReference)}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={confirm}
        >
            <ChoiceField id="erp-statements-profile-framework" label={t('profile.framework')} options={words('framework', REPORTING_FRAMEWORKS)} value={framework} onChange={setFramework} />
            {framework === 'IFRS' && <InlineNotice variant="warning">{t('prepare.ifrs')}</InlineNotice>}
            <ChoiceField id="erp-statements-profile-size" label={t('profile.size')} description={t('profile.sizeDesc')} options={words('size', ENTITY_SIZES)} value={entitySize} onChange={setSize} />
            <ChoiceField
                id="erp-statements-profile-audit"
                label={t('profile.audit')}
                options={[
                    { value: 'YES', label: t('profile.auditYes') },
                    { value: 'NO', label: t('profile.auditNo') },
                ]}
                value={audit}
                onChange={setAudit}
            />
            <ChoiceField id="erp-statements-profile-activity" label={t('profile.activity')} options={words('activity', ACTIVITY_STATUSES)} value={activityStatus} onChange={setActivity} />
            <ChoiceField id="erp-statements-profile-group" label={t('profile.group')} options={words('group', GROUP_POSITIONS)} value={groupPosition} onChange={setGroup} />
            <ReferenceField id="erp-statements-profile-evidence" label={t('paper.ref')} description={t('profile.evidenceDesc')} value={evidenceReference} onChange={setEvidence} />
            <div role="group" aria-labelledby="erp-profile-components-title" className="space-y-compact">
                <p id="erp-profile-components-title" className="text-sm font-medium text-content-emphasis">{t('profile.components')}</p>
                {!answered && <p className="text-sm text-content-muted">{t('profile.componentsFirst')}</p>}
                {parts
                    .filter((p) => p.grounds.length > 0)
                    .map(({ component, grounds, omissionCode }) => (
                        <div key={component} className="grid grid-cols-1 gap-compact md:grid-cols-2">
                            <ChoiceField
                                id={`erp-statements-profile-part-${component}`}
                                label={t(`component.${component}`)}
                                options={[{ value: INCLUDED, label: t('profile.included') }, ...grounds.map((g) => ({ value: g, label: t(`omission.${g}`) }))]}
                                value={omissionCode ?? INCLUDED}
                                onChange={(value) => setChoice((c) => ({ ...c, [component]: value }))}
                            />
                            {omissionCode && (
                                <ReferenceField
                                    id={`erp-statements-profile-basis-${component}`}
                                    label={t('profile.basisRef')}
                                    value={basis[component] ?? ''}
                                    onChange={(value) => setBasis((b) => ({ ...b, [component]: value }))}
                                />
                            )}
                        </div>
                    ))}
                {answered && (
                    <p className="text-sm text-content-muted">
                        {t('profile.always', {
                            list: parts
                                .filter((p) => p.grounds.length === 0)
                                .map((p) => t(`component.${p.component}`))
                                .join(', '),
                        })}
                    </p>
                )}
            </div>
        </StatementFormModal>
    );
}
