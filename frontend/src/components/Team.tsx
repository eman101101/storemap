import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../contexts';
import { Modal, copyToClipboard } from './ui';
import type { AuditEntry, StoreMember } from '../types';

/** Who may read the activity log: the API answers 403 to anyone else. */
const canSeeActivity = (role: string) => role === 'owner' || role === 'manager';

/** Who invited a member, as the roster says it — '' when there is nobody to name. */
const inviterOf = (m: StoreMember) => m.invited_by_name || (m.invited_by ? 'a removed account' : '');

/** The name in a "Name (slug)" or "label (prefix)" detail: all before its last bracketed part. */
const named = (detail: string) => detail.replace(/ \([^()]*\)$/, '');

/** One entry of the log as a sentence: who did what. `detail` is read in the
 *  shape its action keeps it (shared/auditActions.ts, which lists them, says which). */
function auditLine(e: AuditEntry): string {
  const who = e.actor_name;
  const member = e.target_name || 'a removed account';
  switch (e.action) {
    case 'member.invite': return `${who} invited ${e.target} as ${e.detail}`;
    case 'member.role': {
      const [from, to] = e.detail.split(' → ');
      return `${who} changed ${member}'s role from ${from} to ${to}`;
    }
    case 'member.remove': return `${who} removed ${member} (${e.detail})`;
    case 'member.join': return `${who} joined the team as ${e.detail}`;
    case 'store.delete': return `${who} deleted the store ${named(e.detail)}`;
    case 'store.duplicate': return `${who} duplicated this store as ${named(e.detail)}`;
    case 'store.import': return `${who} imported this store from a file`;
    case 'shopify.connect': return `${who} connected Shopify (${e.detail})`;
    case 'shopify.disconnect': return `${who} disconnected Shopify${e.detail ? ` (${e.detail})` : ''}`;
    case 'shopify.sync': return `${who} synced Shopify (${e.detail})`;
    case 'google.connect': return `${who} turned on the Google feeds (${e.detail})`;
    case 'google.disconnect': return `${who} turned off the Google feeds${e.detail ? ` (store code ${e.detail})` : ''}`;
    case 'order.create': return `${who} raised ${e.detail}`;
    case 'order.send': return `${who} sent ${e.detail}`;
    case 'order.receive': return `${who} received ${e.detail}`;
    case 'order.cancel': return `${who} cancelled ${e.detail}`;
    case 'stock.count': return `${who} counted stock (${e.detail})`;
    case 'apikey.create': return `${who} created API key ${named(e.detail)}`;
    case 'apikey.revoke': return `${who} revoked API key ${named(e.detail)}`;
  }
}

/** How long ago, in the words the editor's history panel uses (relTime in editor/HistoryPanel.tsx). */
function relTime(ms: number): string {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}

/** Team management modal — roster, invite with copyable link, role changes, and the log of what was done. */
export function TeamModal({ storeId, onClose }: { storeId: string; onClose: () => void }) {
  const { user } = useAuth();
  const [members, setMembers] = useState<StoreMember[] | null>(null);
  const [myRole, setMyRole] = useState('viewer');
  // the latest entries of the log — null until they are read (and for everyone the API would refuse)
  const [activity, setActivity] = useState<AuditEntry[] | null>(null);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('stock');
  const [inviteUrl, setInviteUrl] = useState('');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [removing, setRemoving] = useState<{ user_id: string; email: string; name: string } | null>(null);

  const load = useCallback(() => {
    api.members(storeId).then((r) => {
      setMembers(r.members);
      setMyRole(r.role);
      // read only where the API would answer: a viewer's log is not theirs to see
      if (canSeeActivity(r.role)) api.storeAudit(storeId, { limit: 30 }).then((a) => setActivity(a.entries)).catch(() => setError('Could not load the activity log'));
    }).catch((e) => setError(e.message));
  }, [storeId]);
  useEffect(() => { load(); }, [load]);

  const invite = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      const r = await api.inviteMember(storeId, email, role);
      setInviteUrl(r.inviteUrl);
      setEmail('');
      load(); // the log shows the invite among the latest
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invite failed');
    }
  };

  const copyLink = async () => {
    if (await copyToClipboard(inviteUrl)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } else {
      setError('Could not copy the link — select it and copy manually.');
    }
  };

  const removeMember = async () => {
    if (!removing) return;
    setError('');
    try {
      await api.removeMember(storeId, removing.user_id);
      setRemoving(null);
      load();
    } catch (err) {
      setRemoving(null);
      setError(err instanceof Error ? err.message : 'Could not remove that member');
    }
  };

  const canManage = myRole === 'owner';
  const canInvite = myRole === 'owner' || myRole === 'manager';

  return (
    <>
      <Modal title="Team" onClose={onClose}>
        {error && <div className="error-note">{error}</div>}
        {members === null ? (
          <p className="muted">Loading…</p>
        ) : (
          <div className="stack">
            {members.map((m) => (
              <div key={m.user_id} className="member-row">
                <div className="member-info">
                  <b>{m.name || m.email}</b>
                  <span className="muted">{m.email}</span>
                  {inviterOf(m) && <span className="muted">invited by {inviterOf(m)}</span>}
                </div>
                <span className={`badge ${m.role === 'owner' ? '' : 'gray'}`}>{m.role}</span>
                {canManage && m.role !== 'owner' && (
                  <>
                    <select
                      className="select"
                      style={{ width: 110 }}
                      value={m.role}
                      onChange={(e) => api.updateMemberRole(storeId, m.user_id, e.target.value).then(load).catch((err) => setError(err.message))}
                    >
                      <option value="manager">Editor</option>
                      <option value="layout">Layout</option>
                      <option value="stock">Stock</option>
                      <option value="viewer">Viewer</option>
                    </select>
                    <button
                      className="btn sm ghost"
                      title="Remove from team"
                      onClick={() => setRemoving(m)}
                    >
                      ✕
                    </button>
                  </>
                )}
              </div>
            ))}
          </div>
        )}

        {canInvite && (
          <>
            <div className="divider">invite</div>
            <form onSubmit={invite} className="field-row">
              <input className="input" type="email" placeholder="employee@shop.com" value={email} onChange={(e) => setEmail(e.target.value)} required />
              <select className="select" style={{ width: 150 }} value={role} onChange={(e) => setRole(e.target.value)}>
                {myRole === 'owner' && <option value="manager">Editor</option>}
                {myRole === 'owner' && <option value="layout">Layout</option>}
                <option value="stock">Stock</option>
                <option value="viewer">Viewer</option>
              </select>
              <button className="btn primary">Invite</button>
            </form>
            {inviteUrl && (
              <div className="invite-link">
                <div className="public-link-row">
                  <code>{inviteUrl}</code>
                  <button className="btn sm" onClick={copyLink}>{copied ? '✓ Copied' : 'Copy link'}</button>
                </div>
                <p className="muted" style={{ fontSize: 12, margin: '6px 0 0' }}>
                  Send this link to the employee — it works for 48 hours and only for the invited email. They sign in with the same sign-in you use, as that address.
                </p>
              </div>
            )}
          </>
        )}
        {!canInvite && <p className="muted" style={{ marginTop: 12 }}>Only owners and managers can invite.</p>}
        {canSeeActivity(myRole) && activity !== null && (
          <>
            <div className="divider">recent activity</div>
            <ul className="activity-list" aria-label="Recent activity">
              {activity.length === 0 ? (
                <li className="muted">No activity yet.</li>
              ) : (
                activity.map((e) => (
                  <li key={e.id}>
                    <span>{auditLine(e)}</span>
                    <span className="muted">{relTime(e.created_at * 1000)}</span>
                  </li>
                ))
              )}
            </ul>
          </>
        )}
        <div className="modal-actions">
          <span className="muted" style={{ marginRight: 'auto', fontSize: 12 }}>You are: {myRole}{user ? ` · ${user.email}` : ''}</span>
          <button className="btn" onClick={onClose}>Close</button>
        </div>
      </Modal>
      {removing && (
        <Modal title={`Remove ${removing.name || removing.email}?`} onClose={() => setRemoving(null)}>
          <p className="muted">They immediately lose access to this store.</p>
          <div className="modal-actions">
            <button className="btn" onClick={() => setRemoving(null)}>Cancel</button>
            <button className="btn danger" onClick={removeMember}>Remove</button>
          </div>
        </Modal>
      )}
    </>
  );
}

/** /invite/:token — preview the invitation, sign in if needed, accept. */
export default function InviteAcceptPage() {
  const { token = '' } = useParams();
  const { user, loading, refresh } = useAuth();
  const navigate = useNavigate();
  const [info, setInfo] = useState<{ storeName: string; role: string; email: string } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.invitationInfo(token).then((r) => setInfo(r.invitation)).catch((e) => setError(e.message));
  }, [token]);

  const accept = async () => {
    setBusy(true);
    setError('');
    try {
      const r = await api.acceptInvitation(token);
      await refresh();
      navigate(`/dashboard/stores/${r.storeId}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not accept');
      setBusy(false);
    }
  };

  return (
    <main className="auth-wrap">
      <div className="card auth-card">
        <h1>Join the team</h1>
        {error ? (
          <>
            <div className="error-note">{error}</div>
            <Link className="btn block" to="/">Back to the map</Link>
          </>
        ) : !info ? (
          <p className="muted">Loading invitation…</p>
        ) : (
          <>
            <p className="muted" style={{ marginTop: 0 }}>
              You've been invited to <b>{info.storeName}</b> as <b>{info.role}</b>
              {info.role === 'stock' && ' — adjust stock and edit products'}
              {info.role === 'layout' && ' — draw the map; catalog stays read-only'}
              {info.role === 'manager' && ' — edit maps, catalog and settings'}
              {info.role === 'viewer' && ' — view-only access'}
              .
            </p>
            {loading ? (
              <p className="muted">…</p>
            ) : user ? (
              <>
                {user.email?.toLowerCase() !== info.email.toLowerCase() && (
                  <div className="warn-note">
                    This invitation was sent to <b>{info.email}</b> — you're signed in as {user.email}.
                    Sign in with the invited account to accept.
                  </div>
                )}
                <button className="btn primary block" disabled={busy || user.email?.toLowerCase() !== info.email.toLowerCase()} onClick={accept}>
                  {busy ? 'Joining…' : 'Accept invitation'}
                </button>
                <button className="btn block" onClick={async () => { await api.logout(); await refresh(); }}>Sign in as {info.email}</button>
              </>
            ) : (
              <>
                <Link className="btn primary block" to={`/login?next=${encodeURIComponent(`/invite/${token}`)}`}>
                  Sign in to accept ({info.email})
                </Link>
              </>
            )}
          </>
        )}
      </div>
    </main>
  );
}
