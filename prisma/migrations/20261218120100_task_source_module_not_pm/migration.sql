-- Owner decision 799: the PM module (Islestone) keeps its own work-item engine
-- and never writes a Platform task or task reminder. The application never
-- names PM as a task's source module (`MODULE_TASK_READ_KEY.PM` is null and the
-- module's code may not reach the task usecases); these CHECKs refuse it for
-- every writer. No row can hold the value yet (it was added by the previous
-- migration and nothing writes it), so both are added valid.
ALTER TABLE "Task" ADD CONSTRAINT "Task_source_module_not_pm"
    CHECK ("sourceModule" IS DISTINCT FROM 'PM');

ALTER TABLE "TaskReminder" ADD CONSTRAINT "TaskReminder_source_module_not_pm"
    CHECK ("sourceModule" IS DISTINCT FROM 'PM');
