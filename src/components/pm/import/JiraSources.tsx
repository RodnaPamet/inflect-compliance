'use client';

/**
 * The connected Jira sites of the PM module's settings → Import (Islestone
 * module A39e; Islestone's `JiraSources.tsx`, sub-phase 5.5b, same licensor;
 * its owner decisions 720 to 723). Each site with its name, its token's last four
 * characters, who connected it and when it was last used, "Connect again" when
 * Jira refused its token, "Remove" through the undo toast, and "Import from
 * Jira": one of the site's projects and an optional JQL filter, then the import's
 * own page.
 *
 * "Connect Jira" asks for the site, the account's email and an API token. The
 * server checks them with Jira before anything is stored, and its refusal is
 * shown in the dialog. While the deployment keeps only Jira closed, a site that
 * is still connected is listed so that its token can be removed.
 */
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { refusalText } from '@/components/pm/settings/settings-data';
import { SettingsFormModal } from '@/components/pm/settings/SettingsFormModal';
import { useUndoDelete } from '@/components/pm/settings/use-undo-delete';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import { Input } from '@/components/ui/input';
import type { ImportSourceDto } from '@/lib/pm/import/types';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { Card } from '@inflect/ui/components/ui/card';
import { Heading } from '@inflect/ui/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';

import { IMPORT_PATHS, useImportSources, useJiraWrites, useSourceProjects } from './use-imports';

/** The shortest token the server takes (`ConnectJiraSourceSchema`). */
const TOKEN_MIN = 8;

function ConnectDialog({ again, onClose }: { /** The site whose token Jira refused. */ again: ImportSourceDto | null; onClose: () => void }) {
    const t = useTranslations('modules.pm.import.sources');
    const toast = useToast();
    const { connect } = useJiraWrites();
    const [site, setSite] = useState(again?.site ?? '');
    const [email, setEmail] = useState('');
    const [token, setToken] = useState('');
    const [label, setLabel] = useState(again?.label ?? '');
    return (
        <SettingsFormModal
            open
            onOpenChange={(open) => !open && onClose()}
            title={again ? t('connectAgainTitle', { site: again.site }) : t('connectTitle')}
            description={t('connectHint')}
            submitLabel={t('connect')}
            submitDisabled={!site.trim() || !email.trim() || token.trim().length < TOKEN_MIN}
            onSubmit={async () => {
                try {
                    const made = await connect({ site, email, token, ...(label.trim() ? { label } : {}) });
                    toast.success(t('connected', { site: made.site }));
                    return null;
                } catch (err) {
                    return refusalText(err, t('connectFailed'));
                }
            }}
        >
            <FormField label={t('site')} description={t('siteHint')} required>
                <Input id="pm-jira-site" value={site} maxLength={300} autoComplete="off" onChange={(e) => setSite(e.target.value)} placeholder={t('sitePlaceholder')} />
            </FormField>
            <FormField label={t('email')} required>
                <Input id="pm-jira-email" type="email" value={email} maxLength={320} autoComplete="off" onChange={(e) => setEmail(e.target.value)} />
            </FormField>
            <FormField label={t('token')} description={t('tokenHint')} required>
                <Input id="pm-jira-token" type="password" value={token} maxLength={2_000} autoComplete="off" onChange={(e) => setToken(e.target.value)} />
            </FormField>
            <FormField label={t('label')}>
                <Input id="pm-jira-label" value={label} maxLength={100} onChange={(e) => setLabel(e.target.value)} />
            </FormField>
        </SettingsFormModal>
    );
}

function ImportFromDialog({ source, onClose }: { source: ImportSourceDto; onClose: () => void }) {
    const t = useTranslations('modules.pm.import.sources');
    const router = useRouter();
    const tenantHref = useTenantHref();
    const { createImport } = useJiraWrites();
    const projects = useSourceProjects(source.id);
    const [projectKey, setProjectKey] = useState<string | null>(null);
    const [jql, setJql] = useState('');
    const options: ComboboxOption[] = (projects.data?.projects ?? []).map((p) => ({ value: p.key, label: `${p.key} · ${p.name}` }));
    return (
        <SettingsFormModal
            open
            onOpenChange={(open) => !open && onClose()}
            title={t('importFromTitle', { site: source.label })}
            description={t('importFromHint')}
            submitLabel={t('continue')}
            submitDisabled={!projectKey}
            onSubmit={async () => {
                try {
                    const created = await createImport({ sourceId: source.id, projectKey: projectKey!, jql: jql.trim() || null });
                    router.push(tenantHref(`/admin/pm/import/${created.id}`));
                    return null;
                } catch (err) {
                    return refusalText(err, t('importFromFailed'));
                }
            }}
        >
            {projects.error && (
                <p role="alert" className="text-sm text-content-error">
                    {refusalText(projects.error, t('projectsFailed'))}
                </p>
            )}
            <FormField label={t('project')} required>
                <Combobox
                    id="pm-jira-project"
                    selected={options.find((o) => o.value === projectKey) ?? null}
                    setSelected={(o) => setProjectKey(o?.value ?? null)}
                    options={options}
                    placeholder={projects.isLoading ? t('projectsLoading') : undefined}
                    caret
                    buttonProps={{ 'aria-label': t('project') }}
                />
            </FormField>
            <FormField label={t('jql')} description={t('jqlHint')}>
                <Input id="pm-jira-jql" value={jql} maxLength={2_000} onChange={(e) => setJql(e.target.value)} />
            </FormField>
        </SettingsFormModal>
    );
}

function SourceRow({ source, open, onConnectAgain, onImport }: { source: ImportSourceDto; open: boolean; onConnectAgain: () => void; onImport: () => void }) {
    const t = useTranslations('modules.pm.import.sources');
    const undoDelete = useUndoDelete();
    const headingId = `pm-import-source-${source.id}`;
    const remove = () =>
        undoDelete<{ sources: ImportSourceDto[] }>({
            path: IMPORT_PATHS.sources,
            without: (current) => (current ? { sources: current.sources.filter((s) => s.id !== source.id) } : current),
            deletePath: IMPORT_PATHS.source(source.id),
            message: t('removed', { site: source.label }),
        });
    return (
        <li>
            <section aria-labelledby={headingId} className="space-y-tight rounded-md border border-border-subtle p-default" data-testid="pm-import-source">
                <div className="flex flex-wrap items-center justify-between gap-tight">
                    <Heading level={3} id={headingId}>
                        {source.label}
                    </Heading>
                    <div className="flex flex-wrap gap-tight">
                        {open && (source.refused ? <Button variant="secondary" text={t('connectAgain')} onClick={onConnectAgain} /> : <Button variant="secondary" text={t('importFrom')} onClick={onImport} />)}
                        <Button variant="secondary" text={t('remove')} aria-label={t('removeSite', { site: source.label })} onClick={remove} />
                    </div>
                </div>
                {source.refused && (
                    <p role="alert" className="text-sm text-content-error">
                        {t('refused')}
                    </p>
                )}
                <p className="text-sm text-content-muted">
                    {t('line', {
                        site: source.site,
                        hint: source.credentialHint ?? '····',
                        by: source.connectedBy?.name ?? t('formerMember'),
                        used: source.lastUsedAt ? formatDateTime(source.lastUsedAt) : t('neverUsed'),
                    })}
                </p>
            </section>
        </li>
    );
}

export function JiraSources({ open }: { /** The deployment opens Jira, `PM_IMPORT_JIRA`. */ open: boolean }) {
    const t = useTranslations('modules.pm.import.sources');
    const { data, error } = useImportSources();
    const [connecting, setConnecting] = useState<{ again: ImportSourceDto | null } | null>(null);
    const [importing, setImporting] = useState<ImportSourceDto | null>(null);
    const list = data?.sources ?? [];
    if (!open && list.length === 0) return null;
    return (
        <Card as="section" aria-labelledby="pm-import-sources" className="space-y-default">
            <div className="flex flex-wrap items-center justify-between gap-tight">
                <Heading level={2} id="pm-import-sources">
                    {t('heading')}
                </Heading>
                {open && <Button id="pm-import-connect-jira" variant="secondary" text={t('connectJira')} onClick={() => setConnecting({ again: null })} />}
            </div>
            <p className="text-sm text-content-muted">{t(open ? 'hint' : 'closed')}</p>
            {error && (
                <p role="alert" className="text-sm text-content-error">
                    {refusalText(error, t('loadFailed'))}
                </p>
            )}
            {data && list.length === 0 && <p className="text-sm text-content-muted">{t('empty')}</p>}
            {list.length > 0 && (
                <ul aria-label={t('heading')} className="space-y-tight">
                    {list.map((s) => (
                        <SourceRow key={s.id} source={s} open={open} onImport={() => setImporting(s)} onConnectAgain={() => setConnecting({ again: s })} />
                    ))}
                </ul>
            )}
            {connecting && <ConnectDialog again={connecting.again} onClose={() => setConnecting(null)} />}
            {importing && <ImportFromDialog source={importing} onClose={() => setImporting(null)} />}
        </Card>
    );
}
