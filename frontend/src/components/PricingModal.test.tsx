import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { AuthContext } from '../App';
import PricingModal, { storagePriceCents } from './PricingModal';
import { api } from '../api';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const renderModal = (stripe: boolean, stripeCentsPer200Mb = 50) =>
  render(
    <AuthContext.Provider
      value={{
        user: {
          id: 'u1',
          email: 'owner@example.com',
          name: 'Owner',
          avatar_url: '',
          provider: 'dev',
          photo_bytes_used: 0,
          photo_bytes_quota: 200 * 1048576,
        },
        providers: { hanko: false, dev: true, stripe, stripeCentsPer200Mb },
        loading: false,
        refresh: vi.fn(async () => {}),
      }}
    >
      <PricingModal onClose={vi.fn()} />
    </AuthContext.Provider>
  );

describe('PricingModal', () => {
  it('defaults added storage to 200 MB (not 250 MB)', () => {
    renderModal(false);
    const input = screen.getByLabelText('Storage amount in megabytes') as HTMLInputElement;
    expect(input.value).toBe('200');
  });

  it('shows Stripe price for 200 MB ($0.50) and updates when the amount changes', () => {
    renderModal(true, 50);
    expect(screen.getByRole('button', { name: 'Pay $0.50 with Stripe' })).toBeTruthy();
    const input = screen.getByLabelText('Storage amount in megabytes');
    fireEvent.change(input, { target: { value: '600' } });
    expect(screen.getByRole('button', { name: 'Pay $1.50 with Stripe' })).toBeTruthy();
  });

  it('calls api.addStorage with 200 MB when clicked', async () => {
    const spy = vi.spyOn(api, 'addStorage').mockResolvedValue({
      photo_bytes_used: 0,
      photo_bytes_quota: 400 * 1048576,
      added: 200 * 1048576,
    });
    renderModal(false);
    fireEvent.click(screen.getByRole('button', { name: 'Fill up' }));
    await waitFor(() => expect(screen.getByText('Added 200 MB of photo storage.')).toBeTruthy());
    expect(spy).toHaveBeenCalledWith(200, '/');
  });

  it('storagePriceCents floors at Stripe $0.50 minimum', () => {
    expect(storagePriceCents(200, 50)).toBe(50);
    expect(storagePriceCents(50, 50)).toBe(50);
    expect(storagePriceCents(400, 50)).toBe(100);
  });
});
