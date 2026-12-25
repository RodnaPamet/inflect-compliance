/**
 * ERP's part of a data subject's erasure, its declared entry point for
 * Platform's erasure job (`src/app-layer/jobs/dsar-erasure.ts`, a SEAM in
 * `eslint-rules/module-boundaries.js`). The step is
 * `src/app-layer/usecases/erp/hr/erasure.ts`.
 */
export { restrictEmploymentRecordsOf } from '@/app-layer/usecases/erp/hr/erasure';
export type { EmploymentErasureDb } from '@/app-layer/usecases/erp/hr/erasure';
