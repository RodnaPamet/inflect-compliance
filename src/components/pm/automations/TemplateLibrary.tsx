'use client';

/**
 * The template library (Islestone module A35e; Islestone's
 * `TemplateLibrary.tsx`, sub-phase 5.1b, same licensor): rules to start from, by
 * category. Choosing one opens the builder filled with it; nothing is saved
 * until the person saves the rule. Loaded when it is opened.
 */
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { ShadedRow } from '@/components/ui/shaded-row';
import { TEXT_PLACEHOLDERS, type RuleDraft } from '@/lib/pm/automation/rule-draft';
import { AUTOMATION_TEMPLATE_CATEGORIES, AUTOMATION_TEMPLATES, draftFromTemplate } from '@/lib/pm/automation/templates';
import { Heading } from '@inflect/ui/components/ui/typography';

import { closing } from './builder/closing';

export function TemplateLibrary({ channels, agents, questionTypeIds, onClose, onChoose }: { /** The viewer may point a rule at a Slack channel; without it, no template that asks for one is offered. */ channels: boolean; /** The same for handing work to an agent. */ agents: boolean; /** The types that have an answer; without one, no template for questions is offered. */ questionTypeIds: readonly string[]; onClose: () => void; onChoose: (draft: RuleDraft) => void }) {
    const t = useTranslations('modules.pm.automations.templates');
    const offered = AUTOMATION_TEMPLATES.filter((template) => (channels || !template.asksChannel) && (agents || !template.asksAgent) && (questionTypeIds.length > 0 || !template.forQuestions));
    const categories = AUTOMATION_TEMPLATE_CATEGORIES.filter((category) => offered.some((template) => template.category === category));
    return (
        <Modal showModal setShowModal={closing(onClose)} title={t('title')} size="lg">
            <Modal.Header title={t('title')} description={t('description')} />
            <Modal.Body>
                <div className="space-y-section" data-testid="pm-automation-templates">
                    {categories.map((category) => (
                        <section key={category} aria-labelledby={`pm-automation-templates-${category}`} className="space-y-default">
                            <Heading level={3} as="h2" id={`pm-automation-templates-${category}`}>
                                {t(`categories.${category}`)}
                            </Heading>
                            <ul className="space-y-default">
                                {offered.filter((template) => template.category === category).map((template) => {
                                    const name = t(`items.${template.id}.name`);
                                    const description = t(`items.${template.id}.description`);
                                    return (
                                        <ShadedRow as="li" key={template.id} className="flex items-start justify-between gap-default">
                                            <div className="space-y-tight">
                                                <p className="text-sm font-medium text-content-emphasis">{name}</p>
                                                <p className="text-sm text-content-muted">{description}</p>
                                            </div>
                                            <Button variant="secondary" text={t('use')} aria-label={t('useNamed', { name })} onClick={() => onChoose(draftFromTemplate(template, { name, description, text: t(`items.${template.id}.text`, TEXT_PLACEHOLDERS) }, questionTypeIds))} />
                                        </ShadedRow>
                                    );
                                })}
                            </ul>
                        </section>
                    ))}
                </div>
            </Modal.Body>
        </Modal>
    );
}
