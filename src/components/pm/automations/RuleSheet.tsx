'use client';

/**
 * A rule's sheet (Islestone modules A35e, A36c and 6.3d; Islestone's `RuleSheet.tsx`,
 * sub-phases 5.1b and 5.1d, same licensor): its configuration in words, when a rule
 * of its own schedule runs next, its hold and why, "Turn on again", its Next and
 * Otherwise rules, what it runs as, what it asks an agent and with whose rights
 * that agent works, who made and last changed it, and its newest executions.
 * "Test", which writes nothing, is every reader's. Edit, turning on and off, "Run now" on a work item and Archive
 * (through the undo toast) are for a viewer the server says may make rules.
 * Loaded when a rule is opened.
 */
import { useTranslations } from 'next-intl';
import { useState, type FormEvent, type ReactNode } from 'react';

import { TextLink } from '@/components/pm/links';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';
import { Input } from '@/components/ui/input';
import { Sheet } from '@/components/ui/sheet';
import { TextButton } from '@/components/ui/text-link';
import { apiGet } from '@/lib/api-client';
import { parseActionConfig } from '@/lib/pm/automation/action-config';
import { actionKeysFor } from '@/lib/pm/automation/action-keys';
import { keyName } from '@/lib/pm/automation/rule-draft';
import { triggerHasItem, triggerRunsOnItem } from '@/lib/pm/automation/trigger-item';
import { AUTOMATION_PAGES, type AutomationDryRunData, type AutomationPageAffordances, type AutomationRuleData } from '@/lib/pm/automation/types';
import { ApiClientError } from '@/lib/pm/data/api-client';
import type { WorkItemByKey } from '@/lib/pm/work-items/types';
import { useTenantApiUrl, useTenantHref } from '@/lib/tenant-context-provider';
import { Heading } from '@inflect/ui/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';

import { ExecutionStatusBadge, RuleStatusBadge, useReasonWords } from './automation-parts';
import { actionWords, conditionCount, filterWords, keyWords, scheduleWords, statusKey, triggerWords } from './rule-words';
import { automationRefusal, useAutomationRule, useAutomationWrites, useRecentExecutions } from './use-automations';
import { MANAGES_WEBHOOKS, useRuleNames } from './use-rule-names';

export interface RuleSheetProps {
    ruleId: string;
    /** The rule as the list holds it, shown while the rule itself is read. */
    listed: AutomationRuleData | null;
    rules: readonly AutomationRuleData[];
    affordances: AutomationPageAffordances;
    /** The viewer may make rules and the page holds what the builder needs. */
    canBuild: boolean;
    onClose: () => void;
    onOpenRule: (id: string) => void;
    onEdit: (rule: AutomationRuleData) => void;
}

export function RuleSheet({ ruleId, listed, onClose, ...rest }: RuleSheetProps) {
    const t = useTranslations('modules.pm.automations');
    const read = useAutomationRule(ruleId);
    const rule = read.data ?? listed;
    const title = rule?.name ?? t('sheet.title');
    return (
        <Sheet open onOpenChange={(next: boolean) => !next && onClose()} title={title} size="lg">
            <Sheet.Header title={title} />
            <Sheet.Body>
                <div className="space-y-section" data-testid="pm-automation-rule-sheet">
                    {rule ? (
                        <RuleDetails rule={rule} onGone={onClose} {...rest} />
                    ) : read.error ? (
                        <p role="alert" className="text-sm text-content-error">
                            {t('sheet.notFound')}
                        </p>
                    ) : (
                        <p className="text-sm text-content-muted">{t('loading')}</p>
                    )}
                </div>
            </Sheet.Body>
        </Sheet>
    );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
    return (
        <>
            <dt className="text-content-muted">{label}</dt>
            <dd>{children}</dd>
        </>
    );
}

function RuleDetails({ rule, rules, affordances, canBuild, onOpenRule, onEdit, onGone }: Omit<RuleSheetProps, 'ruleId' | 'listed' | 'onClose'> & { rule: AutomationRuleData; onGone: () => void }) {
    const t = useTranslations('modules.pm.automations');
    const toast = useToast();
    const writes = useAutomationWrites();
    const names = useRuleNames(rules, { webhooks: affordances.heldKeys.includes(MANAGES_WEBHOOKS), channels: affordances.chatChannels });
    const [busy, setBusy] = useState(false);
    const action = parseActionConfig(rule.actionType, rule.actionConfig);
    const keys = action ? actionKeysFor(action).map(keyName) : [];
    const filters = filterWords(t, rule.triggerFilter, names);
    const conditions = conditionCount(rule.conditions);
    const schedule = scheduleWords(t, rule);
    const mayChange = affordances.manage && rule.status !== 'ARCHIVED';
    const on = rule.status === 'ENABLED';

    const setStatus = async (status: 'ENABLED' | 'DISABLED') => {
        setBusy(true);
        try {
            await writes.setStatus(rule, status);
            toast.success(t(status === 'DISABLED' ? 'writes.turnedOff' : rule.actionType === 'HAND_TO_AGENT' ? 'writes.turnedOnAgent' : 'writes.turnedOn'));
        } catch (err) {
            toast.error(automationRefusal(err, t('writes.failed')));
        } finally {
            setBusy(false);
        }
    };
    const ruleLink = (id: string) => (
        <TextButton className="max-w-full text-left wrap-anywhere" onClick={() => onOpenRule(id)}>
            {names.rule(id) ?? t('words.unknown')}
        </TextButton>
    );
    const byAt = (userId: string, at: string) => t('sheet.byAt', { name: names.person(userId) ?? t('formerMember'), at: formatDateTime(at) });

    return (
        <>
            <section aria-label={t('sheet.summary')} className="space-y-default">
                <div className="flex flex-wrap items-center gap-tight">
                    <RuleStatusBadge status={statusKey(rule)} />
                    <span className="text-sm text-content-muted">{rule.projectId ? (names.project(rule.projectId) ?? t('words.unknown')) : t('scopeWorkspace')}</span>
                </div>
                {rule.held && (
                    <div role="status" className="space-y-tight rounded-md border border-border-subtle p-3 text-sm" data-testid="pm-automation-rule-hold">
                        <p className="font-medium text-content-warning">{t('sheet.heldSince', { at: formatDateTime(rule.held.at) })}</p>
                        {/* What such a rule needs is an agent and a person's right to hand it work, not a state or a label. */}
                        <p>{t(`hold.${rule.held.reason === 'SETTING_GONE' && rule.actionType === 'HAND_TO_AGENT' ? 'AGENT_GONE' : rule.held.reason}`)}</p>
                        {mayChange && <Button variant="secondary" loading={busy} text={t('sheet.turnOnAgain')} onClick={() => void setStatus('ENABLED')} />}
                    </div>
                )}
                {rule.description && <p className="text-sm">{rule.description}</p>}
                <dl className="grid grid-cols-1 gap-tight text-sm sm:grid-cols-[max-content_1fr] sm:gap-x-default">
                    <Fact label={t('sheet.when')}>
                        <p>{triggerWords(t, rule.triggerEvent)}</p>
                        {schedule && <p>{schedule}</p>}
                        {/* A held rule runs nothing, so it has no next time to name. */}
                        {rule.nextFireAt && on && !rule.held && <p className="text-content-muted">{t('sheet.nextFire', { at: formatDateTime(rule.nextFireAt) })}</p>}
                        {filters.length > 0 && (
                            <ul className="list-disc pl-5 text-content-muted" aria-label={t('sheet.filter')}>
                                {filters.map((words, i) => (
                                    <li key={i}>{words}</li>
                                ))}
                            </ul>
                        )}
                    </Fact>
                    {conditions > 0 && <Fact label={t('sheet.if')}>{t('sheet.conditions', { count: conditions })}</Fact>}
                    <Fact label={t('sheet.then')}>
                        <p>{actionWords(t, rule, names)}</p>
                        {rule.agent?.name && !rule.agent.ready && <p className="text-content-warning">{t('sheet.agentNotReady')}</p>}
                    </Fact>
                    {action?.actionType === 'HAND_TO_AGENT' && (
                        <Fact label={t('sheet.asksAgent')}>
                            <p className="wrap-anywhere whitespace-pre-wrap">{action.config.text}</p>
                        </Fact>
                    )}
                    {rule.nextRuleId && (
                        <Fact label={t('sheet.next')}>
                            {ruleLink(rule.nextRuleId)}
                            {rule.nextRuleDelayMinutes > 0 && <span className="text-content-muted"> {t('sheet.after', { minutes: rule.nextRuleDelayMinutes })}</span>}
                        </Fact>
                    )}
                    {rule.elseRuleId && <Fact label={t('sheet.otherwise')}>{ruleLink(rule.elseRuleId)}</Fact>}
                    <Fact label={t('sheet.runsAs')}>
                        <p>{t('builder.runsAsAutomation')}</p>
                        <p className="text-content-muted">{keys.length > 0 ? t('builder.keys', { keys: keyWords(t, keys) }) : t('builder.keysReadOnly')}</p>
                        {rule.asksAsUserId && <p>{t('sheet.agentRights', { name: names.person(rule.asksAsUserId) ?? t('formerMember') })}</p>}
                    </Fact>
                    <Fact label={t('sheet.createdBy')}>{byAt(rule.createdByUserId, rule.createdAt)}</Fact>
                    <Fact label={t('sheet.changedBy')}>{byAt(rule.updatedByUserId, rule.updatedAt)}</Fact>
                </dl>
                {mayChange && (
                    <div className="flex flex-wrap gap-tight">
                        {canBuild && <Button variant="secondary" text={t('sheet.edit')} onClick={() => onEdit(rule)} />}
                        {!rule.held && <Button variant="secondary" loading={busy} text={on ? t('sheet.turnOff') : t('sheet.turnOn')} onClick={() => void setStatus(on ? 'DISABLED' : 'ENABLED')} />}
                        <Button
                            variant="destructive"
                            text={t('sheet.archive')}
                            onClick={() => {
                                writes.archive(rule);
                                onGone();
                            }}
                        />
                    </div>
                )}
            </section>
            {rule.status !== 'ARCHIVED' && <ItemTools rule={rule} manage={affordances.manage} filtered={filters.length > 0} />}
            <RecentExecutions ruleId={rule.id} />
        </>
    );
}

/** "Test" (every reader) and "Run now" (who makes rules), over a work item named by its key. */
function ItemTools({ rule, manage, filtered }: { rule: AutomationRuleData; manage: boolean; filtered: boolean }) {
    const t = useTranslations('modules.pm.automations');
    const writes = useAutomationWrites();
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const [key, setKey] = useState('');
    const [result, setResult] = useState<{ said: AutomationDryRunData; named: boolean } | null>(null);
    const [problem, setProblem] = useState<string | null>(null);
    const [busy, setBusy] = useState<'test' | 'run' | null>(null);
    const hasItem = triggerHasItem(rule.triggerEvent);
    const canRun = manage && rule.status === 'ENABLED' && !rule.held && triggerRunsOnItem(rule.triggerEvent);
    const typed = key.trim().toUpperCase();

    /** The typed item's id; `null` when there is none the viewer can see. */
    const findItem = async (): Promise<string | null> => {
        try {
            return (await apiGet<WorkItemByKey>(apiUrl(`/pm/work-items/by-key/${encodeURIComponent(typed)}`))).item.id;
        } catch (err) {
            if (err instanceof ApiClientError && err.status === 404) return null;
            throw err;
        }
    };
    const act = async (what: 'test' | 'run', send: (itemId: string | null) => Promise<void>) => {
        setProblem(null);
        // An answer about another item, or from before the rule was changed, is none to this question.
        setResult(null);
        setBusy(what);
        try {
            const itemId = typed ? await findItem() : null;
            if (typed && !itemId) setProblem(t('tools.itemMissing', { key: typed }));
            else await send(itemId);
        } catch (err) {
            setProblem(automationRefusal(err, t('tools.failed')));
        } finally {
            setBusy(null);
        }
    };
    const test = (e: FormEvent) => {
        e.preventDefault();
        void act('test', async (itemId) => setResult({ said: await writes.dryRun(rule.id, itemId ? { workItemId: itemId } : {}), named: itemId !== null }));
    };
    const run = () =>
        void act('run', async (itemId) => {
            if (!itemId) return setProblem(t('tools.nameItem'));
            await writes.runNow(rule.id, itemId);
            toast.success(t('tools.queued'));
        });

    return (
        <section aria-labelledby="pm-automation-tools" className="space-y-default">
            <Heading level={2} id="pm-automation-tools">
                {t('tools.heading')}
            </Heading>
            <p className="text-sm text-content-muted">{hasItem ? t('tools.hint') : t('tools.hintWithoutItem')}</p>
            <form className="flex flex-wrap items-end gap-tight" onSubmit={test}>
                {hasItem && (
                    <label className="flex flex-col gap-tight text-sm" htmlFor="pm-automation-tools-key">
                        {t('tools.itemKey')}
                        <Input id="pm-automation-tools-key" value={key} onChange={(e) => setKey(e.target.value)} placeholder={t('tools.itemKeyPlaceholder')} className="w-40" />
                    </label>
                )}
                <Button type="submit" variant="secondary" loading={busy === 'test'} text={t('tools.test')} />
                {canRun && <Button type="button" variant="secondary" loading={busy === 'run'} text={t('tools.runNow')} onClick={run} />}
            </form>
            {problem && (
                <p role="alert" className="text-sm text-content-error">
                    {problem}
                </p>
            )}
            {result && <DryRunResult result={result.said} named={result.named} filtered={filtered} />}
        </section>
    );
}

/**
 * What a test found. The trigger's filter is over an event, so only an execution can
 * be held against it: a named item is not, and a rule without a filter says nothing of one.
 */
function DryRunResult({ result, named, filtered }: { result: AutomationDryRunData; named: boolean; filtered: boolean }) {
    const t = useTranslations('modules.pm.automations');
    const filter = result.trigger.matches === null ? (named ? 'filterNotForItem' : 'filterUntested') : result.trigger.matches ? 'filterMatched' : 'filterNotMatched';
    return (
        <div role="status" className="space-y-tight rounded-md border border-border-subtle p-3 text-sm" data-testid="pm-automation-dry-run">
            <p className="font-medium text-content-emphasis">{result.wouldAct || !result.reason ? t('tools.result.wouldAct') : t(`tools.result.reason.${result.reason}`)}</p>
            {result.item && <p>{t('tools.result.item', { key: result.item.key, title: result.item.title })}</p>}
            {filtered && <p className="text-content-muted">{t(`tools.result.${filter}`)}</p>}
            {result.conditions && <p className="text-content-muted">{result.conditions.met ? t('tools.result.conditionsMet') : t('tools.result.conditionsNotMet')}</p>}
            <p className="text-xs text-content-muted">{t('tools.result.unwritten')}</p>
        </div>
    );
}

function RecentExecutions({ ruleId }: { ruleId: string }) {
    const t = useTranslations('modules.pm.automations');
    const tenantHref = useTenantHref();
    const reasonWords = useReasonWords();
    const { data, error } = useRecentExecutions(ruleId);
    return (
        <section aria-labelledby="pm-automation-recent" className="space-y-default">
            <Heading level={2} id="pm-automation-recent">
                {t('sheet.recent')}
            </Heading>
            {error && (
                <p role="alert" className="text-sm text-content-error">
                    {t('loadFailed')}
                </p>
            )}
            {!data && !error && <p className="text-sm text-content-muted">{t('loading')}</p>}
            {data && data.items.length === 0 && <p className="text-sm text-content-muted">{t('sheet.recentEmpty')}</p>}
            {data && data.items.length > 0 && (
                <ul className="divide-y divide-border-subtle text-sm" aria-labelledby="pm-automation-recent">
                    {data.items.map((e) => (
                        <li key={e.id} className="flex flex-wrap items-center justify-between gap-tight py-2">
                            <TextLink href={tenantHref(AUTOMATION_PAGES.execution(e.id))}>
                                {formatDateTime(e.createdAt)}
                            </TextLink>
                            <span className="flex items-center gap-tight">
                                {e.failureReason && <span className="text-xs text-content-muted">{reasonWords(e.failureReason)}</span>}
                                <ExecutionStatusBadge status={e.status} />
                            </span>
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}
