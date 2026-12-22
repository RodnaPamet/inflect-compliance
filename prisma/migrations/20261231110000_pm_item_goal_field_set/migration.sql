-- The field sets take the item's own goal (Islestone module A16c; Islestone's
-- sub-phase 3.2a, same licensor, its owner decisions 110 and 211).
--
-- A type may require or hide the goal, as every other built-in field. Every
-- existing row passes the wider CHECK. Only `pm` is touched.
ALTER TABLE "pm"."WorkItemTypeField" DROP CONSTRAINT "WorkItemTypeField_built_in_known";
ALTER TABLE "pm"."WorkItemTypeField" ADD CONSTRAINT "WorkItemTypeField_built_in_known"
    CHECK ("builtInField" IS NULL OR "builtInField" IN
        ('description', 'assignee', 'waitingOn', 'priority', 'labels', 'startDate', 'dueDate', 'cycle', 'milestone', 'goal', 'answer', 'estimate'));
