-- Inflect Business P02.H: a bell about a module's record names the module, so
-- the bell list shows it only while the workspace holds the module, as the
-- record itself is shown. NULL is the legacy product's: every existing row.
-- Nullable with no default: the ADD COLUMN rewrites nothing.
ALTER TABLE "Notification" ADD COLUMN "sourceModule" "GrantedModule";
