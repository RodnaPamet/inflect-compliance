-- Keep only the descriptive request headers of a stored webhook delivery.
--
-- `src/app-layer/usecases/webhook-processor.ts` stores a delivery with an
-- allow-list of headers (`STORED_HEADERS`). Rows written before that kept every
-- header the provider sent. This applies the same list to them, so one rule
-- describes the whole column.
--
-- Data only: no column, type or constraint changes, so a build from either side
-- of this migration reads and writes the table as before.

UPDATE "IntegrationWebhookEvent"
   SET "headersJson" = (
        SELECT COALESCE(jsonb_object_agg(h.name, h.value), '{}'::jsonb)
          FROM jsonb_each("headersJson") AS h(name, value)
         WHERE h.name IN (
            'content-type',
            'user-agent',
            'x-github-event',
            'x-github-delivery',
            'x-github-hook-id',
            'x-gitlab-event',
            'x-gitlab-event-uuid'
         )
       )
 WHERE jsonb_typeof("headersJson") = 'object';
