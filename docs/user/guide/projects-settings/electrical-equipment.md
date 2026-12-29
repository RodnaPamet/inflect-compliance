---
route: /t/[tenantSlug]/admin/pm/electrical-equipment
---

# {{ui:modules.pm.settings.electricalEquipment.title}}

The {{ui:modules.pm.settings.electricalEquipment.title}} holds the datasheet values of the equipment you install, such as modules, inverters and batteries, for your [electrical designs](electrical-design.md).

## Where to find it

On the {{ui:modules.names.PM}} home page, click **{{ui:modules.pm.workItems.myWork.settings}}**. On the {{ui:modules.pm.settings.sections.electricalEquipment.title}} card, click **{{ui:modules.pm.settings.sections.electricalEquipment.open}}**.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Add, change, import and delete equipment | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |
| Use it in a drawing | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |

## What it is for

Use it so that a value is typed once, by somebody with the datasheet in front of them, and is then the same in every drawing.

## What you see

Each entry with its kind, manufacturer and model. Open one to see its values.

## What you can do

**Add one.** Click **{{ui:modules.pm.settings.electricalEquipment.create}}**, choose the kind, give the manufacturer and the model, and fill in what the datasheet says. Leave a field empty if it does not say. Each field shows its unit.

**Add many.** Click **{{ui:modules.pm.settings.electricalEquipment.import}}**.

1. Choose the kind. A list holds one kind of equipment.
2. Give the file, or paste the list. The first line names the columns, which the form lists for you.
3. Read the problems, if there are any. Nothing is added until all of them are gone.
4. Click **{{ui:modules.pm.settings.electricalEquipment.importDialog.submit}}**.

A row whose manufacturer and model are in the library replaces that entry.

**Change or delete one** from its row.

**Use one in a drawing.** Open an electrical design, select a symbol of that kind and choose the equipment in **{{ui:modules.pm.electrical.equipment.pick}}**, in the panel beside the drawing. An array layout takes a PV module in the same way: the manufacturer, model, width and height are copied, and the gaps, tilt and azimuth stay as they are. If the entry has no width or no height, the array layout is no longer drawn to scale.

## What happens next

A drawing copies the values at the moment you choose the equipment. A later change here does not reach drawings that exist. If it should, select the symbol or the array layout there and click **{{ui:modules.pm.electrical.equipment.update}}**.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.settings.electricalEquipment.empty}} | The library is new | Add the equipment you use most |
| {{ui:modules.pm.settings.electricalEquipment.exists}} | It is there already | Change that entry |
| {{ui:modules.pm.settings.electricalEquipment.valuesInvalid}} | A value is not a number, or is outside what is possible | Correct the marked fields |
| {{ui:modules.pm.settings.electricalEquipment.conflict}} | Two people changed the entry | Open it again and make your change |

## Related

- [Electrical design settings](electrical-design.md)
