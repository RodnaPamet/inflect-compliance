/**
 * The largest stored or remote file one process takes into memory whole.
 *
 * Its own number, not the upload limit: an upload limit says what a person may
 * store, this one what a worker shared by every workspace can hold. A path
 * that needs the whole file asks the recorded size first, and refuses or skips
 * a larger file by name; anything else reads the file as a stream.
 *
 * 100 MB is what production accepted before files had no size limit, so nothing
 * that was read whole then is refused now.
 */
export const MAX_IN_MEMORY_BYTES = 100 * 1024 * 1024;
