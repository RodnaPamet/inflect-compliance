'use client';

/**
 * The connected sources of the PM module's settings → Import: Jira sites
 * (Islestone module A39e; Islestone's `JiraSources.tsx`, sub-phase 5.5b, same
 * licensor; its owner decisions 720 to 723) and Linear workspaces (A40b, the same
 * decisions), one card for each kind. Each source with its name, its credential's
 * last four characters, who connected it and when it was last used, "Connect
 * again" when the source refused the credential, "Remove" through the undo toast,
 * and "Import from …": one Jira project with an optional JQL filter, or one Linear
 * team, then the import's own page.
 *
 * "Connect Jira" asks for the site, the account's email and an API token;
 * "Connect Linear" for a personal API key. The server checks them with the source
 * before anything is stored, and its refusal is shown in the dialog. While the
 * deployment keeps a kind closed, a source of it that is still connected is listed
 * so that its credential can be removed.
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

import { IMPORT_PATHS, useImportSources, useSourceProjects, useSourceWrites } from './use-imports';

type TrackerKind = 'JIRA' | 'LINEAR';

/** The shortest credential the server takes (`ConnectImportSourceSchema`). */
const TOKEN_MIN = 8;
/** The ids of each kind's own elements, and the key of its connect button. */
const IDS = {
    JIRA: { listId: 'pm-import-sources', connect: 'pm-import-connect-jira', connectKey: 'connectJira', field: 'pm-jira' },
    LINEAR: { listId: 'pm-import-linear-sources', connect: 'pm-import-connect-linear', connectKey: 'connectLinear', field: 'pm-linear' },
} as const;
/** The keys whose sentence names Jira or one of its words; Linear has its own (`linear.sources`). */
const LINEAR_SAYS: ReadonlySet<string> = new Set([
    'heading', 'hint', 'closed', 'connectLinear', 'connectTitle', 'connectHint', 'token', 'tokenHint', 'connectFailed', 'loadFailed', 'empty', 'line', 'refused',
    'importFrom', 'importFromHint', 'project', 'projectsLoading', 'projectsFailed', 'removed',
]);

/** The sources' sentences, in one kind's words. */
function useSay(kind: TrackerKind) {
    const t = useTranslations('modules.pm.import');
    return (key: string, values?: Record<string, string>) => t(kind === 'LINEAR' && LINEAR_SAYS.has(key) ? `linear.sources.${key}` : `sources.${key}`, values);
}

function ConnectDialog({ kind, again, onClose }: { kind: TrackerKind; /** The source whose credential was refused. */ again: ImportSourceDto | null; onClose: () => void }) {
    const say = useSay(kind);
    const toast = useToast();
    const { connect } = useSourceWrites();
    const [site, setSite] = useState(again?.site ?? '');
    const [email, setEmail] = useState('');
    const [token, setToken] = useState('');
    const [label, setLabel] = useState(again?.label ?? '');
    const jira = kind === 'JIRA';
    const { field } = IDS[kind];
    return (
        <SettingsFormModal
            open
            onOpenChange={(open) => !open && onClose()}
            title={again ? say('connectAgainTitle', { site: again.site }) : say('connectTitle')}
            description={say('connectHint')}
            submitLabel={say('connect')}
            submitDisabled={(jira && (!site.trim() || !email.trim())) || token.trim().length < TOKEN_MIN}
            onSubmit={async () => {
                const named = label.trim() ? { label } : {};
                try {
                    const made = await connect(jira ? { kind, site, email, token, ...named } : { kind, token, ...named });
                    toast.success(say('connected', { site: made.site }));
                    return null;
                } catch (err) {
                    return refusalText(err, say('connectFailed'));
                }
            }}
        >
            {jira && (
                <>
                    <FormField label={say('site')} description={say('siteHint')} required>
                        <Input id={`${field}-site`} value={site} maxLength={300} autoComplete="off" onChange={(e) => setSite(e.target.value)} placeholder={say('sitePlaceholder')} />
                    </FormField>
                    <FormField label={say('email')} required>
                        <Input id={`${field}-email`} type="email" value={email} maxLength={320} autoComplete="off" onChange={(e) => setEmail(e.target.value)} />
                    </FormField>
                </>
            )}
            <FormField label={say('token')} description={say('tokenHint')} required>
                <Input id={`${field}-token`} type="password" value={token} maxLength={2_000} autoComplete="off" onChange={(e) => setToken(e.target.value)} />
            </FormField>
            <FormField label={say('label')}>
                <Input id={`${field}-label`} value={label} maxLength={100} onChange={(e) => setLabel(e.target.value)} />
            </FormField>
        </SettingsFormModal>
    );
}

/** One of the source's Jira projects, with a filter, or one of its Linear teams. */
function ImportFromDialog({ kind, source, onClose }: { kind: TrackerKind; source: ImportSourceDto; onClose: () => void }) {
    const say = useSay(kind);
    const router = useRouter();
    const tenantHref = useTenantHref();
    const { createImport } = useSourceWrites();
    const projects = useSourceProjects(source.id);
    const [chosen, setChosen] = useState<string | null>(null);
    const [jql, setJql] = useState('');
    const jira = kind === 'JIRA';
    const { field } = IDS[kind];
    // The server names a Jira project by its key, a Linear team by its id.
    const options: ComboboxOption[] = (projects.data?.projects ?? []).map((p) => ({ value: jira ? p.key : p.id, label: `${p.key} · ${p.name}` }));
    return (
        <SettingsFormModal
            open
            onOpenChange={(open) => !open && onClose()}
            title={say('importFromTitle', { site: source.label })}
            description={say('importFromHint')}
            submitLabel={say('continue')}
            submitDisabled={!chosen}
            onSubmit={async () => {
                try {
                    const created = await createImport({ sourceId: source.id, ...(jira ? { projectKey: chosen!, jql: jql.trim() || null } : { teamId: chosen! }) });
                    router.push(tenantHref(`/admin/pm/import/${created.id}`));
                    return null;
                } catch (err) {
                    return refusalText(err, say('importFromFailed'));
                }
            }}
        >
            {projects.error && (
                <p role="alert" className="text-sm text-content-error">
                    {refusalText(projects.error, say('projectsFailed'))}
                </p>
            )}
            <FormField label={say('project')} required>
                <Combobox
                    id={`${field}-project`}
                    selected={options.find((o) => o.value === chosen) ?? null}
                    setSelected={(o) => setChosen(o?.value ?? null)}
                    options={options}
                    placeholder={projects.isLoading ? say('projectsLoading') : undefined}
                    caret
                    buttonProps={{ 'aria-label': say('project') }}
                />
            </FormField>
            {jira && (
                <FormField label={say('jql')} description={say('jqlHint')}>
                    <Input id={`${field}-jql`} value={jql} maxLength={2_000} onChange={(e) => setJql(e.target.value)} />
                </FormField>
            )}
        </SettingsFormModal>
    );
}

function SourceRow({ kind, source, open, onConnectAgain, onImport }: { kind: TrackerKind; source: ImportSourceDto; open: boolean; onConnectAgain: () => void; onImport: () => void }) {
    const say = useSay(kind);
    const undoDelete = useUndoDelete();
    const headingId = `pm-import-source-${source.id}`;
    const remove = () =>
        undoDelete<{ sources: ImportSourceDto[] }>({
            path: IMPORT_PATHS.sources,
            without: (current) => (current ? { sources: current.sources.filter((s) => s.id !== source.id) } : current),
            deletePath: IMPORT_PATHS.source(source.id),
            message: say('removed', { site: source.label }),
        });
    return (
        <li>
            <section aria-labelledby={headingId} className="space-y-tight rounded-md border border-border-subtle p-default" data-testid="pm-import-source">
                <div className="flex flex-wrap items-center justify-between gap-tight">
                    <Heading level={3} id={headingId}>
                        {source.label}
                    </Heading>
                    <div className="flex flex-wrap gap-tight">
                        {open && (source.refused ? <Button variant="secondary" text={say('connectAgain')} onClick={onConnectAgain} /> : <Button variant="secondary" text={say('importFrom')} onClick={onImport} />)}
                        <Button variant="secondary" text={say('remove')} aria-label={say('removeSite', { site: source.label })} onClick={remove} />
                    </div>
                </div>
                {source.refused && (
                    <p role="alert" className="text-sm text-content-error">
                        {say('refused')}
                    </p>
                )}
                <p className="text-sm text-content-muted">
                    {say('line', {
                        site: source.site,
                        hint: source.credentialHint ?? '····',
                        by: source.connectedBy?.name ?? say('formerMember'),
                        used: source.lastUsedAt ? formatDateTime(source.lastUsedAt) : say('neverUsed'),
                    })}
                </p>
            </section>
        </li>
    );
}

export function ImportSources({ kind, open }: { kind: TrackerKind; /** The deployment opens this kind, `PM_IMPORT_JIRA` or `PM_IMPORT_LINEAR`. */ open: boolean }) {
    const say = useSay(kind);
    const { data, error } = useImportSources();
    const [connecting, setConnecting] = useState<{ again: ImportSourceDto | null } | null>(null);
    const [importing, setImporting] = useState<ImportSourceDto | null>(null);
    const list = (data?.sources ?? []).filter((s) => s.kind === kind);
    if (!open && list.length === 0) return null;
    const { listId, connect, connectKey } = IDS[kind];
    return (
        <Card as="section" aria-labelledby={listId} className="space-y-default">
            <div className="flex flex-wrap items-center justify-between gap-tight">
                <Heading level={2} id={listId}>
                    {say('heading')}
                </Heading>
                {open && <Button id={connect} variant="secondary" text={say(connectKey)} onClick={() => setConnecting({ again: null })} />}
            </div>
            <p className="text-sm text-content-muted">{say(open ? 'hint' : 'closed')}</p>
            {error && (
                <p role="alert" className="text-sm text-content-error">
                    {refusalText(error, say('loadFailed'))}
                </p>
            )}
            {data && list.length === 0 && <p className="text-sm text-content-muted">{say('empty')}</p>}
            {list.length > 0 && (
                <ul aria-label={say('heading')} className="space-y-tight">
                    {list.map((s) => (
                        <SourceRow key={s.id} kind={kind} source={s} open={open} onImport={() => setImporting(s)} onConnectAgain={() => setConnecting({ again: s })} />
                    ))}
                </ul>
            )}
            {connecting && <ConnectDialog kind={kind} again={connecting.again} onClose={() => setConnecting(null)} />}
            {importing && <ImportFromDialog kind={kind} source={importing} onClose={() => setImporting(null)} />}
        </Card>
    );
}
