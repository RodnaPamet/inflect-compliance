'use client';

/**
 * A Jira import's mapping (Islestone module A39e; Islestone's
 * `JiraMappingEditor.tsx`, sub-phase 5.5b, same licensor; its owner decisions 726
 * and 727): where the items go, each of the project's statuses as a workflow
 * state of the target team, each issue type as a work item type, each priority
 * as one of the module's five, each link type as Blocks, Relates or nothing, and
 * the defaults. "Fill in suggestions" adds the same name, else the state of the
 * status's category, wherever nothing is chosen; nothing is kept until the person
 * saves. Loaded with a Jira import's page alone, as is "Import again".
 */
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { refusalText, useProjects, useTeam, useWorkItemTypes } from '@/components/pm/settings/settings-data';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FieldGroup } from '@/components/ui/field-group';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import { foldValue, WORK_ITEM_PRIORITIES } from '@/lib/pm/import/csv-mapping';
import {
    JIRA_LINK_TARGETS,
    JiraMappingSchema,
    suggestJiraLinks,
    suggestJiraPriorities,
    suggestJiraStatuses,
    suggestJiraTypes,
    type JiraMapping,
} from '@/lib/pm/import/jira-mapping';
import type { JiraImportView, WorkImportDto } from '@/lib/pm/import/types';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { Card } from '@inflect/ui/components/ui/card';
import { Heading } from '@inflect/ui/components/ui/typography';

import { ImportDefaults } from './ImportDefaults';
import { ImportTarget } from './ImportTarget';
import { useImportWrites, useJiraWrites } from './use-imports';

function initialMapping({ mapping, catalogue }: JiraImportView): JiraMapping {
    return (
        mapping ?? {
            version: 1,
            kind: 'jira',
            target: { kind: 'new', teamId: '', name: catalogue.project.name.slice(0, 100), keyPrefix: catalogue.project.key.slice(0, 10) },
            statuses: {},
            types: {},
            defaultTypeId: '',
            priorities: suggestJiraPriorities(catalogue.priorities),
            links: suggestJiraLinks(catalogue.linkTypes),
            defaults: {},
        }
    );
}

/** One of the mapping's four maps: each of Jira's values, and what it becomes. */
function JiraMap({ name, description, rows, map, options, unmapped, disabled, onChange }: { name: 'statuses' | 'types' | 'priorities' | 'links'; description?: string; rows: ReadonlyArray<{ id: string; label: string }>; map: Readonly<Record<string, string>>; options: ComboboxOption[]; unmapped: string; disabled: boolean; onChange: (map: Record<string, string>) => void }) {
    const t = useTranslations('modules.pm.import');
    if (rows.length === 0) return null;
    return (
        <FieldGroup title={t(`jira.${name}`)} description={description} gap="sm">
            {rows.map(({ id, label }, i) => (
                <div key={id} className="grid grid-cols-1 items-center gap-tight md:grid-cols-2">
                    <span className="text-sm">{label}</span>
                    <Combobox
                        id={`pm-import-jira-${name}-${i}`}
                        disabled={disabled}
                        selected={options.find((o) => o.value === map[id]) ?? null}
                        setSelected={(o) => {
                            const { [id]: _was, ...rest } = map;
                            onChange(o ? { ...rest, [id]: o.value } : rest);
                        }}
                        options={options}
                        placeholder={unmapped}
                        caret
                        buttonProps={{ 'aria-label': t('jira.mapOf', { name: label }) }}
                    />
                </div>
            ))}
        </FieldGroup>
    );
}

export function JiraMappingEditor({ imp }: { imp: WorkImportDto }) {
    const t = useTranslations('modules.pm.import');
    const toast = useToast();
    const { saveMapping } = useImportWrites(imp.id);
    const { catalogue } = imp.jira!;
    const [draft, setDraft] = useState(() => initialMapping(imp.jira!));
    const [busy, setBusy] = useState(false);
    const disabled = !imp.viewer.setMapping || busy;

    const projects = useProjects();
    const { target } = draft;
    const teamId = target.kind === 'new' ? target.teamId : (projects.data?.find((p) => p.id === target.projectId)?.teamId ?? '');
    const types = useWorkItemTypes();
    const liveTypes = (types.data ?? []).filter((x) => !x.archivedAt);
    const typeOptions: ComboboxOption[] = liveTypes.map((x) => ({ value: x.id, label: x.name }));
    const priorityOptions: ComboboxOption[] = WORK_ITEM_PRIORITIES.map((p) => ({ value: p, label: t(`priority.${p}`) }));
    const linkOptions: ComboboxOption[] = JIRA_LINK_TARGETS.map((l) => ({ value: l, label: t(`jira.link.${l}`) }));

    /** What nothing is chosen for yet takes its suggestion; a choice made stays. */
    const suggest = (states: LiveState[]) =>
        setDraft((d) => ({
            ...d,
            statuses: { ...suggestJiraStatuses(catalogue.statuses, states), ...d.statuses },
            types: { ...suggestJiraTypes(catalogue.types, liveTypes), ...d.types },
            priorities: { ...suggestJiraPriorities(catalogue.priorities), ...d.priorities },
            links: { ...suggestJiraLinks(catalogue.linkTypes), ...d.links },
        }));

    const save = async () => {
        const parsed = JiraMappingSchema.safeParse(draft);
        if (!parsed.success) {
            toast.error(t('mappingInvalid'));
            return;
        }
        setBusy(true);
        try {
            await saveMapping(parsed.data, imp.version);
            toast.success(t('jira.say.mappingSaved'));
        } catch (err) {
            toast.error(refusalText(err, t('mappingFailed')));
        } finally {
            setBusy(false);
        }
    };

    return (
        <Card as="section" aria-labelledby="pm-import-mapping" className="space-y-default">
            <Heading level={2} id="pm-import-mapping">
                {t('mappingHeading')}
            </Heading>
            {/* Another team has other states. */}
            <ImportTarget value={target} disabled={disabled} keyHint={t('jira.say.keyPrefixHint')} onChange={(next) => setDraft((d) => ({ ...d, target: next, statuses: sameTeam(d.target, next) ? d.statuses : {} }))} />
            {teamId && (
                <TeamStates teamId={teamId}>
                    {(states) => (
                        <>
                            {imp.viewer.setMapping && <Button id="pm-import-jira-suggest" variant="secondary" text={t('jira.suggest')} disabled={disabled || states.length === 0 || !types.data} onClick={() => suggest(states)} />}
                            <JiraMap
                                name="statuses"
                                rows={catalogue.statuses.map((s) => ({ id: s.id, label: t('jira.statusLabel', { name: s.name, category: t(`jira.category.${s.category}`) }) }))}
                                map={draft.statuses}
                                options={states.map((s) => ({ value: s.id, label: s.name }))}
                                unmapped={t('unmapped.status')}
                                disabled={disabled}
                                onChange={(statuses) => setDraft((d) => ({ ...d, statuses }))}
                            />
                        </>
                    )}
                </TeamStates>
            )}
            <FormField label={t('jira.defaultType')} description={t('jira.say.defaultTypeHint')} required>
                <Combobox
                    id="pm-import-default-type"
                    disabled={disabled}
                    selected={typeOptions.find((o) => o.value === draft.defaultTypeId) ?? null}
                    setSelected={(o) => o && setDraft((d) => ({ ...d, defaultTypeId: o.value }))}
                    options={typeOptions}
                    caret
                    buttonProps={{ 'aria-label': t('jira.defaultType') }}
                />
            </FormField>
            <JiraMap
                name="types"
                rows={catalogue.types.map((x) => ({ id: x.id, label: x.name }))}
                map={draft.types}
                options={typeOptions}
                unmapped={t('jira.unmappedType')}
                disabled={disabled}
                onChange={(next) => setDraft((d) => ({ ...d, types: next }))}
            />
            <JiraMap
                name="priorities"
                rows={catalogue.priorities.map((p) => ({ id: foldValue(p), label: p }))}
                map={draft.priorities}
                options={priorityOptions}
                unmapped={t('unmapped.priority')}
                disabled={disabled}
                onChange={(next) => setDraft((d) => ({ ...d, priorities: next as JiraMapping['priorities'] }))}
            />
            <JiraMap
                name="links"
                description={t('jira.linksHint')}
                rows={catalogue.linkTypes.map((l) => ({ id: l.id, label: t('jira.linkLabel', { name: l.name, outward: l.outward }) }))}
                map={draft.links}
                options={linkOptions}
                unmapped={t('jira.link.ignore')}
                disabled={disabled}
                onChange={(next) => setDraft((d) => ({ ...d, links: next as JiraMapping['links'] }))}
            />
            <ImportDefaults jira value={draft.defaults} disabled={disabled} priorityOptions={priorityOptions} onChange={(change) => setDraft((d) => ({ ...d, defaults: { ...d.defaults, ...change } }))} />
            {imp.viewer.setMapping && <Button id="pm-import-save-mapping" variant="secondary" text={t('saveMapping')} disabled={busy} loading={busy} onClick={() => void save()} />}
        </Card>
    );
}

/** Whether only a new project's name or key changed: the states chosen are still its team's. */
const sameTeam = (a: JiraMapping['target'], b: JiraMapping['target']) => a.kind === 'new' && b.kind === 'new' && a.teamId === b.teamId;

type LiveState = NonNullable<ReturnType<typeof useTeam>['data']>['workflowStates'][number];

/** The live states of the target's team, read once a team is chosen. */
function TeamStates({ teamId, children }: { teamId: string; children: (states: LiveState[]) => React.ReactNode }) {
    const team = useTeam(teamId);
    return <>{children((team.data?.workflowStates ?? []).filter((s) => !s.archivedAt))}</>;
}

/** "Import again" for a Jira import: a new import of the same site and project, naming this one, whose mapping comes along. */
export function JiraImportAgain({ imp }: { imp: WorkImportDto }) {
    const t = useTranslations('modules.pm.import');
    const toast = useToast();
    const router = useRouter();
    const tenantHref = useTenantHref();
    const { createImport } = useJiraWrites();
    const [busy, setBusy] = useState(false);
    const { jira } = imp;
    if (!jira?.sourceId || jira.sourceRemoved) return null;
    const { sourceId, catalogue, jql } = jira;
    const again = async () => {
        setBusy(true);
        try {
            const created = await createImport({ sourceId, projectKey: catalogue.project.key, jql, previousImportId: imp.id });
            router.push(tenantHref(`/admin/pm/import/${created.id}`));
        } catch (err) {
            toast.error(refusalText(err, t('actFailed')));
        } finally {
            setBusy(false);
        }
    };
    return <Button id="pm-import-again" variant="secondary" text={t('importAgain')} disabled={busy} loading={busy} onClick={() => void again()} />;
}
