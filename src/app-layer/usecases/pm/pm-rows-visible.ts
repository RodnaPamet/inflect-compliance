/**
 * The module's rows, reached in a workspace that may hold the module no longer
 * (Islestone module A1; its own file since 8.4e): Platform's
 * `withModuleRowsVisible`, for `PM`. Never for anything a person asked to see.
 */
import type { PrismaTx } from '@/lib/db-context';
import { withModuleRowsVisible } from '@/lib/db/module-rows-visible';

/** Run `fn` with `PM` in the transaction's held modules, then restore them. */
export const withPmRowsVisible = <T>(db: PrismaTx, fn: () => Promise<T>): Promise<T> => withModuleRowsVisible(db, 'PM', fn);
