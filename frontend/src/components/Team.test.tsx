/** The Team modal: the roster says who invited each member, and the activity
 *  log tells managers and owners — and only them — what was done to the store. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { TeamModal } from './Team';
import { api } from '../api';
import type { AuditAction, AuditEntry, MemberRole, StoreMember } from '../types';

const member = (id: string, role: MemberRole, extra: Partial<StoreMember> = {}): StoreMember =>
  ({ user_id: id, email: `${id}@shop.com`, name: id[0].toUpperCase() + id.slice(1), role, ...extra });

const OWNER = member('ana', 'owner');
/** Invited by the owner: what the roster carries since invitations were recorded. */
const BOB = member('bob', 'stock', { invited_by: 'ana', invited_by_name: 'Ana' });
/** A member from before that: no inviter to show. */
const SAM = member('sam', 'viewer');

/** An entry of the log, two hours old unless a test says otherwise. */
function entry(action: AuditAction, patch: Partial<AuditEntry> = {}): AuditEntry {
  return {
    id: crypto.randomUUID(), action, actor_id: 'ana', actor_name: 'Ana', actor_email: 'ana@shop.com',
    target: '', target_name: '', detail: '', created_at: Math.floor(Date.now() / 1000) - 2 * 3600, ...patch,
  };
}
/** An entry `secondsAgo`. */
const ago = (secondsAgo: number, action: AuditAction, patch: Partial<AuditEntry> = {}) =>
  entry(action, { ...patch, created_at: Math.floor(Date.now() / 1000) - secondsAgo });

const ACTIVITY: AuditEntry[] = [
  entry('member.role', { target: 'bob', target_name: 'Bob', detail: 'stock → manager' }),
  entry('shopify.connect', { detail: 'shop.myshopify.com' }),
  entry('apikey.revoke', { target: 'k1', detail: 'Till (skm_a1b2c3)' }),
];

function renderTeam({
  role = 'owner', members = [OWNER, BOB, SAM], activity = [] as AuditEntry[],
}: { role?: MemberRole; members?: StoreMember[]; activity?: AuditEntry[] } = {}) {
  const roster = vi.spyOn(api, 'members').mockResolvedValue({ members, role });
  const audit = vi.spyOn(api, 'storeAudit').mockResolvedValue({ entries: activity, more: false });
  const onClose = vi.fn();
  render(<MemoryRouter><TeamModal storeId="s1" onClose={onClose} /></MemoryRouter>);
  return { roster, audit, onClose };
}

const activityList = () => screen.queryByRole('list', { name: 'Recent activity' });
const rowOf = (name: string) => screen.getByText(name).closest('.member-row') as HTMLElement;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('the roster', () => {
  it('says who invited each invited member', async () => {
    renderTeam();
    expect(await screen.findByText('invited by Ana')).toBeInTheDocument(); // on Bob's row, once loaded
    expect(within(rowOf('Bob')).getByText('invited by Ana')).toBeInTheDocument();
  });

  it('says nothing for the owner, nor for a member from before invitations were recorded', async () => {
    renderTeam();
    await waitFor(() => expect(rowOf('Sam')).toBeInTheDocument());
    expect(within(rowOf('Ana')).queryByText(/invited by/)).toBeNull();
    expect(within(rowOf('Sam')).queryByText(/invited by/)).toBeNull();
    expect(screen.getAllByText(/invited by/)).toHaveLength(1);
  });

  it('still names an inviter whose account is gone — as a removed account', async () => {
    renderTeam({ members: [OWNER, { ...BOB, invited_by_name: null }] });
    expect(await screen.findByText('invited by a removed account')).toBeInTheDocument();
  });
});

describe('recent activity', () => {
  it('asks for the latest 30 entries, and lists them in plain English with how long ago', async () => {
    renderTeam({
      activity: [
        ago(10, 'member.role', { target: 'bob', target_name: 'Bob', detail: 'stock → manager' }),
        ago(3 * 60, 'shopify.connect', { detail: 'shop.myshopify.com' }),
        ago(2 * 3600, 'apikey.revoke', { target: 'k1', detail: 'Till (skm_a1b2c3)' }),
        ago(5 * 86400, 'apikey.create', { target: 'k0', detail: 'Back office (skm_zzz999)' }),
      ],
    });
    const list = within(await waitFor(() => screen.getByRole('list', { name: 'Recent activity' })));
    expect(api.storeAudit).toHaveBeenCalledWith('s1', { limit: 30 });
    expect(list.getByText("Ana changed Bob's role from stock to manager")).toBeInTheDocument();
    expect(list.getByText('Ana connected Shopify (shop.myshopify.com)')).toBeInTheDocument();
    expect(list.getByText('Ana revoked API key Till')).toBeInTheDocument(); // the label, not the key or its prefix
    expect(list.getByText('Ana created API key Back office')).toBeInTheDocument();
    // newest first
    expect(list.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      "Ana changed Bob's role from stock to managerjust now",
      'Ana connected Shopify (shop.myshopify.com)3 min ago',
      'Ana revoked API key Till2 h ago',
      'Ana created API key Back office5 d ago',
    ]);
  });

  it('words the rest of what the log records', async () => {
    renderTeam({
      activity: [
        entry('member.invite', { target: 'bob@shop.com', detail: 'stock' }),
        entry('member.remove', { target: 'bob', target_name: 'Bob', detail: 'manager' }),
        entry('member.join', { actor_id: 'bob', actor_name: 'Bob', target: 'bob', target_name: 'Bob', detail: 'stock' }),
        entry('member.role', { target: 'sam', target_name: 'a removed account', detail: 'viewer → stock' }),
        entry('store.duplicate', { target: 's2', detail: 'Spare Mart (spare-mart)' }),
        entry('store.import', { detail: 'Restored Mart (restored-mart)' }),
        entry('store.delete', { detail: 'Doomed Mart (doomed-mart)' }),
        entry('shopify.disconnect', { detail: 'shop.myshopify.com' }),
        entry('shopify.sync', { detail: '12 created, 30 updated' }),
        entry('google.connect', { detail: 'store code shop_1' }),
        entry('google.disconnect', { detail: '' }),
        entry('order.create', { detail: 'order 3 to Acme Foods, 120 units' }),
        entry('order.send', { detail: 'order 3 to Acme Foods' }),
        entry('order.receive', { detail: 'order 3: 12 lines, 120 units in' }),
        entry('order.cancel', { detail: 'order 3 to Acme Foods' }),
        entry('stock.count', { detail: '312 counted, 45 changed' }),
      ],
    });
    const list = within(await waitFor(() => screen.getByRole('list', { name: 'Recent activity' })));
    for (const line of [
      'Ana invited bob@shop.com as stock',
      'Ana removed Bob (manager)',
      'Bob joined the team as stock',
      "Ana changed a removed account's role from viewer to stock",
      'Ana duplicated this store as Spare Mart',
      'Ana imported this store from a file',
      'Ana deleted the store Doomed Mart',
      'Ana disconnected Shopify (shop.myshopify.com)',
      'Ana synced Shopify (12 created, 30 updated)',
      'Ana turned on the Google feeds (store code shop_1)',
      'Ana turned off the Google feeds',
      'Ana raised order 3 to Acme Foods, 120 units',
      'Ana sent order 3 to Acme Foods',
      'Ana received order 3: 12 lines, 120 units in',
      'Ana cancelled order 3 to Acme Foods',
      'Ana counted stock (312 counted, 45 changed)',
    ]) {
      expect(list.getByText(line), line).toBeInTheDocument();
    }
  });

  it('says so when nothing has happened yet', async () => {
    renderTeam();
    const section = within(await waitFor(() => screen.getByRole('list', { name: 'Recent activity' })));
    expect(section.getByText('No activity yet.')).toBeInTheDocument();
  });

  it('is for managers and owners: a member below that rank gets no section, and nothing is asked of the API', async () => {
    for (const role of ['viewer', 'stock', 'layout'] as const) {
      const { audit } = renderTeam({ role });
      await waitFor(() => expect(rowOf('Bob')).toBeInTheDocument());
      expect(activityList(), role).toBeNull();
      expect(screen.queryByText('No activity yet.'), role).toBeNull();
      expect(screen.queryByText('recent activity'), role).toBeNull();
      expect(audit, role).not.toHaveBeenCalled();
      cleanup();
    }
    for (const role of ['manager', 'owner'] as const) {
      renderTeam({ role });
      expect(await waitFor(() => screen.getByRole('list', { name: 'Recent activity' })), role).toBeInTheDocument();
      cleanup();
    }
  });

  it('shows an invite in the log as soon as it is sent', async () => {
    const { audit } = renderTeam({ activity: ACTIVITY });
    vi.spyOn(api, 'inviteMember').mockResolvedValue({ inviteUrl: 'http://localhost/invite/tok', role: 'stock', email: 'new@shop.com' });
    await waitFor(() => expect(audit).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByPlaceholderText('employee@shop.com'), { target: { value: 'new@shop.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Invite' }));
    await waitFor(() => expect(audit).toHaveBeenCalledTimes(2));
  });

  it('a log that cannot be read is an error note — the roster still shows', async () => {
    vi.spyOn(api, 'members').mockResolvedValue({ members: [OWNER, BOB], role: 'owner' });
    vi.spyOn(api, 'storeAudit').mockRejectedValue(new Error('D1 is down'));
    render(<MemoryRouter><TeamModal storeId="s1" onClose={vi.fn()} /></MemoryRouter>);
    expect(await screen.findByText('Could not load the activity log')).toBeInTheDocument();
    expect(rowOf('Bob')).toBeInTheDocument();
    expect(activityList()).toBeNull();
  });
});
