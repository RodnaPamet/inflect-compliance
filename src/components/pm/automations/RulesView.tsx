'use client';

/**
 * The Automations page's Rules tab (Islestone modules A35e and A36d; Islestone's
 * `RulesView.tsx`, sub-phases 5.1b and 5.1c, same licensor): every live rule with
 * its trigger, action, project, who made it, its status and its last execution,
 * filtered by status, trigger, action and project and searched by name. A name
 * opens the rule's sheet (`?rule=<id>`, where the bells about a rule lead). "Rule"
 * opens the builder and "Templates" the template library, both only for a viewer the
 * server says may make rules.
 * "List / Flow", kept in the address as `?view=flow`, shows the same filtered rules
 * as cards and arrows (`RuleFlowView`, loaded on demand).
 */
import { CircleDot, Folder, Plus, Workflow, Zap } from 'lucide-react';
import { useTranslations } from 'next-intl';
import dynamic from 'next/dynamic';
import { useMemo, useState } from 'react';

import { EntityListPage, type EntityListPageTable } from '@/components/layout/EntityListPage';
import { ProjectName } from '@/components/pm/projects/access/PrivateMark';
import { WIDE_CELL } from '@/components/pm/wide-cell';
import { useWorkConfig } from '@/components/pm/work-items/data/use-work-config';
import { TruncationBanner } from '@/components/ui/TruncationBanner';
import { Button } from '@/components/ui/button';
import { createFilterDefs, FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { createColumns } from '@/components/ui/table';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { AUTOMATION_ACTION_TYPES } from '@/lib/pm/automation/action-config';
import { AUTOMATION_EVENT_NAMES } from '@/lib/pm/automation/events';
import type { RuleDraft } from '@/lib/pm/automation/rule-draft';
import type { AutomationPageAffordances, AutomationRuleData } from '@/lib/pm/automation/types';
import { typeShowsAnswer } from '@/lib/pm/work-items/question-preset';
import { formatDateTime } from '@inflect/ui/lib/format-date';

import { AutomationsTabs, RuleStatusBadge, useOpenInAddress } from './automation-parts';
import { RuleFlowView } from './RuleFlowView';
import { actionWords, statusKey, triggerWords } from './rule-words';
import { useAutomationRules } from './use-automations';
import { HANDS_TO_AGENTS, MANAGES_WEBHOOKS, useRuleNames } from './use-rule-names';

const RuleSheet = dynamic(() => import('./RuleSheet').then((m) => m.RuleSheet), { ssr: false });
const RuleBuilderModal = dynamic(() => import('./builder/RuleBuilderModal').then((m) => m.RuleBuilderModal), { ssr: false });
const TemplateLibrary = dynamic(() => import('./TemplateLibrary').then((m) => m.TemplateLibrary), { ssr: false });

const STATUS_FILTER = ['ENABLED', 'held', 'DISABLED', 'DRAFT'] as const;
/** The project filter's value for the workspace's own rules. */
const WORKSPACE = 'workspace';

function useRuleFilterDefs() {
    const tDefs = useTranslations('modules.pm.automations');
    const { projects } = useWorkConfig();
    return useMemo(
        () =>
            createFilterDefs({
                status: { label: tDefs('filters.status'), icon: CircleDot, multiple: true, options: STATUS_FILTER.map((s) => ({ value: s, label: tDefs(`status.${s}`) })) },
                trigger: { label: tDefs('filters.trigger'), icon: Zap, multiple: true, options: AUTOMATION_EVENT_NAMES.map((e) => ({ value: e, label: tDefs(`events.${e}`) })) },
                action: { label: tDefs('filters.action'), icon: Workflow, multiple: true, options: AUTOMATION_ACTION_TYPES.map((a) => ({ value: a, label: tDefs(`actions.${a}`) })) },
                project: {
                    label: tDefs('filters.project'),
                    icon: Folder,
                    multiple: true,
                    options: [{ value: WORKSPACE, label: tDefs('scopeWorkspace') }, ...projects.filter((p) => !p.archived).map((p) => ({ value: p.id, label: p.name }))],
                },
            }),
        [tDefs, projects],
    );
}

export interface RulesViewProps {
    affordances: AutomationPageAffordances;
    /** Whether the page holds the view configuration the builder's choosers read. */
    configured: boolean;
    serverFilters?: Record<string, string>;
}

export function RulesView({ serverFilters, ...props }: RulesViewProps) {
    const defs = useRuleFilterDefs();
    const filterCtx = useFilterContext(defs.filters, defs.filterKeys, { serverFilters });
    return (
        <FilterProvider value={filterCtx}>
            <RulesList {...props} filterDefs={defs.filters} />
        </FilterProvider>
    );
}

/** What the builder opens on: a rule to change, a template's draft, or nothing yet. */
export type BuilderTarget = { mode: 'create'; draft?: RuleDraft } | { mode: 'edit'; rule: AutomationRuleData };

function RulesList({ affordances, configured, filterDefs }: Omit<RulesViewProps, 'serverFilters'> & { filterDefs: ReturnType<typeof createFilterDefs>['filters'] }) {
    const t = useTranslations('modules.pm.automations');
    const { state, search } = useFilters();
    const { types, fieldSetEntries, projects } = useWorkConfig();
    const { data, error, isLoading } = useAutomationRules();
    const rules = useMemo(() => data?.rules ?? [], [data]);
    const privateIds = useMemo(() => new Set(projects.flatMap((p) => (p.isPrivate ? [p.id] : []))), [projects]);
    const names = useRuleNames(rules, { webhooks: affordances.heldKeys.includes(MANAGES_WEBHOOKS), channels: affordances.chatChannels });
    const [openRuleId, setOpenRule] = useOpenInAddress('rule');
    const [view, setView] = useOpenInAddress('view');
    // Anything else in the address is the list.
    const flow = view === 'flow';
    const [builder, setBuilder] = useState<BuilderTarget | null>(null);
    const [library, setLibrary] = useState(false);

    const shown = useMemo(() => {
        const sought = search.trim().toLowerCase();
        const passes = (key: string, value: string) => !state[key]?.length || state[key].includes(value);
        return rules.filter((r) => r.name.toLowerCase().includes(sought) && passes('status', statusKey(r)) && passes('trigger', r.triggerEvent) && passes('action', r.actionType) && passes('project', r.projectId ?? WORKSPACE));
    }, [rules, search, state]);

    const columns = useMemo(
        () =>
            createColumns<AutomationRuleData>([
                {
                    id: 'name',
                    header: t('col.name'),
                    cell: ({ row }) => (
                        <button type="button" className={`text-left text-content-emphasis hover:underline ${WIDE_CELL}`} onClick={() => setOpenRule(row.original.id)}>
                            {row.original.name}
                        </button>
                    ),
                },
                { id: 'trigger', header: t('col.trigger'), cell: ({ row }) => <span className={WIDE_CELL}>{triggerWords(t, row.original.triggerEvent)}</span> },
                { id: 'action', header: t('col.action'), cell: ({ row }) => <span className={WIDE_CELL}>{actionWords(t, row.original, names)}</span> },
                { id: 'scope', header: t('col.scope'), cell: ({ row }) => (row.original.projectId ? <ProjectName isPrivate={privateIds.has(row.original.projectId)}>{names.project(row.original.projectId) ?? t('words.unknown')}</ProjectName> : t('scopeWorkspace')) },
                { id: 'createdBy', header: t('col.createdBy'), cell: ({ row }) => names.person(row.original.createdByUserId) ?? t('formerMember') },
                { id: 'status', header: t('col.status'), cell: ({ row }) => <RuleStatusBadge status={statusKey(row.original)} /> },
                { id: 'lastExecuted', header: t('col.lastExecuted'), cell: ({ row }) => formatDateTime(row.original.lastExecutedAt, t('never')) },
            ]),
        [t, names, privateIds, setOpenRule],
    );

    const table: EntityListPageTable<AutomationRuleData> = {
        data: shown,
        columns,
        loading: isLoading,
        error: error ? t('loadFailed') : undefined,
        getRowId: (r) => r.id,
        selectionEnabled: false,
        emptyState: rules.length > 0 ? t('emptyFiltered') : affordances.manage ? t('emptyManage') : t('empty'),
        resourceName: (plural: boolean) => (plural ? t('resourcePlural') : t('resource')),
        'data-testid': 'pm-automation-rules-table',
    };
    const flowBody = error ? (
        <p role="alert" className="text-sm text-content-error">
            {t('loadFailed')}
        </p>
    ) : isLoading ? (
        <p className="text-sm text-content-muted">{t('loading')}</p>
    ) : (
        <RuleFlowView shown={shown} rules={rules} manage={affordances.manage} heldKeys={affordances.heldKeys} names={names} onOpenRule={setOpenRule} onShowList={() => setView(null)} />
    );

    return (
        <EntityListPage<AutomationRuleData>
            header={{
                title: t('title'),
                description: t('description'),
                actions: (
                    <div className="flex flex-wrap items-center gap-tight">
                        <ToggleGroup
                            ariaLabel={t('view.label')}
                            options={[
                                { value: 'list', label: t('view.list'), id: 'pm-automation-view-list' },
                                { value: 'flow', label: t('view.flow'), id: 'pm-automation-view-flow' },
                            ]}
                            selected={flow ? 'flow' : 'list'}
                            selectAction={(v) => setView(v === 'flow' ? 'flow' : null)}
                        />
                        {affordances.manage && configured && (
                            <>
                                <Button variant="secondary" text={t('templatesButton')} onClick={() => setLibrary(true)} />
                                <Button id="pm-new-automation-rule-btn" variant="primary" icon={<Plus className="size-4" aria-hidden />} text={t('newRule')} onClick={() => setBuilder({ mode: 'create' })} />
                            </>
                        )}
                    </div>
                ),
            }}
            kpis={<AutomationsTabs />}
            banner={data?.truncated ? <TruncationBanner truncated cap={rules.length} hint={false} /> : undefined}
            filters={{ defs: filterDefs, searchId: 'pm-automation-rules-search', searchPlaceholder: t('searchPlaceholder') }}
            {...(flow ? { body: flowBody } : { table })}
        >
            {/* The builder takes the sheet's place while it is open, so the two never stack. */}
            {openRuleId && !builder && (
                <RuleSheet
                    key={openRuleId}
                    ruleId={openRuleId}
                    listed={rules.find((r) => r.id === openRuleId) ?? null}
                    rules={rules}
                    affordances={affordances}
                    canBuild={affordances.manage && configured}
                    onClose={() => setOpenRule(null)}
                    onOpenRule={setOpenRule}
                    onEdit={(rule) => setBuilder({ mode: 'edit', rule })}
                />
            )}
            {builder && (
                <RuleBuilderModal
                    target={builder}
                    rules={rules}
                    heldKeys={affordances.heldKeys}
                    chatChannels={affordances.chatChannels}
                    onClose={() => setBuilder(null)}
                    onSaved={(rule) => {
                        setBuilder(null);
                        setOpenRule(rule.id);
                    }}
                />
            )}
            {library && (
                <TemplateLibrary
                    channels={affordances.chatChannels}
                    agents={affordances.heldKeys.includes(HANDS_TO_AGENTS)}
                    questionTypeIds={types.filter((type) => typeShowsAnswer(fieldSetEntries, type.id)).map((type) => type.id)}
                    onClose={() => setLibrary(false)}
                    onChoose={(draft) => {
                        setLibrary(false);
                        setBuilder({ mode: 'create', draft });
                    }}
                />
            )}
        </EntityListPage>
    );
}
