'use client';

/**
 * The agent builder, the page's body (Inflect Business P11.3c2b; U25): the
 * held modules' templates, each a starting point the person edits, a way to
 * describe the job from nothing, and the workspace's builder agents, each
 * with what it needs next. An agent opens in a sheet; building one is a
 * dialog. Nothing here grants anything by itself: the dialog saves a version
 * that a second person approves, and every tool is granted by the register's
 * own checks.
 *
 * The list is the builder route (`GET /admin/agent-builder`); the first
 * answer is the server's.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { ChevronRight, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { BehaviourFormModal } from './BehaviourFormModal';
import { BuilderAgentSheet } from './BuilderAgentSheet';
import {
    BUILDER_PATH,
    NEXT_STEP_VARIANT,
    emptyForm,
    formFromTemplate,
    templateMessagePath,
    type BuilderForm,
    type BuilderTemplateWire,
    type BuilderWire,
} from './agent-builder-ui';

type Notice = { variant: 'success' | 'warning'; text: string };

export function AgentBuilderClient({ initial }: { initial: BuilderWire }) {
    const t = useTranslations('admin');
    const tt = useTranslations('agentTemplates');
    const { data, error, mutate } = useTenantSWR<BuilderWire>(BUILDER_PATH, { fallbackData: initial });
    const [building, setBuilding] = useState<BuilderForm | null>(null);
    const [openId, setOpenId] = useState<string | null>(null);
    const [notice, setNotice] = useState<Notice | null>(null);
    const builder = data ?? initial;
    const noTools = builder.tools.length === 0;

    const templateTitle = (template: BuilderTemplateWire) => {
        const path = templateMessagePath(template.key);
        return path ? tt(`${path}.title` as Parameters<typeof tt>[0]) : template.name;
    };
    const templateDescription = (template: BuilderTemplateWire) => {
        const path = templateMessagePath(template.key);
        return path ? tt(`${path}.description` as Parameters<typeof tt>[0]) : '';
    };

    return (
        <div className="space-y-section">
            {error && !data ? (
                <InlineNotice variant="error" id="agent-builder-error">
                    {t('agentBuilder.loadFailed')}
                </InlineNotice>
            ) : notice ? (
                <InlineNotice variant={notice.variant} id="agent-builder-notice">
                    {notice.text}
                </InlineNotice>
            ) : null}

            {noTools ? (
                <InlineNotice variant="info" id="agent-builder-no-tools">
                    {t('agentBuilder.noToolsHint')}
                </InlineNotice>
            ) : (
                <section className="space-y-default" aria-labelledby="agent-builder-start-heading">
                    <div className="flex flex-wrap items-center justify-between gap-default">
                        <Heading level={2} id="agent-builder-start-heading">
                            {t('agentBuilder.startHeading')}
                        </Heading>
                        <Button
                            variant="secondary"
                            icon={<Plus />}
                            id="agent-builder-describe"
                            onClick={() => {
                                setNotice(null);
                                setBuilding(emptyForm(builder.skills));
                            }}
                        >
                            {t('agentBuilder.describe')}
                        </Button>
                    </div>
                    {builder.templates.length === 0 ? (
                        <p className="text-sm text-content-muted">{t('agentBuilder.noTemplatesHint')}</p>
                    ) : (
                        <ul className="grid gap-default md:grid-cols-2" id="agent-builder-templates">
                            {builder.templates.map((template) => (
                                <ShadedRow as="li" key={template.key} className="space-y-tight">
                                    <span className="block font-semibold text-content-default">{templateTitle(template)}</span>
                                    <span className="block text-sm text-content-muted">{templateDescription(template)}</span>
                                    <span className="block font-mono text-xs text-content-subtle">{template.toolNames.join(', ')}</span>
                                    <Button
                                        variant="secondary"
                                        size="sm"
                                        id={`agent-builder-use-${template.key.replace(':', '-')}`}
                                        onClick={() => {
                                            setNotice(null);
                                            setBuilding(formFromTemplate(template, builder.tools, templateTitle(template), builder.skills));
                                        }}
                                    >
                                        {t('agentBuilder.useTemplate')}
                                    </Button>
                                </ShadedRow>
                            ))}
                        </ul>
                    )}
                </section>
            )}

            <section className="space-y-default" aria-labelledby="agent-builder-agents-heading">
                <Heading level={2} id="agent-builder-agents-heading">
                    {t('agentBuilder.agentsHeading')}
                </Heading>
                {builder.truncated && (
                    <InlineNotice variant="info" id="agent-builder-truncated">
                        {t('agentBuilder.truncated')}
                    </InlineNotice>
                )}
                {builder.agents.length === 0 ? (
                    <EmptyState title={t('agentBuilder.noAgents')} description={t('agentBuilder.noAgentsHint')} />
                ) : (
                    <ul className="space-y-compact" id="agent-builder-agents">
                        {builder.agents.map((agent) => (
                            <ShadedRow as="li" key={agent.id} padding="none">
                                <button
                                    type="button"
                                    className="flex w-full flex-wrap items-center gap-default p-3 text-left text-sm"
                                    id={`agent-builder-open-${agent.id}`}
                                    onClick={() => {
                                        setNotice(null);
                                        setOpenId(agent.id);
                                    }}
                                >
                                    <span className="min-w-0 flex-1 space-y-tight">
                                        <span className="block font-semibold text-content-default">{agent.name}</span>
                                        <span className="block text-content-muted">
                                            {t(`agentBuilder.nextStepBody.${agent.nextStep}` as Parameters<typeof t>[0])}
                                        </span>
                                        <span className="block font-mono text-xs text-content-subtle">{agent.toolNames.join(', ')}</span>
                                    </span>
                                    <StatusBadge variant={NEXT_STEP_VARIANT[agent.nextStep]} size="sm">
                                        {t(`agentBuilder.nextStep.${agent.nextStep}` as Parameters<typeof t>[0])}
                                    </StatusBadge>
                                    <ChevronRight className="size-4 text-content-muted" aria-hidden="true" />
                                </button>
                            </ShadedRow>
                        ))}
                    </ul>
                )}
            </section>

            {building && (
                <BehaviourFormModal
                    mode="build"
                    agentId={null}
                    initialForm={building}
                    tools={builder.tools}
                    onClose={() => setBuilding(null)}
                    onSaved={(agentId) => {
                        setBuilding(null);
                        setNotice({ variant: 'success', text: t('agentBuilder.built') });
                        void mutate();
                        if (agentId) setOpenId(agentId);
                    }}
                />
            )}
            {openId && (
                <BuilderAgentSheet
                    agentId={openId}
                    tools={builder.tools}
                    skills={builder.skills ?? []}
                    onClose={() => setOpenId(null)}
                    onChanged={() => void mutate()}
                />
            )}
        </div>
    );
}
