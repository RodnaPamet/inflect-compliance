'use client';

/**
 * The review of a new workspace's access (Inflect Business P12.3b), shown
 * once the workspace is created in an organization that holds modules or uses
 * them on their own: who reaches it (the creator as owner, the other
 * organization owners and admins as Admin), whether the compliance product is
 * part of it, and what the creator holds of each of the organization's
 * modules, as the server read it after the creation. Every line is the
 * server's answer; nothing here is computed from the form's choices.
 */
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { TextLink } from '@/components/ui/text-link';
import { Heading } from '@/components/ui/typography';
import type { NewWorkspaceAccessReview } from '@/app-layer/usecases/org-tenants';
import { NEW_WORKSPACE_ACCESS_BADGE } from './new-workspace-ui';

export function NewWorkspaceReview({
    orgSlug,
    workspaceName,
    access,
    opening,
    onOpen,
}: {
    orgSlug: string;
    workspaceName: string;
    access: NewWorkspaceAccessReview;
    opening: boolean;
    onOpen: () => void;
}) {
    const t = useTranslations('org.newTenant.review');
    const tm = useTranslations('modules');
    const waitingForSeat = access.modules.some((m) => m.access === 'NEEDS_SEAT');

    return (
        <Card data-testid="org-new-tenant-review">
            <div className="space-y-default">
                <div>
                    <Heading level={1} className="mb-1">
                        {t('title', { workspace: workspaceName })}
                    </Heading>
                    <p className="text-sm text-content-muted">{t('description')}</p>
                </div>

                <div className="space-y-tight">
                    <Heading level={2}>{t('peopleHeading')}</Heading>
                    <p className="text-sm" data-testid="org-new-tenant-review-creator">{t('creator')}</p>
                    <p className="text-sm" data-testid="org-new-tenant-review-admins">
                        {t('admins', { count: access.provisionedAdmins })}
                    </p>
                </div>

                <div className="space-y-tight">
                    <Heading level={2}>{t('modulesHeading')}</Heading>
                    <p className="text-sm text-content-muted" data-testid="org-new-tenant-review-compliance">
                        {access.mode === 'EXPLICIT' ? t('complianceExcluded') : t('complianceIncluded')}
                    </p>
                    {access.modules.length > 0 && (
                        <ul className="space-y-tight">
                            {access.modules.map((m) => (
                                <ShadedRow
                                    as="li"
                                    key={m.module}
                                    className="flex flex-wrap items-start justify-between gap-compact"
                                    data-testid={`org-new-tenant-review-module-${m.module}`}
                                >
                                    <div className="min-w-0">
                                        <p className="text-sm font-medium text-content-emphasis">{tm(`names.${m.module}`)}</p>
                                        <p className="text-xs text-content-muted">{t(`accessHint.${m.access}`)}</p>
                                    </div>
                                    <StatusBadge variant={NEW_WORKSPACE_ACCESS_BADGE[m.access]} size="sm">
                                        {t(`access.${m.access}`)}
                                    </StatusBadge>
                                </ShadedRow>
                            ))}
                        </ul>
                    )}
                    {waitingForSeat && (
                        <p className="text-sm" data-testid="org-new-tenant-review-seats">
                            {t('seatsNote')}{' '}
                            <TextLink href={`/org/${orgSlug}/modules`}>{t('seatsLink')}</TextLink>
                        </p>
                    )}
                </div>

                <div className="flex flex-wrap items-center justify-end gap-tight pt-2">
                    <Button
                        type="button"
                        variant="primary"
                        loading={opening}
                        disabled={opening}
                        onClick={onOpen}
                        data-testid="org-new-tenant-review-open"
                        text={t('open')}
                    />
                </div>
            </div>
        </Card>
    );
}
