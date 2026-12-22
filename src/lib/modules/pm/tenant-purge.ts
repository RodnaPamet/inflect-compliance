/**
 * The PM module's tenant-purge hook, its declared entry point for Platform's
 * registry (`src/app-layer/usecases/tenant-purge-hooks.ts`, a SEAM in
 * `eslint-rules/module-boundaries.js`). The hook is
 * `src/app-layer/usecases/pm/file-tenant-purge.ts`.
 */
export { pmTenantPurgeHook } from '@/app-layer/usecases/pm/file-tenant-purge';
