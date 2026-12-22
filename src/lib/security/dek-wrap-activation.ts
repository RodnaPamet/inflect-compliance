/**
 * The brake for wrapping a workspace's data key (DEK) under a key derived for
 * wrapping alone, instead of the key that seals `v1:` field values.
 *
 * `false`: `wrapDek` writes the earlier form, which every deployed container
 * reads. `unwrapDek` reads both forms whatever this says.
 *
 * Turning it on is a change of its own, made once every container (web, worker,
 * scheduler) runs a build that carries this file, and the restore drill's key
 * check (`deploy/restore-drill/remote.sh`) with it: an older `unwrapDek` refuses
 * the new form, and a workspace created or rotated in that window would be
 * unreadable to it. Existing wraps move with the next master-key rotation, which
 * re-wraps every one. Setting it back to `false` is the rollback of the writer;
 * never roll the build back past this file once it has been on.
 *
 * A leaf module that imports nothing, so a test can replace the value with a
 * `jest.mock` getter.
 */
export const DEK_WRAPPED_UNDER_OWN_KEY = false;
