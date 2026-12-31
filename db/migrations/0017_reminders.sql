-- Whether a chat's last turn was a reminder that the hub posted (ORY-427; docs/schema.md,
-- `conversation`), so that a notification can say so. Unset for every other, as before.
alter table conversation add column ended_reminder boolean;
