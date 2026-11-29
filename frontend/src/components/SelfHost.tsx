import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';

/**
 * The main-branch version of the self-host page: an overview that links to the
 * ``storemaplocal` repo, where the up-to-date local-host steps, the
 * Cloudflare Workers port and the one-click deploy live.
 */

const REPO = 'https://github.com/eman101101/storemap';
const BRANCH = "https://github.com/eman101101/storemaplocal";

function BranchCard({ href, num, title, children }: { href: string; num: string; title: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="card tut-path">
      <span className="num">{num}</span>
      <b>{title}</b>
      <span>{children}</span>
      <span className="tut-branch-cta">Open the storemaplocal repo →</span>
    </a>
  );
}

export default function SelfHost() {
  return (
    <main className="container">
      <article className="tut">
        <header className="tut-head">
          <h1>
            Host your own grocery map <em>for free</em>
          </h1>
          <p>
            StoreMap is one small Node.js process with one SQLite file — no databases to install, no
            services to wire up. Self-host it and you get everything, including the paid-tier features:
            product photos are always included in local mode. Two ways to get there — both free.
          </p>
        </header>

        <div className="tut-callout">
          <b>Heads-up:</b> the newest self-hosting code — the current local-host steps and the
          Cloudflare Workers deployment (D1 + R2, one-click deploy button) — lives on the{' '}
          <a href={BRANCH} target="_blank" rel="noreferrer">
            <code>storemaplocal</code> repo
          </a>
          . The options below link straight to it; merge it into <code>main</code> when you're ready
          to make them official.
        </div>

        <nav className="tut-paths">
          <BranchCard href={`${BRANCH}#local`} num="1" title="Your computer, online">
            Run it on Node.js, then borrow a free public https address with a tunnel
            (Cloudflare quick tunnel or ngrok). Full-featured, real data, $0.
          </BranchCard>
          <BranchCard href={`${BRANCH}#cf`} num="2" title="Cloudflare, always on">
            One click to Workers + D1 + R2 — always online on the free tier, and the
            demo maps seed themselves on first visit.
          </BranchCard>
        </nav>

        <h3 className="tut-choose-title">Which one is for me?</h3>
        <div className="card tut-table-wrap">
          <table className="tut-table tut-choose">
            <thead>
              <tr><th>Way to host</th><th>Cost</th><th>Map survives restarts?</th><th>Best for</th></tr>
            </thead>
            <tbody>
              <tr><td>1 · Your computer</td><td>free</td><td>yes</td><td>trying it, drawing your map</td></tr>
              <tr><td>1 · Your computer + free tunnel</td><td>free</td><td>yes</td><td>real shoppers at $0 — while the computer is on</td></tr>
              <tr><td>2 · Cloudflare Workers (one click)</td><td>free tier</td><td>yes — data lives in D1</td><td>always-on at $0</td></tr>
            </tbody>
          </table>
        </div>

        <section id="signin">
          <h2>Sign-in on your instance — Hanko setup</h2>
          <p>
            Every self-hosted instance includes the paid-tier features. Sign-in runs on{' '}
            <a href="https://www.hanko.io" target="_blank" rel="noreferrer">Hanko</a> — passkeys,
            email passcodes and social sign-in in one widget, already wired in. Connecting a
            project takes about 5 minutes.
          </p>

          <div className="tut-callout">
            <b>Before you start:</b> know your instance's public address (e.g.{' '}
            <code>http://localhost:8787</code> for local runs, or your Workers/custom domain in
            the cloud). Hanko calls it the <b>App URL</b>.
          </div>

          <h3>Connect Hanko (~5 minutes)</h3>
          <ol className="tut-steps">
            <li>
              Create a free account at <a href="https://cloud.hanko.io" target="_blank" rel="noreferrer">cloud.hanko.io</a>{' '}
              and add a project. Set its <b>App URL</b> to your instance's public address — the
              address must match exactly (http vs https, port, no trailing slash).
            </li>
            <li>
              Copy the project's <b>API URL</b> (looks like{' '}
              <code>https://12345678-abcd.hanko.io</code>) and set it for your instance as{' '}
              <code>HANKO_API_URL</code> (an env var for a Node run; Workers →{' '}
              <code>npx wrangler secret put HANKO_API_URL</code>).
            </li>
            <li>
              Restart / redeploy — the sign-in widget appears in the sign-in popup immediately.
              Passkeys and email passcodes work out of the box; add <b>Google</b> (or GitHub,
              Microsoft…) as a provider inside the Hanko console if you want social sign-in.
            </li>
          </ol>

          <div className="tut-callout">
            <b>Troubleshooting:</b> the widget loads but signing in fails with “could not be
            verified” — the App URL in Hanko and the address the site is served from differ.
            The token's audience must equal it; if they can't match, set{' '}
            <code>HANKO_APP_URL</code> to the App URL registered in Hanko. The demo login keeps
            working until you remove <code>ENABLE_DEV_LOGIN</code> — turn it off before going
            public, since it accepts any email.
          </div>
          <p className="muted">
            Prefer zero console clicking? On the Cloudflare deployment, <b>Cloudflare Access</b>{' '}
            protects the dashboard instead (free ≤ 50 users) — see{' '}
            <a href={BRANCH} target="_blank" rel="noreferrer">the storemaplocal repo</a>.
          </p>
        </section>

        <footer className="tut-foot">
          Source: <a href={REPO} target="_blank" rel="noreferrer">github.com/eman101101/storemap</a> ·{' '}
          self-host edition: <a href={BRANCH} target="_blank" rel="noreferrer">storemaplocal</a>.
          <div className="hero-actions" style={{ marginTop: 18 }}>
            <Link to="/" className="btn primary">Browse the demo maps</Link>
            <Link to="/login" className="btn">Sign in and build your map</Link>
          </div>
        </footer>
      </article>
    </main>
  );
}
