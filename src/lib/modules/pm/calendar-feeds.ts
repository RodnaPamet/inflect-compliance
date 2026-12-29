/**
 * The PM module's calendar feed (a member's work items and their projects'
 * milestones), its declared entry point for Platform's calendar connection
 * (`src/lib/modules/calendar-feeds.ts`, a SEAM in `eslint-rules/module-boundaries.js`).
 * The hook is `src/app-layer/usecases/pm/calendar-connection.ts`.
 */
export { pmCalendarFeed } from '@/app-layer/usecases/pm/calendar-connection';
