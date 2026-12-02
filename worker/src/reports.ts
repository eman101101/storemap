/** Misplaced-item reports on D1 (port of backend/src/lib/reports.js). The
 *  abuse layers are the same: account, one open report per item, a daily
 *  cap counted from the table, and Turnstile when configured. */
import type { Env } from './config';
import { all, first, run } from './db';
import { newId } from './util';
import { verifyTurnstile } from './turnstile';

export const DAILY_REPORT_CAP = 20;

export async function reportsToday(env: Env, userId: string): Promise<number> {
  const row = (await first(
    env,
    `SELECT COUNT(*) AS n FROM item_reports WHERE reporter_user_id = ? AND created_at >= datetime('now', '-1 day')`,
    userId
  )) as { n: number } | null;
  return row?.n ?? 0;
}

export async function fileReport(
  env: Env,
  store: { id: string },
  user: { id: string },
  { productId, note, turnstileToken, remoteIp }: { productId: unknown; note: unknown; turnstileToken?: unknown; remoteIp?: string }
): Promise<{ report?: Record<string, unknown>; error?: string; status?: number }> {
  const product = await first(env, 'SELECT id FROM products WHERE id = ? AND store_id = ?', String(productId), store.id);
  if (!product) return { error: 'Unknown product', status: 404 };
  if ((await reportsToday(env, user.id)) >= DAILY_REPORT_CAP) {
    return { error: 'You have filed the maximum number of reports for today. Thank you for helping.', status: 429 };
  }
  const bot = await verifyTurnstile(env, turnstileToken, remoteIp);
  if (!bot.ok) return { error: 'The bot check did not pass. Please try again.', status: 403 };
  const cleanNote = String(note ?? '').trim().slice(0, 300);
  const open = await first(
    env,
    `SELECT id FROM item_reports WHERE store_id = ? AND product_id = ? AND reporter_user_id = ? AND status = 'open'`,
    store.id, product.id, user.id
  );
  if (open) {
    await run(env, 'UPDATE item_reports SET note = ? WHERE id = ?', cleanNote, open.id);
    return { report: { id: open.id, product_id: product.id, status: 'open', note: cleanNote, repeated: true } };
  }
  const id = newId();
  await run(
    env,
    'INSERT INTO item_reports (id, store_id, product_id, reporter_user_id, note) VALUES (?, ?, ?, ?, ?)',
    id, store.id, product.id, user.id, cleanNote
  );
  return { report: { id, product_id: product.id, status: 'open', note: cleanNote, repeated: false } };
}

/** The owner's list, open first, newest first. */
export async function reportsForStore(env: Env, storeId: string): Promise<Record<string, unknown>[]> {
  const rows = (await all(
    env,
    `SELECT r.id, r.product_id, r.note, r.status, r.created_at, r.resolved_at, u.email AS reporter_email,
            p.name AS product_name,
            (SELECT json_extract(l.meta, '$.shelfId') FROM product_locations l WHERE l.product_id = p.id LIMIT 1) AS shelf_id
     FROM item_reports r
     JOIN products p ON p.id = r.product_id
     LEFT JOIN users u ON u.id = r.reporter_user_id
     WHERE r.store_id = ?
     ORDER BY CASE r.status WHEN 'open' THEN 0 ELSE 1 END, r.created_at DESC
     LIMIT 200`,
    storeId
  )) as Record<string, unknown>[];
  return rows;
}

/** Resolve or dismiss. Returns the updated row, or null when not found / bad status. */
export async function setReportStatus(env: Env, storeId: string, reportId: string, status: string) {
  if (!['resolved', 'dismissed'].includes(status)) return null;
  const row = await first(env, 'SELECT id FROM item_reports WHERE id = ? AND store_id = ?', String(reportId), storeId);
  if (!row) return null;
  await run(env, "UPDATE item_reports SET status = ?, resolved_at = datetime('now') WHERE id = ?", status, row.id);
  return (await first(env, 'SELECT id, status, resolved_at FROM item_reports WHERE id = ?', row.id)) as Record<string, unknown>;
}
