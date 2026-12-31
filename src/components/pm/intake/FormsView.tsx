'use client';

/**
 * The PM module's Forms (Islestone module A8; Islestone's `FormsView.tsx`,
 * same licensor): the forms a member may send a request through now, by
 * project, each opening its page. Anyone who sees a project may send a
 * request through its open forms (Islestone's decision 92), Viewers included.
 */
import { useTranslations } from 'next-intl';

import { Heading } from '@inflect/ui/components/ui/typography';
import { TextLink } from '@/components/ui/text-link';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { ProjectName } from '@/components/pm/projects/access/PrivateMark';
import { intakeFormPath } from '@/lib/pm/intake/paths';
import type { OpenIntakeForm } from '@/lib/pm/intake/types';
import { useTenantHref } from '@/lib/tenant-context-provider';

import { useOpenIntakeForms } from './data/intake-data';

export function FormsView({ title, initialForms }: { title: string; initialForms: OpenIntakeForm[] }) {
    const t = useTranslations('modules.pm.intake.forms');
    const tenantHref = useTenantHref();
    const { data } = useOpenIntakeForms();
    const forms = data ?? initialForms;
    const byProject = new Map<string, OpenIntakeForm[]>();
    for (const f of forms) byProject.set(f.projectId, [...(byProject.get(f.projectId) ?? []), f]);

    return (
        <DashboardLayout header={{ title, description: t('description') }} data-testid="pm-forms-page">
            {forms.length === 0 && <p className="text-sm text-content-muted">{t('none')}</p>}
            {[...byProject.values()].map((list) => (
                <section key={list[0]!.projectId} aria-labelledby={`pm-forms-${list[0]!.projectId}`} className="space-y-tight">
                    <Heading level={2} id={`pm-forms-${list[0]!.projectId}`}>
                        <ProjectName isPrivate={list[0]!.isPrivate}>
                            {list[0]!.projectName} ({list[0]!.projectKeyPrefix})
                        </ProjectName>
                    </Heading>
                    <ul className="space-y-tight">
                        {list.map((f) => (
                            <li key={f.id}>
                                <TextLink href={tenantHref(intakeFormPath(f.id))} tone="underline" className="text-content-emphasis">
                                    {f.name}
                                </TextLink>
                                {f.definition.intro && <p className="text-sm text-content-muted">{f.definition.intro.slice(0, 160)}</p>}
                            </li>
                        ))}
                    </ul>
                </section>
            ))}
        </DashboardLayout>
    );
}
