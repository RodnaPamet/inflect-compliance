/**
 * The brake for wrapping a workspace's data key (DEK) under a key derived for
 * wrapping alone, instead of the key that seals `v1:` field values.
 *
 * `true`, since every container runs a build that carries this file: `wrapDek`
 * writes the `dk1:` form for a new workspace and for a rotated DEK. An existing
 * wrap keeps its earlier form until the next master-key rotation, which re-wraps
 * every one. `unwrapDek` reads both forms whatever this says, and so does the
 * restore drill's key check (`deploy/restore-drill/remote.sh`).
 *
 * Setting it back to `false` is the rollback of the writer. Never roll the build
 * back past this file: an older `unwrapDek` refuses the `dk1:` form, and a
 * workspace created or rotated since would be unreadable to it.
 *
 * A leaf module that imports nothing, so a test can replace the value with a
 * `jest.mock` getter.
 */
export const DEK_WRAPPED_UNDER_OWN_KEY = true;
