-- CLOSED: a confirmed or partly dispatched sales order whose remainder is not
-- wanted (Inflect Business P25.3e). On its own, because a new enum value
-- cannot be used in the transaction that adds it.

-- AlterEnum
ALTER TYPE "ErpSalesOrderStatus" ADD VALUE 'CLOSED';
