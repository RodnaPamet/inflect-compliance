---
route: /t/[tenantSlug]/admin/pm/electrical-design
---

# Electrical design settings

This page has one switch: whether people can draw electrical designs.

## Where to find it

On the {{ui:modules.names.PM}} home page, click **{{ui:modules.pm.workItems.myWork.settings}}**. On the {{ui:modules.pm.settings.sections.electricalDesign.title}} card, click **{{ui:modules.pm.settings.sections.electricalDesign.open}}**.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Turn it on and off | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |

## What it is for

An electrical design is a [canvas](../projects/page.md) for the diagram of a solar or other low-voltage installation, with symbols, conductors and their values. Turn it on only if your teams draw such diagrams. Everybody else is spared the extra choice.

## What you see

The switch **{{ui:modules.pm.settings.electricalDesign.enabled}}**. It is off in a new workspace.

## What you can do

Turn it on. You can also fill the [{{ui:modules.pm.settings.electricalEquipment.title}}](electrical-equipment.md), so that nobody has to type the values of the same module twice.

## What happens next

{{ui:modules.pm.settings.electricalDesign.enabledHelp}}

{{ui:modules.pm.settings.electricalDesign.offKeeps}}

The checks on a drawing are sums over the values somebody typed. They do not show that an installation is safe or meets a standard. A qualified designer checks and signs it.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.settings.electricalDesign.readOnly}} | Your role may read and not change | Ask an Owner or Admin of the module |
| {{ui:modules.pm.settings.electricalDesign.failed}} | A colleague may have changed it at the same moment | Reload the page and try again |

## Related

- [{{ui:modules.pm.settings.electricalEquipment.title}}](electrical-equipment.md)
- [One page](../projects/page.md)
