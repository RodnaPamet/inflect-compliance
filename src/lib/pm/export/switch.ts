/**
 * Whether the deployment lets a workspace's project data be taken away in one
 * piece (`PM_WORKSPACE_EXPORT`, Islestone module 8.3a). One switch for both doors:
 * "Export everything" in the module's settings and the Platform's owner export.
 * Closed, both answer that there is no export here, and no job is queued. It is
 * opened once every container runs this release, so an older worker is never
 * handed a job it does not know. Server-only.
 */
import { env } from '@/env';

export function isWorkspaceExportOpen(): boolean {
    return env.PM_WORKSPACE_EXPORT === '1';
}
