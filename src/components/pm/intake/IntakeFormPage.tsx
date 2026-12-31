'use client';

/**
 * One internal form's page (Islestone module A8; Islestone's
 * `IntakeFormPage.tsx`, same licensor): the form, and after a send, its
 * confirmation text and a short reference to quote.
 */
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { DashboardLayout } from '@/components/layout/DashboardLayout';
import type { PageHeaderBack } from '@/components/layout/PageHeader';
import { ProjectName } from '@/components/pm/projects/access/PrivateMark';
import { Button } from '@/components/ui/button';
import { TextLink } from '@/components/ui/text-link';
import { intakeFormsPath } from '@/lib/pm/intake/paths';
import { intakeReference } from '@/lib/pm/intake/reference';
import type { IntakeRequestRow, OpenIntakeForm } from '@/lib/pm/intake/types';
import { useTenantHref } from '@/lib/tenant-context-provider';

import { INTAKE_PATHS, intakeRefusal, useIntakeApi } from './data/intake-data';
import { IntakeFormRenderer } from './IntakeFormRenderer';

export function IntakeFormPage({ form, back }: { form: OpenIntakeForm; back?: PageHeaderBack }) {
    const t = useTranslations('modules.pm.intake.form');
    const tenantHref = useTenantHref();
    const { send } = useIntakeApi();
    const [sent, setSent] = useState<IntakeRequestRow | null>(null);

    return (
        <DashboardLayout
            header={{ title: form.name, description: <ProjectName isPrivate={form.isPrivate}>{t('in', { project: `${form.projectName} (${form.projectKeyPrefix})` })}</ProjectName>, back }}
            data-testid="pm-intake-form-page"
        >
            {sent ? (
                <div role="status" className="space-y-default" data-testid="pm-intake-sent">
                    <p className="text-content-emphasis">{form.definition.confirmation || t('sent')}</p>
                    <p className="text-sm text-content-muted">{t('reference', { reference: intakeReference(sent.id) })}</p>
                    <div className="flex gap-tight">
                        <Button variant="secondary" text={t('another')} onClick={() => setSent(null)} />
                        <TextLink href={tenantHref(intakeFormsPath())} tone="underline" className="self-center text-sm">
                            {t('allForms')}
                        </TextLink>
                    </div>
                </div>
            ) : (
                <IntakeFormRenderer
                    definition={form.definition}
                    formKey={form.id}
                    onSubmit={async (input) => {
                        try {
                            setSent(await send<IntakeRequestRow>('POST', INTAKE_PATHS.send(form.id), input));
                            return null;
                        } catch (err) {
                            return intakeRefusal(err, t('failed'));
                        }
                    }}
                />
            )}
        </DashboardLayout>
    );
}
