/**
 * The PM module's member-removal hook, its declared entry point for
 * Platform's registry (`src/app-layer/usecases/member-removal-hooks.ts`, a
 * SEAM in `eslint-rules/module-boundaries.js`). The hook is
 * `src/app-layer/usecases/pm/member-removal.ts`.
 */
export { pmMemberRemovalHook } from '@/app-layer/usecases/pm/member-removal';
