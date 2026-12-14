/**
 * THE BRAKE ON MODULE TASK REMINDERS (Inflect Business P05.3, U23).
 *
 * A LEAF MODULE, on purpose: it imports nothing, so the recovery can be
 * rehearsed in isolation (a test mocks this one module with a getter and
 * pauses the dispatcher without editing it), as
 * `lib/agentic/managed-agents/hosted-activation.ts` is for its own switch.
 * The P05.H review found the brake unrehearsable while it lived inside the
 * dispatcher: a constant read inside its own module cannot be replaced.
 *
 * `false` sends nothing: `task-reminder-dispatch` returns `paused` before it
 * reads a row. Task commands keep working and keep writing reminder rows.
 * After the repair, set it back to `true`; `task-reminder-rebuild` re-derives
 * every waiting row from the current task versions, and a row whose deadline
 * passed meanwhile is declined at send. A reviewed one-line diff, never an
 * environment variable or a tenant setting.
 */
export const TASK_REMINDER_DISPATCH_ACTIVE = true;
