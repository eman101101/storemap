/**
 * Stock control's routes: the suppliers, the orders raised to them, and the
 * physical count (src/orders.ts). Suppliers and orders are the membership's;
 * a count is anyone's who may touch the stock — the book should be straight
 * whether or not anyone pays.
 *
 * Mounted at /api/stores, beside the stock routes.
 */
import { Hono, type Context, type Next } from 'hono';
import type { StoreEnv } from '../config';
import { json, badRequest, jsonBody, notFound } from '../http';
import { ownedStore, catalogCap } from '../ownership';
import { requireAuth } from '../session';
import { recordAudit } from '../audit';
import { memberOnly } from '../membership';
import * as orders from '../orders';
import { announceStock } from '../connectors';

const app = new Hono<StoreEnv>();
app.use('*', requireAuth);

/** The store of a `/:storeId…` route, for a caller who may touch its stock: anyone else gets the 404 ownedStore gives. */
async function storeOf(c: Context<StoreEnv>, next: Next): Promise<void> {
  c.set('store', await ownedStore(c, c.env, c.req.param('storeId'), catalogCap));
  await next();
}

/** The membership's word on stock control — null where the owner is a member. */
async function member(c: Context<StoreEnv>) {
  return memberOnly(c, c.env, c.get('config'), String(c.get('store').owner_id), 'orders');
}

// ---- suppliers ----

app.get('/:storeId/suppliers', storeOf, async (c) => {
  return json(c, 200, { suppliers: await orders.suppliersFor(c.env, String(c.get('store').id)) });
});

app.post('/:storeId/suppliers', storeOf, async (c) => {
  const limit = await member(c);
  if (limit) return limit;
  const read = orders.readSupplier((await jsonBody(c)) ?? {});
  if ('problem' in read) return badRequest(c, read.problem);
  const supplier = await orders.saveSupplier(c.env, String(c.get('store').id), read.supplier);
  return json(c, 201, { supplier });
});

app.patch('/:storeId/suppliers/:supplierId', storeOf, async (c) => {
  const supplierId = String(c.req.param('supplierId'));
  const limit = await member(c);
  if (limit) return limit;
  const had = (await orders.suppliersFor(c.env, String(c.get('store').id))).find((s) => s.id === supplierId);
  if (!had) return notFound(c, 'Supplier not found');
  const read = orders.readSupplier((await jsonBody(c)) ?? {}, had);
  if ('problem' in read) return badRequest(c, read.problem);
  const supplier = await orders.saveSupplier(c.env, String(c.get('store').id), read.supplier, had.id);
  return json(c, 200, { supplier });
});

app.delete('/:storeId/suppliers/:supplierId', storeOf, async (c) => {
  const supplierId = String(c.req.param('supplierId'));
  const limit = await member(c);
  if (limit) return limit;
  const gone = await orders.deleteSupplier(c.env, String(c.get('store').id), supplierId);
  return gone ? json(c, 200, { ok: true }) : notFound(c, 'Supplier not found');
});

// ---- purchase orders ----

app.get('/:storeId/orders', storeOf, async (c) => {
  return json(c, 200, { orders: await orders.ordersFor(c.env, String(c.get('store').id)) });
});

app.get('/:storeId/orders/:orderId', storeOf, async (c) => {
  const orderId = String(c.req.param('orderId'));
  const order = await orders.orderById(c.env, String(c.get('store').id), orderId);
  return order ? json(c, 200, { order }) : notFound(c, 'Order not found');
});

/** Raise an order: a draft. `lines` are `{ product_id, quantity }` — what to buy, so many of each. */
app.post('/:storeId/orders', storeOf, async (c) => {
  const env = c.env;
  const store = c.get('store');
  const limit = await member(c);
  if (limit) return limit;
  const body = ((await jsonBody(c)) ?? {}) as Record<string, unknown>;
  const read = orders.readOrderLines({ lines: body.lines });
  if ('problem' in read) return badRequest(c, read.problem);
  if (!(await orders.supplierById(env, String(store.id), String(body.supplier_id ?? '')))) return notFound(c, 'Supplier not found');
  const made = await orders.createOrder(
    env, String(store.id),
    { supplier_id: String(body.supplier_id ?? ''), lines: read.lines, note: String(body.note ?? '') },
    String(c.get('user').id),
  );
  if (!made) return notFound(c, 'Product not found');
  await recordAudit(env, { storeId: String(store.id), actorId: String(c.get('user').id), action: 'order.create', detail: `order ${made.number} to ${made.supplier_name}, ${made.units} units` });
  return json(c, 201, { order: made });
});

app.post('/:storeId/orders/:orderId/order', storeOf, async (c) => {
  const orderId = String(c.req.param('orderId'));
  const env = c.env;
  const store = c.get('store');
  const limit = await member(c);
  if (limit) return limit;
  const had = await orders.orderById(env, String(store.id), orderId);
  if (!had) return notFound(c, 'Order not found');
  // sent already: answered as it stands — asking twice is not a mistake
  if (had.status !== 'draft' && had.status !== 'ordered') return badRequest(c, 'Only a draft can be sent');
  const order = await orders.markOrdered(env, String(store.id), had.id);
  if (!order) return notFound(c, 'Order not found');
  // sending is an act; asking again about one already sent is not
  if (had.status === 'draft') await recordAudit(env, { storeId: String(store.id), actorId: String(c.get('user').id), action: 'order.send', detail: `order ${order.number} to ${order.supplier_name}` });
  return json(c, 200, { order });
});

/** What came in: `lines` are `{ line_id, received }`; none sent, all that is left has come. */
app.post('/:storeId/orders/:orderId/receive', storeOf, async (c) => {
  const orderId = String(c.req.param('orderId'));
  const env = c.env;
  const store = c.get('store');
  const limit = await member(c);
  if (limit) return limit;
  const had = await orders.orderById(env, String(store.id), orderId);
  if (!had) return notFound(c, 'Order not found');
  if (had.status !== 'ordered') return badRequest(c, 'Nothing is awaited from this order: receive is for an order that has been sent');
  const body = ((await jsonBody(c)) ?? {}) as { lines?: { line_id: string; received: number }[] };
  const taken = await orders.receiveOrder(env, String(store.id), had.id, Array.isArray(body.lines) ? body.lines : []);
  if (!taken) return badRequest(c, 'Each line sent must be one of this order’s, with how many units came in');
  await recordAudit(
    env,
    { storeId: String(store.id), actorId: String(c.get('user').id), action: 'order.receive', detail: `order ${taken.order.number}: ${taken.movements.length} lines, ${taken.movements.reduce((sum, m) => sum + m.received, 0)} units in` },
  );
  // the shop's webhook is told now, behind the response
  announceStock(c, String(store.id));
  return json(c, 200, taken);
});

app.post('/:storeId/orders/:orderId/cancel', storeOf, async (c) => {
  const orderId = String(c.req.param('orderId'));
  const env = c.env;
  const store = c.get('store');
  const limit = await member(c);
  if (limit) return limit;
  const had = await orders.orderById(env, String(store.id), orderId);
  if (!had) return notFound(c, 'Order not found');
  if (!['draft', 'ordered'].includes(had.status)) return badRequest(c, 'This order is closed');
  if (had.received_units > 0) return badRequest(c, 'Goods have already come in against this order');
  const order = await orders.cancelOrder(env, String(store.id), had.id);
  if (!order) return notFound(c, 'Order not found');
  await recordAudit(env, { storeId: String(store.id), actorId: String(c.get('user').id), action: 'order.cancel', detail: `order ${order.number} to ${order.supplier_name}` });
  return json(c, 200, { order });
});

// ---- a physical count ----

/** Write what was counted: `lines` are `{ product_id, quantity }`. Only what differs from the book is written. */
app.post('/:storeId/stock/count', storeOf, async (c) => {
  const env = c.env;
  const store = c.get('store');
  const body = ((await jsonBody(c)) ?? {}) as { lines?: unknown; note?: string };
  const read = orders.readCountLines({ lines: body.lines });
  if ('problem' in read) return badRequest(c, read.problem);
  let counted: Awaited<ReturnType<typeof orders.countStock>>;
  try {
    counted = await orders.countStock(env, String(store.id), read.lines, { note: String(body.note ?? '') });
  } catch (err) {
    if ((err as Error).message === 'Product not found') return notFound(c, 'Product not found');
    throw err;
  }
  await recordAudit(
    env,
    { storeId: String(store.id), actorId: String(c.get('user').id), action: 'stock.count', detail: `${counted.counted} counted, ${counted.changed} changed` },
  );
  announceStock(c, String(store.id));
  // what changed is what the owner is told; what matched the book needs no telling
  return json(c, 200, { counted: counted.counted, changed: counted.changed, lines: counted.lines.filter((l) => l.delta !== 0) });
});

export default app;
