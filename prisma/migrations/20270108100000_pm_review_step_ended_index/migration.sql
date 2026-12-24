-- Islestone module A22b, time waiting (module map; Islestone's migration
-- 20261227120000_review_step_ended_index, same licensor; its decision 317), in
-- the `pm` schema: a reviewer waits from a step's opening to their response,
-- their withdrawal or the step's end. The read (`ReviewRepository.reviewSpans`)
-- finds a window's steps as the open ones
-- (`WorkItemReviewStep_tenantId_status_dueOn_idx`) and those that ended in or
-- after the window, by this index. Tenant-leading; nothing else changes.

-- CreateIndex
CREATE INDEX "WorkItemReviewStep_tenantId_endedAt_idx" ON "pm"."WorkItemReviewStep"("tenantId", "endedAt");
