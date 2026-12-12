-- Soft rollback: retain user_nostr_relay_settings and rows (non-destructive).
-- Re-upgrade uses CREATE TABLE IF NOT EXISTS.
SELECT 1;
