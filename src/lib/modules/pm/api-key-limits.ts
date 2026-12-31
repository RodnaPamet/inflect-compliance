/**
 * The PM module's API key limit, its declared entry point for Platform's
 * registry (`src/lib/modules/api-key-limits.ts`, a SEAM in
 * `eslint-rules/module-boundaries.js`). The hook is
 * `src/app-layer/usecases/pm/api-key-limit.ts`.
 */
export { pmApiKeyLimitHook } from '@/app-layer/usecases/pm/api-key-limit';
