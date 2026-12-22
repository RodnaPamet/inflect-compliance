/**
 * Uploads' and attachments' client-safe shapes and rules (Islestone module A31;
 * Islestone's `src/lib/files/attachments.ts`, sub-phase 4.4b, same licensor;
 * its ADR 0017 and owner decisions 456 and 458 to 461). Read by the routes'
 * answers and by the browser; nothing here reads the server.
 */

/** At most this many attachments on one item, uploads on their way counted. */
export const ATTACHMENTS_PER_ITEM = 200;

/** At most this many files one comment takes when it is sent. */
export const COMMENT_UPLOADS_MAX = 20;

/** tus chunks: under every proxy's body limit. */
export const UPLOAD_CHUNK_BYTES = 5 * 1024 * 1024;

/** The response header naming the attachment a finished upload made; absent for a comment's file. */
export const ATTACHMENT_ID_HEADER = 'X-Attachment-Id';
