/**
 * The classes of a list's cell whose text can run long. The shared table gives a
 * column the width of its widest cell while it measures, so one long text pushed
 * the last columns out of the card. Here the text takes at most 28 characters'
 * width while the table measures, and then fills whatever its column got. Outside a
 * table (a phone's cards) nothing is cut. As the Evidence list's title does it.
 */
export const WIDE_CELL = 'block [table_&]:max-w-trunc-default [table_&]:truncate [table[data-layout=fixed]_&]:max-w-none';
