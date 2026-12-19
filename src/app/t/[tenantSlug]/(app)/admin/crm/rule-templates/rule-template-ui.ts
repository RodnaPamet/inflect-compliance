/**
 * Pure helpers for CRM's rule templates in a workspace (Inflect Business
 * P11.3b2): the wire shapes the workspace's template routes answer, the paths
 * they take, and where this workspace stands with a template. Every outcome
 * and plan kind is keyed on the server's own union, so one the server adds
 * fails tsc here. No React, so each is unit-tested alone.
 */
import { type TemplateStanding } from '@/lib/crm/rule-template-screens';
import type {
    CrmTemplateActResult,
    CrmTemplateApplicationView,
    CrmTemplateApplyPlan,
    CrmTemplateApplyPlanKind,
    CrmTemplateRollbackPlan,
    CrmTemplateRollbackPlanKind,
    CrmWorkspaceTemplateView,
} from '@/app-layer/usecases/crm/rule-template-apply';
import type { Wire } from '@/lib/crm/accounting/screens';

export type WorkspaceTemplateWire = Wire<CrmWorkspaceTemplateView>;
export type ApplyPlanWire = Wire<CrmTemplateApplyPlan>;
export type RollbackPlanWire = Wire<CrmTemplateRollbackPlan>;
export type ApplicationWire = Wire<CrmTemplateApplicationView>;
export type ActResultWire = Wire<CrmTemplateActResult>;
export type TemplateListWire = { templates: WorkspaceTemplateWire[] };
export type ApplicationListWire = { applications: ApplicationWire[] };

export const TEMPLATES_PATH = '/admin/crm/rule-templates';

function templatePath(templateId: string): string {
    return `${TEMPLATES_PATH}/${encodeURIComponent(templateId)}`;
}

/** What applying `version` would do here (the newest when absent); POST applies it. */
export function templateApplyPath(templateId: string, version?: number): string {
    const base = `${templatePath(templateId)}/apply`;
    return version === undefined ? base : `${base}?version=${encodeURIComponent(String(version))}`;
}

/** What rolling back this workspace's latest act would do; POST rolls it back. */
export function templateRollbackPath(templateId: string): string {
    return `${templatePath(templateId)}/rollback`;
}

/** This workspace's acts on the template, newest first. */
export function templateApplicationsPath(templateId: string): string {
    return `${templatePath(templateId)}/applications`;
}

/** Where this workspace stands with a template, and the version in force when one is. */
export function standingOf(template: WorkspaceTemplateWire): { standing: TemplateStanding; version: number | null } {
    const latest = template.latest;
    if (!latest) return { standing: 'NOT_APPLIED', version: null };
    if (!latest.linked) return { standing: 'UNLINKED', version: null };
    return { standing: 'IN_FORCE', version: latest.templateVersion };
}

/** A newer version than the one in force here, or null. */
export function newerVersionOf(template: WorkspaceTemplateWire): number | null {
    const { standing, version } = standingOf(template);
    if (standing !== 'IN_FORCE' || version === null) return null;
    return template.latestVersion > version ? template.latestVersion : null;
}

/** The kinds an apply preview may answer, each with its own sentence. */
export const APPLY_PLAN_KINDS: readonly CrmTemplateApplyPlanKind[] = ['CREATE', 'UPDATE', 'UNCHANGED', 'ALREADY_APPLIED'];
/** The kinds a rollback preview may answer, each with its own sentence. */
export const ROLLBACK_PLAN_KINDS: readonly CrmTemplateRollbackPlanKind[] = ['REVERT', 'ARCHIVE', 'UNLINK'];

/** Why the apply is not offered for a preview, or null when it is. */
export type ApplyHold = 'RETIRED' | 'NAME_TAKEN' | 'ALREADY_APPLIED';

export function applyHoldOf(plan: ApplyPlanWire): ApplyHold | null {
    if (plan.retired) return 'RETIRED';
    if (plan.nameTaken) return 'NAME_TAKEN';
    if (plan.kind === 'ALREADY_APPLIED') return 'ALREADY_APPLIED';
    return null;
}

/** The body that applies the previewed version, naming the act the preview follows. */
export function applyBody(plan: ApplyPlanWire, commandId: string): { version: number; expectedApplicationId: string | null; commandId: string } {
    return { version: plan.version, expectedApplicationId: plan.expectedApplicationId, commandId };
}

/** The body that rolls back the previewed act. */
export function rollbackBody(plan: RollbackPlanWire, commandId: string): { expectedApplicationId: string; commandId: string } {
    return { expectedApplicationId: plan.expectedApplicationId, commandId };
}
