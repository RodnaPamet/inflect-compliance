/**
 * Pure helpers for the organization's CRM rule templates page (Inflect
 * Business P11.3b2): the wire shapes its routes answer, the paths it takes,
 * which fields each version changed, and where a workspace stands with a
 * template. No React, so each is unit-tested alone.
 */
import type { CrmRuleTemplateAdoption, CrmRuleTemplateDetail, CrmRuleTemplateView, CrmRuleTemplateVersionView } from '@/app-layer/usecases/crm/rule-templates';
import type { Wire } from '@/lib/crm/accounting/screens';
import { TEMPLATE_FIELDS } from '@/lib/crm/rule-template-screens';
import type { CrmTemplateField } from '@/lib/crm/rule-templates';

export type OrgTemplateWire = Wire<CrmRuleTemplateView>;
export type OrgTemplateDetailWire = Wire<CrmRuleTemplateDetail>;
export type OrgTemplateVersionWire = Wire<CrmRuleTemplateVersionView>;
export type OrgTemplateAdoptionWire = Wire<CrmRuleTemplateAdoption>;
/** What a create or a new version answers. */
export type OrgTemplateWriteWire = { template: OrgTemplateDetailWire; changed?: boolean; replayed: boolean };
/** What a status change answers. */
export type OrgTemplateStatusWire = { template: OrgTemplateDetailWire; changed: boolean };

/** The templates route, under the organization's API (`/api/org/<slug>`). */
export const ORG_TEMPLATES_API = '/crm/rule-templates';

function orgTemplateApi(templateId: string): string {
    return `${ORG_TEMPLATES_API}/${encodeURIComponent(templateId)}`;
}

/** POST writes the template's next version. */
export function orgTemplateVersionsApi(templateId: string): string {
    return `${orgTemplateApi(templateId)}/versions`;
}

/** PUT retires the template or restores it. */
export function orgTemplateStatusApi(templateId: string): string {
    return `${orgTemplateApi(templateId)}/status`;
}

/** The page, with the template it opens beside the list (read on the server), or none. */
export function orgTemplatesPagePath(orgSlug: string, templateId: string | null): string {
    const base = `/org/${orgSlug}/crm/templates`;
    return templateId ? `${base}?template=${encodeURIComponent(templateId)}` : base;
}

/** The fields a version changed from the one before it; none for the first. */
export function versionChanges(versions: readonly OrgTemplateVersionWire[]): Map<number, CrmTemplateField[]> {
    const byNumber = new Map(versions.map((v) => [v.version, v]));
    const changes = new Map<number, CrmTemplateField[]>();
    for (const v of versions) {
        const before = byNumber.get(v.version - 1);
        changes.set(v.version, before ? TEMPLATE_FIELDS.filter((field) => before.values[field] !== v.values[field]) : []);
    }
    return changes;
}

/** Where a workspace stands with the template, in the words its own page uses. */
export function adoptionStandingOf(adoption: OrgTemplateAdoptionWire): 'IN_FORCE' | 'UNLINKED' {
    return adoption.linked ? 'IN_FORCE' : 'UNLINKED';
}

/**
 * The body of a write, without its command id, as the key a command id is
 * kept under: the same change sent again keeps its id (the server answers
 * with the first result), a different one is a new command.
 */
export function writeKeyOf(body: unknown): string {
    return JSON.stringify(body);
}
