# 2026-12-19 — CRM rule templates (Inflect Business P11.3b)

## Design

An organization keeps CRM rule templates; each of its workspaces previews,
applies and rolls them back in its own admin section.

```
organization (org console, canManageModules)        workspace (admin/crm, crm.team_manage)
  CrmRuleTemplate ──< CrmRuleTemplateVersion  ───►  CrmRuleTemplateApplication (numbered, written once)
   (name, status,      (values, valuesHash,           APPLY: CREATED | UPDATED
    latestVersion)       written once)                ROLLBACK: REVERTED | ARCHIVED | UNLINKED
                                                             │
                                                             ▼
                                                  AutomationRule (sourceModule CRM)
                                                  + CrmAutomationRuleRevision (P11.3a)
```

A template version holds configuration only: label, idle days, cooldown,
daily limit, follow-up title and due days. The workspace's latest act on a
template is the link: which rule, and which template values the rule's fields
were last set to (the baseline). Apply and rollback both run one pure merge
(`mergeTemplateValues`): a field still at its baseline takes the target value,
any other is a local override and stays. A rollback's target is the act before
the latest; with none, the rule is archived when every field is still the
template's and the rule is not scoped to a pipeline, otherwise the link ends
and the rule stays as the workspace left it.

The rule is written through the P11.3a seams (`insertCrmRuleInTx`,
`changeCrmRuleInTx`, `setCrmRuleStatusInTx`), so a template change is an
ordinary revision of the rule, with the same audit rows and the same sweep.

## Files

| File | Role |
| --- | --- |
| `prisma/schema/crm-automation.prisma`, migration `20261219210000_crm_rule_templates` | Three models, triggers (frozen template identity, version order, written once, application sequence and organization), RLS and `module_visibility` on applications |
| `src/lib/crm/rule-templates.ts` | Pure: value refusals, hash input, merge, rollback plan |
| `src/app-layer/usecases/crm/rule-templates.ts` | Organization side: list, read with adoption, create, version, retire and restore |
| `src/app-layer/usecases/crm/rule-template-apply.ts` | Workspace side: list, history, preview, apply, rollback |
| `src/app/api/org/[orgSlug]/crm/rule-templates/…` | Organization routes |
| `src/app/api/t/[tenantSlug]/admin/crm/rule-templates/…` | Workspace routes (GET previews beside each POST) |
| `src/lib/modules/gate.ts`, `manifest-types.ts`, `crm/manifest.ts` | Organization module APIs: `org-module` with `api: true`, manifest `orgApis` |
| `eslint-rules/module-boundaries.js` | `FOREIGN_APP_LAYER.CRM` names the egress scanner, with its reason |

## Decisions

- **Templates are the organization's, not a workspace's.** U26 grants modules
  at the organization, and a template that one workspace published to others
  would make that workspace's data model a dependency of its siblings. The
  organization holds no records, so a template cannot carry one.
- **Configuration only, refused rather than stripped.** A value with a secret
  shape, a credential or an address is refused with the egress scanner's own
  rules, so there is one list of secret shapes for every outbound text.
- **Three-way merge per field, never last-write-wins.** Reapplying a template
  must preserve local changes or report them; the merge keeps every override
  and reports a field the template changed underneath it as kept.
- **Rollback ends the link instead of deleting a changed rule.** A rollback
  that would have to choose between the workspace's edits and the template
  keeps the edits and stops following the template.
- **Archived CRM rules are renamed.** `AutomationRule` has a unique name per
  workspace and the backbone's archive keeps the row, so the second apply of a
  template after an archive would otherwise collide with its own earlier rule.
- **The organization API sits behind the module gate.** Before P11.3b an API
  under a module root in the organization tree was refused for everybody. It
  is now judged as the organization's module pages are: 404 at the edge while
  no workspace holds the module, then the route's own organization gate.
- **No apply from the organization.** The organization writes templates; only
  a sales manager of a workspace changes that workspace's rule, so a workspace
  can opt out of a template by never applying it (U26's opt-out spirit).
