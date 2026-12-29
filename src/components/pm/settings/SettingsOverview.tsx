'use client';

/**
 * The PM module's settings landing page: one card per section, each with
 * its count and a link to its page. A person who may not change anything is
 * told so once; the section pages offer no writes to them.
 *
 * Islestone module A4a: Islestone's `SettingsOverview.tsx`, same licensor, cut
 * to A2's sections; Project templates joined with A7c3b, Intake with A8b,
 * Working calendars with A14c, Recipient lists with A12g2, Time tracking with
 * A20c, Workload with A21c, Calendar sync with A18c, Files with A31c, Webhooks
 * with A37d, Chat with A38d, Equipment library with A34c, Electrical design with
 * A34e, Export everything with 8.3a, for whoever may open it, Public links with
 * 8.4e, while the product has them, AI use with 8.1c.
 */
import { useTranslations } from 'next-intl';

import { Card } from '@inflect/ui/components/ui/card';
import { Heading } from '@inflect/ui/components/ui/typography';
import { TextLink } from '@/components/ui/text-link';
import { PageHeader, type PageHeaderBack } from '@/components/layout/PageHeader';
import { PUBLIC_LINKS_OFFERED } from '@/lib/pm/public-links/config';
import { useTenantHref } from '@/lib/tenant-context-provider';

import { PM_SETTINGS_PAGES, type PmSettingsAffordances, useAllProjectTemplates, useLabels, useProjects, useTeams, useWorkItemTypes } from './settings-data';
import { WhoMayChange } from './WhoMayChange';

const SECTIONS = ['teams', 'workItemTypes', 'labels', 'projects', 'projectTemplates', 'intake', 'recipientLists', 'workingCalendars', 'calendarSync', 'chat', 'timeTracking', 'workload', 'files', 'aiUse', 'publicLinks', 'guests', 'firms', 'webhooks', 'import', 'export', 'electricalDesign', 'electricalEquipment'] as const;
type SectionKey = (typeof SECTIONS)[number];

const SECTION_PATH: Record<SectionKey, string> = {
    teams: PM_SETTINGS_PAGES.teams,
    workItemTypes: PM_SETTINGS_PAGES.types,
    labels: PM_SETTINGS_PAGES.labels,
    projects: PM_SETTINGS_PAGES.projects,
    projectTemplates: PM_SETTINGS_PAGES.projectTemplates,
    intake: PM_SETTINGS_PAGES.intake,
    recipientLists: PM_SETTINGS_PAGES.recipientLists,
    workingCalendars: PM_SETTINGS_PAGES.workingCalendars,
    calendarSync: PM_SETTINGS_PAGES.calendarSync,
    chat: PM_SETTINGS_PAGES.chat,
    timeTracking: PM_SETTINGS_PAGES.timeTracking,
    workload: PM_SETTINGS_PAGES.workload,
    files: PM_SETTINGS_PAGES.files,
    aiUse: PM_SETTINGS_PAGES.aiUse,
    publicLinks: PM_SETTINGS_PAGES.publicLinks,
    guests: PM_SETTINGS_PAGES.guests,
    firms: PM_SETTINGS_PAGES.firms,
    webhooks: PM_SETTINGS_PAGES.webhooks,
    import: PM_SETTINGS_PAGES.import,
    export: PM_SETTINGS_PAGES.export,
    electricalDesign: PM_SETTINGS_PAGES.electricalDesign,
    electricalEquipment: PM_SETTINGS_PAGES.electricalEquipment,
};

export function SettingsOverview({ affordances, canExport = false, back }: { affordances: PmSettingsAffordances; /** `pm.export`. */ canExport?: boolean; back?: PageHeaderBack }) {
    const t = useTranslations('modules.pm.settings');
    const tenantHref = useTenantHref();
    const teams = useTeams();
    const types = useWorkItemTypes();
    const labels = useLabels();
    const projects = useProjects();
    const projectTemplates = useAllProjectTemplates(affordances.createProject);

    const counts: Record<SectionKey, number | undefined> = {
        teams: teams.data?.length,
        workItemTypes: types.data?.filter((x) => !x.archivedAt).length,
        labels: labels.data?.length,
        projects: projects.data?.filter((x) => !x.archivedAt).length,
        projectTemplates: projectTemplates.data?.filter((x) => !x.archived).length,
        // Which projects take requests is read under pm_intake.manage, on the page itself.
        intake: undefined,
        // Counted on its own page, with each list's people.
        recipientLists: undefined,
        // Not a list: the workspace always counts on one calendar.
        workingCalendars: undefined,
        // Not lists either: one switch, and one set of settings.
        calendarSync: undefined,
        // Read under pm_integrations.manage, on the page itself.
        chat: undefined,
        timeTracking: undefined,
        // Nor a list: the default hours, and each member's on the page itself.
        workload: undefined,
        // The storage used is on the page itself.
        files: undefined,
        // So are the months.
        aiUse: undefined,
        // One switch, and the links on the page itself.
        publicLinks: undefined,
        // One switch and its levels, and how many guests there are, on the page itself.
        guests: undefined,
        // Their names and people, on the page itself.
        firms: undefined,
        // Read under pm_integrations.manage, on the page itself.
        webhooks: undefined,
        // The imports run are read under pm_admin.manage, on the page itself.
        import: undefined,
        // The exports made are read under pm.export, on the page itself.
        export: undefined,
        // One switch.
        electricalDesign: undefined,
        // Counted on its own page.
        electricalEquipment: undefined,
    };
    const readOnly = !affordances.manageWorkConfig && !affordances.createProject;

    return (
        <div className="space-y-section" data-testid="pm-settings-overview">
            <PageHeader title={t('title')} description={t('description')} back={back} />
            {readOnly && <WhoMayChange>{t('readOnly')}</WhoMayChange>}
            <nav aria-label={t('sections.label')}>
                <ul className="grid grid-cols-1 gap-default md:grid-cols-2">
                    {SECTIONS.filter((key) => (key !== 'export' || canExport) && (key !== 'publicLinks' || PUBLIC_LINKS_OFFERED)).map((key) => (
                        <li key={key}>
                            <Card as="section" aria-labelledby={`pm-settings-section-${key}`} className="h-full space-y-tight">
                                <Heading level={2} id={`pm-settings-section-${key}`}>
                                    {t(`sections.${key}.title`)}
                                </Heading>
                                <p className="text-sm text-content-muted">{t(`sections.${key}.body`)}</p>
                                {counts[key] !== undefined && (
                                    <p className="text-sm" data-testid={`pm-settings-count-${key}`}>
                                        {counts[key] === 0 ? t('sections.countNone') : t('sections.count', { count: counts[key] ?? 0 })}
                                    </p>
                                )}
                                <TextLink href={tenantHref(SECTION_PATH[key])} tone="underline" className="text-sm text-content-emphasis">
                                    {t(`sections.${key}.open`)}
                                </TextLink>
                            </Card>
                        </li>
                    ))}
                </ul>
            </nav>
        </div>
    );
}
