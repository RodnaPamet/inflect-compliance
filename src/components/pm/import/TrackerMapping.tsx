'use client';

/**
 * What a Jira and a Linear import's mapping share (Islestone modules A39e and
 * A40b; Islestone's `JiraMappingEditor.tsx`, sub-phase 5.5b, same licensor; its
 * owner decisions 726, 727 and 738): where the items go, each of the source's
 * statuses as a workflow state of the target team, the type of what has none, the
 * defaults, and "Import again". "Fill in suggestions" adds only what nobody chose,
 * and nothing is kept until the person saves. What only one source maps is its own
 * editor's (`JiraMappingEditor`, `LinearMappingEditor`).
 */
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';

import { refusalText, useProjects, useTeam, useWorkItemTypes } from '@/components/pm/settings/settings-data';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FieldGroup } from '@/components/ui/field-group';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import { WORK_ITEM_PRIORITIES, type CsvDefaults, type CsvTarget } from '@/lib/pm/import/csv-mapping';
import type { JiraMapping } from '@/lib/pm/import/jira-mapping';
import type { LinearMapping } from '@/lib/pm/import/linear-mapping';
import type { WorkImportDto } from '@/lib/pm/import/types';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { Card } from '@inflect/ui/components/ui/card';
import { Heading } from '@inflect/ui/components/ui/typography';

import { importKey } from './ImportCounts';
import { ImportDefaults } from './ImportDefaults';
import { ImportTarget } from './ImportTarget';
import { mappingNeeds, sayMappingNeeds } from './mapping-needs';
import { useImportWrites, useSourceWrites } from './use-imports';

interface ValueRow {
    id: string;
    label: string;
}

/** One of the mapping's maps: each of the source's values, and what it becomes. */
export function ValueMap({ id: mapId, title, description, rows, map, options, unmapped, disabled, onChange }: { /** The start of each field's id. */ id: string; title: string; description?: string; rows: readonly ValueRow[]; map: Readonly<Record<string, string>>; options: ComboboxOption[]; unmapped: string; disabled: boolean; onChange: (map: Record<string, string>) => void }) {
    const t = useTranslations('modules.pm.import');
    if (rows.length === 0) return null;
    return (
        <FieldGroup title={title} description={description} gap="sm">
            {rows.map(({ id, label }, i) => (
                <div key={id} className="grid grid-cols-1 items-center gap-tight md:grid-cols-2">
                    <span className="text-sm">{label}</span>
                    <Combobox
                        id={`${mapId}-${i}`}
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

export type LiveState = NonNullable<ReturnType<typeof useTeam>['data']>['workflowStates'][number];
export type LiveType = NonNullable<ReturnType<typeof useWorkItemTypes>['data']>[number];

/** The live states of the target's team, read once a team is chosen. */
function TeamStates({ teamId, children }: { teamId: string; children: (states: LiveState[]) => ReactNode }) {
    const team = useTeam(teamId);
    return <>{children((team.data?.workflowStates ?? []).filter((s) => !s.archivedAt))}</>;
}

/** Whether only a new project's name or key changed: the states chosen are still its team's. */
const sameTeam = (a: CsvTarget, b: CsvTarget) => a.kind === 'new' && b.kind === 'new' && a.teamId === b.teamId;

/** What the source's own part of the editor is given. */
export interface MappingParts<M> {
    draft: M;
    change: (change: Partial<M>) => void;
    disabled: boolean;
    typeOptions: ComboboxOption[];
    priorityOptions: ComboboxOption[];
    linkOptions: ComboboxOption[];
}

export function TrackerMappingEditor<M extends JiraMapping | LinearMapping>({ imp, initial, parse, statusRows, suggest, children }: {
    imp: WorkImportDto;
    initial: () => M;
    /** The mapping as the server takes it, or null while it is not complete. */
    parse: (draft: M) => M | null;
    statusRows: readonly ValueRow[];
    /** The draft with a suggestion wherever nothing is chosen; a choice made stays. */
    suggest: (draft: M, states: LiveState[], types: LiveType[]) => M;
    children: (parts: MappingParts<M>) => ReactNode;
}) {
    const t = useTranslations('modules.pm.import');
    const toast = useToast();
    const { saveMapping } = useImportWrites(imp.id);
    const [draft, setDraft] = useState(initial);
    const [busy, setBusy] = useState(false);
    const disabled = !imp.viewer.setMapping || busy;
    const kind = imp.sourceKind;
    const own = kind === 'LINEAR' ? 'linear' : 'jira';

    const projects = useProjects();
    const { target } = draft;
    const teamId = target.kind === 'new' ? target.teamId : (projects.data?.find((p) => p.id === target.projectId)?.teamId ?? '');
    const types = useWorkItemTypes();
    const liveTypes = (types.data ?? []).filter((x) => !x.archivedAt);
    const typeOptions: ComboboxOption[] = liveTypes.map((x) => ({ value: x.id, label: x.name }));
    const priorityOptions: ComboboxOption[] = WORK_ITEM_PRIORITIES.map((p) => ({ value: p, label: t(`priority.${p}`) }));
    const linkOptions: ComboboxOption[] = (['BLOCKS', 'RELATES', 'ignore'] as const).map((l) => ({ value: l, label: t(`jira.link.${l}`) }));
    const change = (next: Partial<M>) => setDraft((d) => ({ ...d, ...next }));

    const save = async () => {
        const parsed = parse(draft);
        if (!parsed) {
            toast.error(sayMappingNeeds(t, mappingNeeds(draft, `${own}.defaultType`)));
            return;
        }
        setBusy(true);
        try {
            await saveMapping(parsed, imp.version);
            toast.success(t(importKey(kind, 'mappingSaved')));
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
            <ImportTarget value={target} disabled={disabled} keyHint={t(importKey(kind, 'keyPrefixHint'))} onChange={(next) => setDraft((d) => ({ ...d, target: next, statuses: sameTeam(d.target, next) ? d.statuses : {} }))} />
            {teamId && (
                <TeamStates teamId={teamId}>
                    {(states) => (
                        <>
                            {imp.viewer.setMapping && <Button id={`pm-import-${own}-suggest`} variant="secondary" text={t('jira.suggest')} disabled={disabled || states.length === 0 || !types.data} onClick={() => setDraft((d) => suggest(d, states, liveTypes))} />}
                            <ValueMap
                                id={`pm-import-${own}-statuses`}
                                title={t(`${own}.statuses`)}
                                rows={statusRows}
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
            <FormField label={t(`${own}.defaultType`)} description={t(importKey(kind, 'defaultTypeHint'))} required>
                <Combobox
                    id="pm-import-default-type"
                    disabled={disabled}
                    selected={typeOptions.find((o) => o.value === draft.defaultTypeId) ?? null}
                    setSelected={(o) => o && setDraft((d) => ({ ...d, defaultTypeId: o.value }))}
                    options={typeOptions}
                    caret
                    buttonProps={{ 'aria-label': t(`${own}.defaultType`) }}
                />
            </FormField>
            {children({ draft, change, disabled, typeOptions, priorityOptions, linkOptions })}
            <ImportDefaults kind={kind} value={draft.defaults} disabled={disabled} priorityOptions={priorityOptions} onChange={(next: CsvDefaults) => setDraft((d) => ({ ...d, defaults: { ...d.defaults, ...next } }))} />
            {imp.viewer.setMapping && <Button id="pm-import-save-mapping" variant="secondary" text={t('saveMapping')} disabled={busy} loading={busy} onClick={() => void save()} />}
        </Card>
    );
}

/** "Import again": a new import of the same Jira project or Linear team, naming this one, whose mapping comes along. */
export function TrackerImportAgain({ imp }: { imp: WorkImportDto }) {
    const t = useTranslations('modules.pm.import');
    const toast = useToast();
    const router = useRouter();
    const tenantHref = useTenantHref();
    const { createImport } = useSourceWrites();
    const [busy, setBusy] = useState(false);
    const { jira, linear } = imp;
    const from = jira ?? linear;
    if (!from?.sourceId || from.sourceRemoved) return null;
    const { sourceId } = from;
    const again = async () => {
        setBusy(true);
        try {
            const of = jira ? { projectKey: jira.catalogue.project.key, jql: jira.jql } : { teamId: linear!.catalogue.team.id };
            const created = await createImport({ sourceId, ...of, previousImportId: imp.id });
            router.push(tenantHref(`/admin/pm/import/${created.id}`));
        } catch (err) {
            toast.error(refusalText(err, t('actFailed')));
        } finally {
            setBusy(false);
        }
    };
    return <Button id="pm-import-again" variant="secondary" text={t('importAgain')} disabled={busy} loading={busy} onClick={() => void again()} />;
}
