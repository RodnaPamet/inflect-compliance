'use client';

/**
 * A Jira import's mapping (Islestone module A39e; Islestone's
 * `JiraMappingEditor.tsx`, sub-phase 5.5b, same licensor; its owner decisions 726
 * and 727): beside what every tracker's import maps (`TrackerMapping.tsx`), each
 * issue type as a work item type, each priority as one of the module's five, and
 * each link type as Blocks, Relates or nothing. A status's suggestion is the same
 * name, else the state of its category. Loaded with a Jira import's page alone.
 */
import { useTranslations } from 'next-intl';

import { foldValue } from '@/lib/pm/import/csv-mapping';
import { JiraMappingSchema, suggestJiraLinks, suggestJiraPriorities, suggestJiraStatuses, suggestJiraTypes, type JiraMapping } from '@/lib/pm/import/jira-mapping';
import type { JiraImportView, WorkImportDto } from '@/lib/pm/import/types';

import { TrackerMappingEditor, ValueMap } from './TrackerMapping';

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

export function JiraMappingEditor({ imp }: { imp: WorkImportDto }) {
    const t = useTranslations('modules.pm.import');
    const { catalogue } = imp.jira!;
    return (
        <TrackerMappingEditor<JiraMapping>
            imp={imp}
            initial={() => initialMapping(imp.jira!)}
            parse={(draft) => JiraMappingSchema.safeParse(draft).data ?? null}
            statusRows={catalogue.statuses.map((s) => ({ id: s.id, label: t('jira.statusLabel', { name: s.name, category: t(`jira.category.${s.category}`) }) }))}
            suggest={(d, states, types) => ({
                ...d,
                statuses: { ...suggestJiraStatuses(catalogue.statuses, states), ...d.statuses },
                types: { ...suggestJiraTypes(catalogue.types, types), ...d.types },
                priorities: { ...suggestJiraPriorities(catalogue.priorities), ...d.priorities },
                links: { ...suggestJiraLinks(catalogue.linkTypes), ...d.links },
            })}
        >
            {({ draft, change, disabled, typeOptions, priorityOptions, linkOptions }) => (
                <>
                    <ValueMap id="pm-import-jira-types" title={t('jira.types')} rows={catalogue.types.map((x) => ({ id: x.id, label: x.name }))} map={draft.types} options={typeOptions} unmapped={t('jira.unmappedType')} disabled={disabled} onChange={(types) => change({ types })} />
                    <ValueMap
                        id="pm-import-jira-priorities"
                        title={t('jira.priorities')}
                        rows={catalogue.priorities.map((p) => ({ id: foldValue(p), label: p }))}
                        map={draft.priorities}
                        options={priorityOptions}
                        unmapped={t('unmapped.priority')}
                        disabled={disabled}
                        onChange={(next) => change({ priorities: next as JiraMapping['priorities'] })}
                    />
                    <ValueMap
                        id="pm-import-jira-links"
                        title={t('jira.links')}
                        description={t('jira.linksHint')}
                        rows={catalogue.linkTypes.map((l) => ({ id: l.id, label: t('jira.linkLabel', { name: l.name, outward: l.outward }) }))}
                        map={draft.links}
                        options={linkOptions}
                        unmapped={t('jira.link.ignore')}
                        disabled={disabled}
                        onChange={(next) => change({ links: next as JiraMapping['links'] })}
                    />
                </>
            )}
        </TrackerMappingEditor>
    );
}
