/**
 * Misplaced-item reports: a signed-in shopper says "this is not where the map
 * says", the owner resolves or dismisses it. The abuse layers, in the order
 * a request meets them:
 *   1. a signed-in account (the route's requireAuth)
 *   2. one OPEN report per product per reporter — a repeat is not a new row
 *   3. a daily cap per reporter (counted from the table itself — no cache to
 *      drift across isolates)
 *   4. Cloudflare Turnstile when configured (see lib/turnstile.js)
 */
import { db, newId } from '../db.js';
import { verifyTurnstile } from './turnstile.js';

export const DAILY_REPORT_CAP = 20;

/** How many reports this user filed in the last 24h. */
export function reportsToday(userId) {
  return db
    .prepare(`SELECT COUNT(*) AS n FROM item_reports WHERE reporter_user_id = ? AND created_at >= datetime('now', '-1 day')`)
    .get(userId).n;
}

/**
 * File a report. Returns { report } or { error, status }.
 */
export async function fileReport(store, user, { productId, note, turnstileToken, remoteIp }) {
  const product = db.prepare('SELECT id FROM products WHERE id = ? AND store_id = ?').get(String(productId), store.id);
  if (!product) return { error: 'Unknown product', status: 404 };
  if (reportsToday(user.id) >= DAILY_REPORT_CAP) {
    return { error: 'You have filed the maximum number of reports for today. Thank you for helping.', status: 429 };
  }
  const bot = await verifyTurnstile(turnstileToken, remoteIp);
  if (!bot.ok) return { error: 'The bot check did not pass. Please try again.', status: 403 };
  const cleanNote = String(note ?? '').trim().slice(0, 300);
  // a repeat on a product already reported by this user and still open refreshes the note
  const open = db
    .prepare(`SELECT id FROM item_reports WHERE store_id = ? AND product_id = ? AND reporter_user_id = ? AND status = 'open'`)
    .get(store.id, product.id, user.id);
  if (open) {
    db.prepare('UPDATE item_reports SET note = ? WHERE id = ?').run(cleanNote, open.id);
    return { report: { id: open.id, product_id: product.id, status: 'open', note: cleanNote, repeated: true } };
  }
  const id = newId();
  db.prepare(
    `INSERT INTO item_reports (id, store_id, product_id, reporter_user_id, note) VALUES (?, ?, ?, ?, ?)`
  ).run(id, store.id, product.id, user.id, cleanNote);
  return { report: { id, product_id: product.id, status: 'open', note: cleanNote, repeated: false } };
}

/** The owner's list, newest first, with each product's name and its mapped place. */
export function reportsForStore(storeId) {
  return db
    .prepare(
      `SELECT r.id, r.product_id, r.note, r.status, r.created_at, r.resolved_at, u.email AS reporter_email,
              p.name AS product_name,
              (SELECT json_extract(l.meta, '$.shelfId') FROM product_locations l WHERE l.product_id = p.id LIMIT 1) AS shelf_id
       FROM item_reports r
       JOIN products p ON p.id = r.product_id
       LEFT JOIN users u ON u.id = r.reporter_user_id
       WHERE r.store_id = ?
       ORDER BY CASE r.status WHEN 'open' THEN 0 ELSE 1 END, r.created_at DESC
       LIMIT 200`
    )
    .all(storeId)
    .map((r) => ({
      id: r.id, product_id: r.product_id, product_name: r.product_name, note: r.note, status: r.status,
      created_at: r.created_at, resolved_at: r.resolved_at, reporter_email: r.reporter_email, shelf_id: r.shelf_id,
    }));
}

/** Resolve or dismiss. Returns the updated row, { badStatus: true } for a
 *  status that is neither, or null when the report is not this store's. */
export function setReportStatus(storeId, reportId, status) {
  const row = db.prepare('SELECT id FROM item_reports WHERE id = ? AND store_id = ?').get(String(reportId), storeId);
  if (!row) return null;
  if (!['resolved', 'dismissed'].includes(status)) return { badStatus: true };
  db.prepare('UPDATE item_reports SET status = ?, resolved_at = datetime(\'now\') WHERE id = ?').run(status, row.id);
  return db.prepare('SELECT id, status, resolved_at FROM item_reports WHERE id = ?').get(row.id);
}
