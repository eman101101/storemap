/**
 * PlanBanner — one line at the top of the owner's pages. It says how the free
 * trial is going, how full the free plan is, or that a card payment is owed,
 * and is the way to the plans. A member whose payments are in order sees
 * nothing here: there is nothing to decide.
 */
import { useAuth, usePlanModal } from '../contexts';
import { photoSize, daysUntil } from './PricingModal';

export default function PlanBanner() {
  const { user } = useAuth();
  const { openPlan } = usePlanModal();
  const plan = user?.membership;
  if (!plan) return null;

  if (plan.state === 'trial') {
    const left = daysUntil(plan.trial_ends_at);
    const ends = new Date(plan.trial_ends_at).toLocaleDateString(undefined, { day: 'numeric', month: 'long' });
    return (
      <div className="plan-banner" role="status">
        <b>Free trial</b>
        <span className="muted">
          {left > 1 ? `${left} days left` : left === 1 ? '1 day left' : 'its last day'} — until {ends}. Add a card to stay a member, or do
          nothing and keep the free plan.
        </span>
        <button type="button" className="btn sm" onClick={() => openPlan()}>
          Manage
        </button>
      </div>
    );
  }

  // D1: a member whose payment Stripe is still retrying has one thing to do: put the card right
  if (plan.active && plan.status === 'past_due') {
    return (
      <div className="plan-banner" role="status">
        <b>Payment due</b>
        <span className="muted">A card payment did not go through. Stripe will try again — update your card to be sure of staying a member.</span>
        <button type="button" className="btn sm" onClick={() => openPlan()}>
          Manage
        </button>
      </div>
    );
  }

  // a member — or an instance where nothing is limited — has nothing to decide
  if (plan.active || !plan.limited) return null;
  const count = ({ used, max }: { used: number; max: number | null }, one: string, many: string) =>
    max === null ? `${used} ${used === 1 ? one : many}` : `${used} of ${max} ${max === 1 ? one : many}`;
  return (
    <div className="plan-banner" role="status">
      <b>Free plan</b>
      <span className="muted">
        {count(plan.stores, 'store', 'stores')} · {count(plan.products, 'product', 'products')} ·{' '}
        {photoSize(Math.max(0, (user?.photo_bytes_quota ?? 0) - (user?.photo_bytes_used ?? 0)))} of photos left
      </span>
      <button type="button" className="btn sm primary" onClick={() => openPlan()}>
        Join{plan.trial_used ? '' : ' — 30 days free'}
      </button>
    </div>
  );
}
