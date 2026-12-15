/** The store's Google panel: off, on with its two addresses, what is not ready, the free plan's gate, a new address, off again. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { GooglePanel, missingLines } from './GooglePanel';
import { PlanModalContext } from '../contexts';
import { api, ApiError } from '../api';
import type { GoogleFeedsSettings, GoogleFeedsStatus } from '../types';

const OFF: GoogleFeedsStatus = {
  connected: false, settings: null, urls: null,
  counts: { products: 412, priced: 400, photographed: 380, listed_photo: 300, counted: 350, ready: 370 },
  last_fetch: {},
};
const SETTINGS: GoogleFeedsSettings = { store_code: 'shop_1', currency: 'USD', pickup_method: '', pickup_sla: 'same day', complete_only: true };
const ON: GoogleFeedsStatus = {
  ...OFF, connected: true, settings: SETTINGS,
  urls: { products: 'https://map.example/api/feeds/google/gf_abc/products.tsv', inventory: 'https://map.example/api/feeds/google/gf_abc/inventory.tsv' },
  last_fetch: { products: '2026-12-14T09:00:00.000Z' },
};

const status = vi.spyOn(api, 'googleStatus');
const save = vi.spyOn(api, 'googleSave');
const rotate = vi.spyOn(api, 'googleRotate');
const disconnect = vi.spyOn(api, 'googleDisconnect');

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderPanel(openPlan = vi.fn()) {
  render(<PlanModalContext.Provider value={{ openPlan }}><GooglePanel storeId="s1" /></PlanModalContext.Provider>);
  return { openPlan };
}

const note = () => document.querySelector('.ok-note, .error-note') as HTMLElement | null;

describe('missingLines', () => {
  it('says what is missing, in the plural and the singular, and how items without a photo are treated', () => {
    expect(missingLines(OFF)).toEqual([
      '12 have no price — Google lists nothing without one.',
      '30 have no photo — Google asks for one. They are left out until they have one.',
      '80 have a photo in a format Google does not list — it names JPEG, WebP, PNG, GIF, BMP and TIFF, not AVIF, which uploads here are often kept as. They go with the photo they have.',
      '62 have never been counted — they go as in stock. Give them a count on the Stock page for stock that keeps itself honest.',
    ]);
    expect(missingLines({ ...OFF, settings: { ...SETTINGS, complete_only: false } })[1]).toMatch(/They go as they are; Google will likely turn them away\.$/);
    const one: GoogleFeedsStatus = {
      ...OFF, counts: { products: 3, priced: 3, photographed: 2, listed_photo: 1, counted: 2, ready: 2 },
    };
    expect(missingLines(one)).toEqual([
      '1 has no photo — Google asks for one. They are left out until they have one.',
      '1 has a photo in a format Google does not list — it names JPEG, WebP, PNG, GIF, BMP and TIFF, not AVIF, which uploads here are often kept as. It goes with the photo it has.',
      '1 has never been counted — it goes as in stock. Give it a count on the Stock page for stock that keeps itself honest.',
    ]);
    // everything in order: nothing to say
    expect(missingLines({ ...OFF, counts: { products: 9, priced: 9, photographed: 9, listed_photo: 9, counted: 9, ready: 9 } })).toEqual([]);
  });
});

describe('GooglePanel', () => {
  it('off: says how many items can go today, and turning on sends what the form holds — then shows the two addresses', async () => {
    status.mockResolvedValue(OFF);
    save.mockResolvedValue(ON);
    renderPanel();
    expect(await screen.findByText('370 of 412 items can go today.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Turn on Google feeds' }));
    fireEvent.change(screen.getByLabelText('Store code'), { target: { value: 'shop_1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    // what the form held: the code typed, and the rest as it starts
    expect(save).toHaveBeenCalledWith('s1', { store_code: 'shop_1', currency: 'USD', pickup_method: '', pickup_sla: 'same day', complete_only: true });
    expect(await screen.findByLabelText('Items feed address')).toHaveValue(ON.urls!.products);
    expect(screen.getByLabelText('Stock feed address')).toHaveValue(ON.urls!.inventory);
    expect(screen.getByText(/under store code shop_1/)).toBeInTheDocument(); // the stock feed has its code
    expect(note()).toHaveClass('ok-note');
    // each address opens, and copies
    expect(screen.getAllByRole('link', { name: 'Open' }).map((a) => a.getAttribute('href'))).toEqual([ON.urls!.products, ON.urls!.inventory]);
  });

  it('copies an address when asked, and says so', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    try {
      status.mockResolvedValue(ON);
      renderPanel();
      await screen.findByLabelText('Items feed address');
      fireEvent.click(screen.getAllByRole('button', { name: 'Copy' })[0]!);
      await waitFor(() => expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument());
      expect(writeText).toHaveBeenCalledWith(ON.urls!.products);
    } finally {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    }
  });

  it('on: says when Google last came, what is not ready, and how to set Merchant Center up', async () => {
    status.mockResolvedValue(ON);
    renderPanel();
    await screen.findByLabelText('Items feed address');
    expect(screen.getByText(/^Google last came: items .* · stock not yet\.$/)).toBeInTheDocument();
    expect(screen.getByText('12 have no price — Google lists nothing without one.')).toBeInTheDocument();
    // the store code the stock feed goes under
    expect(screen.getByText(/under store code shop_1/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Google’s steps' })).toHaveAttribute('href', 'https://support.google.com/merchants/answer/15182106?hl=en');
    // pickup: chosen, a wait is asked for
    expect(screen.queryByLabelText('Ready to pick up')).toBeNull();
    fireEvent.change(screen.getByLabelText('Pickup'), { target: { value: 'reserve' } });
    expect(screen.getByLabelText('Ready to pick up')).toBeInTheDocument();
  });

  it('on the free plan: saving is refused, and the note says why and offers the plans', async () => {
    status.mockResolvedValue(OFF);
    const { openPlan } = renderPanel();
    await screen.findByRole('button', { name: 'Turn on Google feeds' });
    const why = "Google's product feeds are part of the membership. Join to set one up.";
    save.mockRejectedValue(new ApiError(402, why));
    fireEvent.click(screen.getByRole('button', { name: 'Turn on Google feeds' }));
    fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
    expect(await screen.findByText(why)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'See plans' }));
    expect(openPlan).toHaveBeenCalledWith(why);
    // still off
    expect(screen.queryByLabelText('Items feed address')).toBeNull();
  });

  it('a new address, and turning off — each only after a confirm', async () => {
    status.mockResolvedValue(ON);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    renderPanel();
    await screen.findByLabelText('Items feed address');

    // declined: nothing is asked of the server
    fireEvent.click(screen.getByRole('button', { name: 'New address' }));
    fireEvent.click(screen.getByRole('button', { name: 'Turn off' }));
    expect(rotate).not.toHaveBeenCalled();
    expect(disconnect).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    rotate.mockResolvedValue({ ...ON, urls: { products: 'https://map.example/api/feeds/google/gf_new/products.tsv', inventory: 'https://map.example/api/feeds/google/gf_new/inventory.tsv' } });
    fireEvent.click(screen.getByRole('button', { name: 'New address' }));
    await waitFor(() => expect(screen.getByLabelText('Items feed address')).toHaveValue('https://map.example/api/feeds/google/gf_new/products.tsv'));
    expect(note()).toHaveTextContent('New addresses. Paste them into Merchant Center in place of the old ones.');

    disconnect.mockResolvedValue({ ok: true });
    fireEvent.click(screen.getByRole('button', { name: 'Turn off' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Turn on Google feeds' })).toBeInTheDocument());
    expect(screen.queryByLabelText('Items feed address')).toBeNull();
    confirm.mockRestore();
  });
});
