'use client';

/**
 * The PM module's settings → Import (Islestone module A39b; Islestone's
 * `ImportSettings.tsx`, sub-phase 5.5a, same licensor; its owner decisions 719
 * to 743): the workspace's imports, newest first, each with its file, Jira
 * project or Linear team, its status, who started it and what it created, and
 * "CSV import" to choose a file. The import opens on its own page, where it is
 * mapped, checked and run. Whether the person may start one and whether the
 * deployment opens imports are asked on the server; closed, the page says so and
 * reads nothing. The connected Jira sites
 * (A39e) and Linear workspaces (A40b) load apart from the page.
 */
import { Plus } from 'lucide-react';
import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';

import { TextLink } from '@/components/ui/text-link';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import type { PageHeaderBack } from '@/components/layout/PageHeader';
import { WhoMayChange } from '@/components/pm/settings/WhoMayChange';
import type { WorkImportListItem } from '@/lib/pm/import/types';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { Heading } from '@inflect/ui/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';

import { ChooseCsvButton } from './ChooseCsvButton';
import { useImports } from './use-imports';

const ImportSources = dynamic(() => import('./ImportSources').then((m) => m.ImportSources), { ssr: false });

function ImportRow({ item }: { item: WorkImportListItem }) {
    const t = useTranslations('modules.pm.import');
    const tenantHref = useTenantHref();
    const headingId = `pm-import-${item.id}`;
    const tracker = item.jira ?? item.linear;
    return (
        <li>
            <section aria-labelledby={headingId} className="space-y-tight rounded-md border border-border-subtle p-default" data-testid="pm-import-row">
                <div className="flex flex-wrap items-center justify-between gap-tight">
                    <Heading level={2} id={headingId}>
                        <TextLink href={tenantHref(`/admin/pm/import/${item.id}`)} className="max-w-full font-semibold wrap-anywhere">
                            {tracker ? t('jira.title', { key: tracker.projectKey, site: tracker.site }) : (item.fileName ?? t('untitled'))}
                        </TextLink>
                    </Heading>
                    <span className="text-sm text-content-muted">{t(tracker && item.status === 'CHECKING' ? 'jira.statusChecking' : `status.${item.status}`)}</span>
                </div>
                <dl className="grid grid-cols-1 gap-x-default gap-y-tight text-sm md:grid-cols-3">
                    <div>
                        <dt className="text-content-muted">{t('startedBy')}</dt>
                        <dd>{item.startedBy.name ?? t('formerMember')}</dd>
                    </div>
                    <div>
                        <dt className="text-content-muted">{t('createdAt')}</dt>
                        <dd>{formatDateTime(item.createdAt)}</dd>
                    </div>
                    <div>
                        <dt className="text-content-muted">{t('result')}</dt>
                        <dd>{item.completedAt ? t('resultLine', { created: item.created, refused: item.refused }) : t('notYet')}</dd>
                    </div>
                </dl>
            </section>
        </li>
    );
}

export function ImportSettings({ canImport, open, jiraOpen = false, linearOpen = false, back }: { /** `pm_admin.manage` and a person. */ canImport: boolean; /** The deployment's switch, `PM_IMPORTS`. */ open: boolean; /** Jira's own switch, `PM_IMPORT_JIRA`. */ jiraOpen?: boolean; /** Linear's own switch, `PM_IMPORT_LINEAR`. */ linearOpen?: boolean; back?: PageHeaderBack }) {
    const t = useTranslations('modules.pm.import');
    const { data, error } = useImports(open && canImport);
    const list = data?.imports ?? [];
    return (
        <DashboardLayout
            header={{
                title: t('title'),
                description: t('description'),
                back,
                actions: open && canImport ? <ChooseCsvButton id="pm-import-csv" variant="primary" icon={<Plus className="size-4" aria-hidden />} label={t('csvImport')} /> : undefined,
            }}
            data-testid="pm-import-settings"
        >
            {!open && <p className="text-sm text-content-muted">{t('closed')}</p>}
            {open && !canImport && <WhoMayChange unseen>{t('readOnly')}</WhoMayChange>}
            {open && canImport && <p className="text-sm text-content-muted">{t('fileHint')}</p>}
            {open && canImport && (
                <>
                    <ImportSources kind="JIRA" open={jiraOpen} />
                    <ImportSources kind="LINEAR" open={linearOpen} />
                </>
            )}
            {error && (
                <p role="alert" className="text-sm text-content-error">
                    {t('loadFailed')}
                </p>
            )}
            {data && list.length === 0 && <p className="text-sm text-content-muted">{t('empty')}</p>}
            {list.length > 0 && (
                <ul aria-label={t('title')} className="space-y-default">
                    {list.map((item) => (
                        <ImportRow key={item.id} item={item} />
                    ))}
                </ul>
            )}
        </DashboardLayout>
    );
}
