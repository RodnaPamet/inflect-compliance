/**
 * Request schemas for the PM module's dashboards (Islestone module A23b;
 * Islestone's `src/lib/schemas/dashboard.ts`, same licensor). A widget's own
 * shape is `DashboardWidgetInputSchema`
 * (`src/lib/pm/analytics/dashboard-widget-schema.ts`), read by the page too.
 */
import { z } from 'zod';

import { DASHBOARD_LIMITS } from '@/lib/pm/analytics/dashboard';
import { DashboardWidgetInputSchema } from '@/lib/pm/analytics/dashboard-widget-schema';

/** The parser's own bound on a widget list; more than `DASHBOARD_LIMITS.widgets` is refused by the usecase (400 `DASHBOARD_TOO_LARGE`). */
const WIDGET_LIST_PARSE_CAP = 100;

const Name = z.string().trim().min(1).max(DASHBOARD_LIMITS.nameLength);
const Visibility = z.enum(['PERSONAL', 'SHARED']);

export const CreateDashboardSchema = z
    .object({
        name: Name,
        visibility: Visibility.default('PERSONAL'),
        widgets: z.array(DashboardWidgetInputSchema).max(WIDGET_LIST_PARSE_CAP).optional(),
    })
    .strict();

export const UpdateDashboardSchema = z
    .object({
        name: Name.optional(),
        visibility: Visibility.optional(),
    })
    .strict()
    .refine((b) => b.name !== undefined || b.visibility !== undefined, 'Nothing to change.');

export const SetDashboardWidgetsSchema = z
    .object({
        widgets: z.array(DashboardWidgetInputSchema).max(WIDGET_LIST_PARSE_CAP),
    })
    .strict();
