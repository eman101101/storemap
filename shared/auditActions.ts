/**
 * Every action a store's activity log records, and what each keeps.
 *
 * The Worker writes the log (worker/src/audit.ts) and the page shows it (the
 * AuditEntry type in frontend/src/types.ts, drawn by components/Team.tsx).
 * Both compile this file, so the list is written once — it used to be kept
 * alike by hand in two places.
 *
 *  - member.invite       target: the email invited · detail: the role
 *  - member.role         target: the member's user id · detail: "stock → manager"
 *  - member.remove       target: the member's user id · detail: the role they had
 *  - member.join         an invitation accepted · target: the joiner's user id · detail: the role
 *  - store.delete        detail: "Name (slug)"
 *  - store.duplicate     on the store that was copied · target: the copy's id · detail: the copy's "Name (slug)"
 *  - store.import        a transfer bundle restored · detail: "Name (slug)"
 *  - shopify.connect     detail: the shop domain
 *  - shopify.disconnect  detail: the shop domain
 *  - shopify.sync        a sync started by hand, never the hourly one · detail: "12 created, 30 updated"
 *  - apikey.create       target: the key's id · detail: "label (prefix)" — never the key itself
 *  - apikey.revoke       as create
 */
export const AUDIT_ACTIONS = [
  'member.invite', 'member.role', 'member.remove', 'member.join',
  'store.delete', 'store.duplicate', 'store.import',
  'shopify.connect', 'shopify.disconnect', 'shopify.sync',
  'apikey.create', 'apikey.revoke',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];
