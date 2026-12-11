// @vitest-environment jsdom

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { DealApprovalWorkspace } from '@/components/DealApprovalWorkspace';
import {
  type DealDetailDTO,
  MilestoneEditorList,
} from '@/components/MilestoneEditorList';

const pushMock = vi.fn();
const refreshMock = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: pushMock,
    refresh: refreshMock,
  }),
}));

function makeDeal(overrides: Partial<DealDetailDTO> = {}): DealDetailDTO {
  return {
    id: 'deal_stripe_ui_1',
    title: 'Stripe UI Test Deal',
    clientName: 'Acme Studio',
    clientEmail: 'billing@acmestudio.test',
    rawBrief: 'Build Stripe Checkout milestone workflow.',
    currency: 'USD',
    totalAmountMinor: 250_000,
    status: 'APPROVED',
    aiSummary: 'Two-milestone checkout workflow.',
    createdAt: '2026-12-10T12:00:00.000Z',
    updatedAt: '2026-12-10T12:00:00.000Z',
    milestones: [
      {
        id: 'ms_ui_1',
        sequenceOrder: 1,
        title: 'Phase 1: Foundation',
        deliverableSummary: 'API & schema integration',
        dueDays: 7,
        currency: 'USD',
        amountMinor: 100_000,
        approvalStatus: 'APPROVED',
        paymentStatus: 'UNPAID',
        paymentSessions: [],
      },
      {
        id: 'ms_ui_2',
        sequenceOrder: 2,
        title: 'Phase 2: Launch',
        deliverableSummary: 'Production rollout',
        dueDays: 14,
        currency: 'USD',
        amountMinor: 150_000,
        approvalStatus: 'PENDING_APPROVAL',
        paymentStatus: 'UNPAID',
        paymentSessions: [],
      },
    ],
    approvalEvents: [],
    auditLogs: [],
    ...overrides,
  };
}

describe('Milestone Checkout UI & Workspace Webhook Banners', () => {
  beforeEach(() => {
    pushMock.mockReset();
    refreshMock.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('hides Generate Payment Link for unapproved (PENDING_APPROVAL, DRAFT, REJECTED) and PAID milestones', () => {
    const deal = makeDeal({
      status: 'IN_PROGRESS',
      milestones: [
        {
          id: 'ms_pending',
          sequenceOrder: 1,
          title: 'Pending Milestone',
          deliverableSummary: 'Needs human approval',
          dueDays: 5,
          currency: 'USD',
          amountMinor: 100_000,
          approvalStatus: 'PENDING_APPROVAL',
          paymentStatus: 'UNPAID',
          paymentSessions: [],
        },
        {
          id: 'ms_rejected',
          sequenceOrder: 2,
          title: 'Rejected Milestone',
          deliverableSummary: 'Rejected scope',
          dueDays: 5,
          currency: 'USD',
          amountMinor: 100_000,
          approvalStatus: 'REJECTED',
          paymentStatus: 'UNPAID',
          paymentSessions: [],
        },
        {
          id: 'ms_paid',
          sequenceOrder: 3,
          title: 'Paid Milestone',
          deliverableSummary: 'Already paid',
          dueDays: 5,
          currency: 'USD',
          amountMinor: 100_000,
          approvalStatus: 'APPROVED',
          paymentStatus: 'PAID',
          paymentSessions: [],
        },
      ],
    });

    const { container } = render(<MilestoneEditorList deal={deal} />);
    expect(
      screen.queryByRole('button', { name: /generate payment link/i })
    ).toBeNull();
    expect(container.innerHTML).not.toContain('checkout.stripe.com');
  });

  it('disables Generate Payment Link when edits are unsaved and generates/displays/copies checkoutUrl on click without client-tampered fields', async () => {
    const deal = makeDeal({
      milestones: [
        {
          id: 'ms_ui_1',
          sequenceOrder: 1,
          title: 'Phase 1: Foundation',
          deliverableSummary: 'API & schema integration',
          dueDays: 7,
          currency: 'USD',
          amountMinor: 100_000,
          approvalStatus: 'APPROVED',
          paymentStatus: 'UNPAID',
          paymentSessions: [],
        },
      ],
    });

    const clipboardWriteMock = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: clipboardWriteMock },
    });

    const syncedDeal = makeDeal({
      status: 'IN_PROGRESS',
      milestones: [
        {
          id: 'ms_ui_1',
          sequenceOrder: 1,
          title: 'Phase 1: Foundation',
          deliverableSummary: 'API & schema integration',
          dueDays: 7,
          currency: 'USD',
          amountMinor: 100_000,
          approvalStatus: 'APPROVED',
          paymentStatus: 'CHECKOUT_CREATED',
          paymentSessions: [
            {
              id: 'ps_ui_1',
              stripeSessionId: 'cs_test_ui_1',
              checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_test_ui_1',
              currency: 'USD',
              amountMinor: 100_000,
              status: 'open',
              expiresAt: null,
              createdAt: '2026-12-10T12:05:00.000Z',
            },
          ],
        },
      ],
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/milestones/ms_ui_1/checkout') {
        return new Response(
          JSON.stringify({
            paymentSessionId: 'ps_ui_1',
            stripeSessionId: 'cs_test_ui_1',
            checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_test_ui_1',
            amountMinor: 100_000,
            currency: 'USD',
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === `/api/deals/${deal.id}`) {
        return new Response(JSON.stringify({ deal: syncedDeal }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const onDealUpdated = vi.fn();
    const { container } = render(
      <MilestoneEditorList deal={deal} onDealUpdated={onDealUpdated} />
    );

    const generateBtn = screen.getByRole('button', {
      name: /generate payment link/i,
    }) as HTMLButtonElement;
    expect(generateBtn.disabled).toBe(false);

    // Dirty edit disables checkout button
    const titleInput = screen.getByLabelText(/^deal title$/i) as HTMLInputElement;
    fireEvent.change(titleInput, { target: { value: 'Modified Title' } });
    await waitFor(() => {
      expect(generateBtn.disabled).toBe(true);
      expect(container.textContent).toContain(
        'Save milestone changes before generating a payment link.'
      );
    });

    // Revert edit -> enabled again
    fireEvent.change(titleInput, { target: { value: deal.title } });
    await waitFor(() => {
      expect(generateBtn.disabled).toBe(false);
    });

    fireEvent.click(generateBtn);

    await waitFor(() => {
      expect(onDealUpdated).toHaveBeenCalledWith(syncedDeal);
      expect(refreshMock).toHaveBeenCalledTimes(1);
    });

    const [checkoutUrlCalled, checkoutInit] = fetchMock.mock
      .calls[0] as unknown as [string, RequestInit];
    expect(checkoutUrlCalled).toBe('/api/milestones/ms_ui_1/checkout');
    expect(checkoutInit.method).toBe('POST');
    expect(JSON.parse(String(checkoutInit.body))).toEqual({});

    const stripeLink = await screen.findByRole('link', {
      name: /open stripe checkout/i,
    });
    expect(stripeLink.getAttribute('href')).toBe(
      'https://checkout.stripe.com/c/pay/cs_test_ui_1'
    );

    const copyBtn = screen.getByRole('button', { name: /copy payment link/i });
    fireEvent.click(copyBtn);
    await waitFor(() => {
      expect(clipboardWriteMock).toHaveBeenCalledWith(
        'https://checkout.stripe.com/c/pay/cs_test_ui_1'
      );
      expect(container.textContent).toContain('Copied');
    });

    // Active CHECKOUT_CREATED disables duplicate link generation
    expect(
      (
        screen.getByRole('button', {
          name: /generate payment link/i,
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true);
  });

  it('allows retry button for FAILED and EXPIRED approved milestones and handles 401 & error alerts', async () => {
    const deal = makeDeal({
      milestones: [
        {
          id: 'ms_failed',
          sequenceOrder: 1,
          title: 'Failed Milestone',
          deliverableSummary: 'Declined test card',
          dueDays: 7,
          currency: 'USD',
          amountMinor: 100_000,
          approvalStatus: 'APPROVED',
          paymentStatus: 'FAILED',
          paymentSessions: [],
        },
        {
          id: 'ms_expired',
          sequenceOrder: 2,
          title: 'Expired Milestone',
          deliverableSummary: 'Session timed out',
          dueDays: 14,
          currency: 'USD',
          amountMinor: 150_000,
          approvalStatus: 'APPROVED',
          paymentStatus: 'EXPIRED',
          paymentSessions: [],
        },
      ],
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({ error: 'Stripe Test Mode key missing.' }),
          { status: 503, headers: { 'Content-Type': 'application/json' } }
        )
      )
    );

    render(<MilestoneEditorList deal={deal} />);
    const buttons = screen.getAllByRole('button', {
      name: /retry payment link/i,
    }) as HTMLButtonElement[];
    expect(buttons).toHaveLength(2);
    expect(buttons[0].disabled).toBe(false);
    expect(buttons[1].disabled).toBe(false);

    fireEvent.click(buttons[0]);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Stripe Test Mode key missing.');

    // 401 redirects to /login
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{"error":"Unauthorized"}', { status: 401 }))
    );
    fireEvent.click(buttons[1]);
    await waitFor(() => {
      expect(pushMock).toHaveBeenCalledWith(
        `/login?next=${encodeURIComponent(`/deals/${deal.id}`)}`
      );
    });
  });

  it('renders ?checkout=success and ?checkout=cancelled banners confirming webhook authority and leaks zero secrets in DOM', () => {
    const deal = makeDeal();

    const { container: successContainer } = render(
      <DealApprovalWorkspace
        initialDeal={deal}
        checkoutStatus="success"
        checkoutMilestoneId="ms_ui_1"
      />
    );
    const successBanner = screen.getByRole('status');
    expect(successBanner.textContent).toContain('Phase 1: Foundation');
    expect(successBanner.textContent).toContain('signed Stripe webhook');
    expect(successContainer.innerHTML).not.toContain('sk_test_');
    expect(successContainer.innerHTML).not.toContain('sk_live_');
    expect(successContainer.innerHTML).not.toContain('whsec_');
    expect(successContainer.innerHTML).not.toContain('AIza');

    cleanup();

    render(
      <DealApprovalWorkspace
        initialDeal={deal}
        checkoutStatus="cancelled"
        checkoutMilestoneId="ms_ui_1"
      />
    );
    const cancelBanner = screen.getByRole('status');
    expect(cancelBanner.textContent).toContain('cancelled');
    expect(cancelBanner.textContent).toContain('verified Stripe webhook');
  });
});
