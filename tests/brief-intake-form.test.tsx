// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { BriefIntakeForm } from '@/components/BriefIntakeForm';
import { StatusBadge } from '@/components/StatusBadge';

const pushMock = vi.fn();
const refreshMock = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: pushMock,
    refresh: refreshMock,
  }),
}));

describe('StatusBadge and BriefIntakeForm UI', () => {
  beforeEach(() => {
    pushMock.mockReset();
    refreshMock.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('renders StatusBadge with non-color-only text label, whitespace-nowrap, and aria-hidden SVG icon', () => {
    const { container } = render(
      <div>
        <StatusBadge status="PENDING_APPROVAL" kind="deal" />
        <StatusBadge status="FAILED" kind="payment" />
        <StatusBadge status="DISPATCHED_SIMULATED" kind="recovery" />
      </div>
    );

    expect(screen.getByText('Pending Approval')).toBeTruthy();
    expect(screen.getByText('Payment Failed')).toBeTruthy();
    expect(screen.getByText('Recovery Logged (Simulated)')).toBeTruthy();

    const svgs = container.querySelectorAll('svg');
    expect(svgs).toHaveLength(3);
    for (const svg of svgs) {
      expect(svg.getAttribute('aria-hidden')).toBe('true');
    }

    const pills = container.querySelectorAll('span.whitespace-nowrap');
    expect(pills).toHaveLength(3);
  });

  it('populates sample USD and NGN briefs without auto-submitting', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    render(<BriefIntakeForm />);

    const currencySelect = screen.getByLabelText(/billing currency/i) as HTMLSelectElement;
    const briefInput = screen.getByLabelText(/client message or project brief/i) as HTMLTextAreaElement;

    fireEvent.click(screen.getByRole('button', { name: /load ngn sample brief/i }));
    expect(currencySelect.value).toBe('NGN');
    expect(briefInput.value).toContain('₦');
    expect(fetchMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /load usd sample brief/i }));
    expect(currencySelect.value).toBe('USD');
    expect(briefInput.value).toContain('$');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows accessible role="alert" summary on short input and preserves form state on API error', async () => {
    render(<BriefIntakeForm />);

    const briefInput = screen.getByLabelText(/client message or project brief/i) as HTMLTextAreaElement;
    fireEvent.change(briefInput, { target: { value: 'short' } });
    fireEvent.click(
      screen.getByRole('button', { name: /generate structured milestones/i })
    );

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('at least 10 characters');
    expect(briefInput.value).toBe('short');

    // Server error preserves brief & currency
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({ error: 'AI service is not configured on the server.' }),
          { status: 503, headers: { 'Content-Type': 'application/json' } }
        )
      )
    );

    const validText = 'Build an onboarding portal for $3,000 in 2 milestones.';
    fireEvent.change(briefInput, { target: { value: validText } });
    fireEvent.click(
      screen.getByRole('button', { name: /generate structured milestones/i })
    );

    const serverAlert = await screen.findByRole('alert');
    expect(serverAlert.textContent).toContain('AI service is not configured');
    expect(briefInput.value).toBe(validText);
  });

  it('disables submit during in-flight request, posts { rawBrief, preferredCurrency }, and routes to /deals/[id]', async () => {
    let resolveFetch!: (value: Response) => void;
    const fetchPromise = new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    });
    const fetchMock = vi.fn(() => fetchPromise);
    vi.stubGlobal('fetch', fetchMock);

    render(<BriefIntakeForm />);

    fireEvent.click(screen.getByRole('button', { name: /load ngn sample brief/i }));
    const submitBtn = screen.getByRole('button', {
      name: /generate structured milestones/i,
    }) as HTMLButtonElement;

    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(submitBtn.disabled).toBe(true);
      expect(submitBtn.getAttribute('aria-busy')).toBe('true');
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/deals');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toMatchObject({
      preferredCurrency: 'NGN',
    });

    resolveFetch(
      new Response(JSON.stringify({ deal: { id: 'deal_ngn_123' } }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    await waitFor(() => {
      expect(pushMock).toHaveBeenCalledWith('/deals/deal_ngn_123');
      expect(refreshMock).toHaveBeenCalledTimes(1);
    });
  });

  it('does not render a stray "0" inside role="alert" when 400 fieldErrors arrays are empty', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            error: 'Validation failed',
            fieldErrors: { rawBrief: [], preferredCurrency: [] },
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        )
      )
    );

    render(<BriefIntakeForm />);

    const briefInput = screen.getByLabelText(/client message or project brief/i) as HTMLTextAreaElement;
    fireEvent.change(briefInput, {
      target: { value: 'Build a billing portal for $2,500 across two milestones.' },
    });
    fireEvent.click(
      screen.getByRole('button', { name: /generate structured milestones/i })
    );

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('Validation failed');
    expect(alert.textContent).not.toContain('0');
    expect(alert.querySelector('ul')).toBeNull();
  });
});
