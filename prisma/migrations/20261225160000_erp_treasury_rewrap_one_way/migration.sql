-- Inflect Business P21 beside P25: the payment and cash tables admit a key
-- rotation's re-wrap in the two directions a rotation writes, and no other:
-- any ciphertext to the workspace's own key (`v2:`), and the master key to the
-- current master key (`v1:` over `v1:`). Text sealed under the workspace's key
-- never goes back to the master key, as in the other ERP tables.
CREATE OR REPLACE FUNCTION erp_treasury_rewrap(old_row jsonb, new_row jsonb, cols text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
    SELECT (new_row - cols) = (old_row - cols)
       AND NOT EXISTS (
           SELECT 1 FROM unnest(cols) AS c
            WHERE new_row ->> c IS DISTINCT FROM old_row ->> c
              AND NOT (   (coalesce(old_row ->> c, '') ~ '^v[12]:' AND coalesce(new_row ->> c, '') ~ '^v2:')
                       OR (coalesce(old_row ->> c, '') ~ '^v1:'    AND coalesce(new_row ->> c, '') ~ '^v1:')))
$$;
