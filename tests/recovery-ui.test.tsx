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
import type {
  DealDetailDTO,
  MilestoneDTO,
  RecoveryFollowUpDTO,
} from '@/components/MilestoneEditorList';
import { PaymentRecoveryTimeline } from '@/components/PaymentRecoveryTimeline';

const pushMock = vi.fn();
const refreshMock = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: pushMock,
    refresh: refreshMock,
  }),
}));

function makeMilestones(): MilestoneDTO[] {
  return [
    {
      id: 'ms_failed_1',
      sequenceOrder: 1,
      title: 'Design & Wireframes',
      deliverableSummary: 'Figma screens and component specs',
      dueDays: 7,
      currency: 'USD',
      amountMinor: 150_000,
      approvalStatus: 'APPROVED',
      paymentStatus: 'FAILED',
      paymentSessions: [],
    },
    {
      id: 'ms_paid_2',
      sequenceOrder: 2,
      title: 'Final Launch',
      deliverableSummary: 'Production deployment',
      dueDays: 14,
      currency: 'USD',
      amountMinor: 200_000,
      approvalStatus: 'APPROVED',
      paymentStatus: 'UNPAID',
      paymentSessions: [],
    },
  ];
}

function makeRecoveries(): RecoveryFollowUpDTO[] {
  return [
    {
      id: 'rec_ai_1',
      dealId: 'deal_rec_ui_1',
      milestoneId: 'ms_failed_1',
      triggerEventId: 'evt_pi_failed_ui_1',
      failureReason: 'Your card has insufficient funds.',
      failureCode: 'card_declined',
      declineCode: 'insufficient_funds',
      draftSubject: 'Action needed: Retry $1,500.00 payment for Design & Wireframes',
      draftBody: 'Hi Acme,\n\nYour card had insufficient funds. Please retry with another card.',
      suggestedAction: 'Send fresh Retry Payment Link to client.',
      deliveryMode: 'SIMULATED_OUTBOX',
      status: 'DISPATCHED_SIMULATED',
      aiGenerated: true,
      createdAt: '2026-12-10T15:00:00.000Z',
    },
    {
      id: 'rec_tpl_2',
      dealId: 'deal_rec_ui_1',
      milestoneId: 'ms_paid_2',
      triggerEventId: 'evt_async_failed_ui_2',
      failureReason: 'Asynchronous payment failed.',
      failureCode: null,
      declineCode: null,
      draftSubject: 'Payment retry needed for "Final Launch"',
      draftBody: 'Hi Acme,\n\nYour bank transfer did not clear. Please retry Checkout.',
      suggestedAction: 'Generate a fresh Retry Payment Link.',
      deliveryMode: 'SIMULATED_OUTBOX',
      status: 'GENERATED',
      aiGenerated: false,
      createdAt: '2026-12-10T14:30:00.000Z',
    },
  ];
}

describe('PaymentRecoveryTimeline & DealApprovalWorkspace recovery UI', () => {
  beforeEach(() => {
    pushMock.mockReset();
    refreshMock.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('renders an empty state when no recovery follow-ups exist', () => {
    render(
      <PaymentRecoveryTimeline recoveries={[]} milestones={makeMilestones()} />
    );

    expect(
      screen.getByRole('heading', { name: /payment recovery timeline/i })
    ).toBeDefined();
    expect(
      screen.getByText(/no declined-payment recovery follow-ups triggered/i)
    ).toBeDefined();
    expect(screen.getAllByText(/simulated outbox/i).length).toBeGreaterThanOrEqual(
      1
    );
  });

  it('renders Simulated Outbox badges, AI vs Template indicators, failure/decline codes, draft copy, and leaks zero secrets', async () => {
    const clipboardWriteMock = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: clipboardWriteMock },
    });

    const recoveries = makeRecoveries();
    const { container } = render(
      <PaymentRecoveryTimeline
        recoveries={recoveries}
        milestones={makeMilestones()}
      />
    );

    expect(container.textContent).toContain('Milestone #1: Design & Wireframes');
    expect(container.textContent).toContain('Recovery Logged (Simulated)');
    expect(container.textContent).toContain('Recovery Drafted');
    expect(container.textContent).toContain('Simulated Outbox');
    expect(container.textContent).toContain('AI Generated');
    expect(container.textContent).toContain('Template Fallback');
    expect(container.textContent).toContain('Your card has insufficient funds.');
    expect(container.textContent).toContain('failureCode: card_declined');
    expect(container.textContent).toContain('declineCode: insufficient_funds');
    expect(container.textContent).toContain('event: evt_pi_failed_ui_1');
    expect(container.textContent).toContain(
      'Action needed: Retry $1,500.00 payment for Design & Wireframes'
    );
    expect(container.textContent).toContain(
      'Send fresh Retry Payment Link to client.'
    );
    expect(container.textContent).toContain('UTC');

    const copyButtons = screen.getAllByRole('button', {
      name: /copy recovery draft/i,
    });
    expect(copyButtons).toHaveLength(2);
    fireEvent.click(copyButtons[0]);

    await waitFor(() => {
      expect(clipboardWriteMock).toHaveBeenCalledWith(
        `Subject: ${recoveries[0].draftSubject}\n\n${recoveries[0].draftBody}`
      );
      expect(container.textContent).toContain('Copied');
    });

    expect(container.innerHTML).not.toContain('sk_test_');
    expect(container.innerHTML).not.toContain('sk_live_');
    expect(container.innerHTML).not.toContain('whsec_');
    expect(container.innerHTML).not.toContain('AIza');
  });

  it('renders PaymentRecoveryTimeline in DealApprovalWorkspace and triggers Retry Payment Link checkout on FAILED milestone', async () => {
    const milestones = makeMilestones();
    const recoveries = makeRecoveries().slice(0, 1);

    const deal: DealDetailDTO = {
      id: 'deal_rec_ui_1',
      title: 'Recovery UI Deal',
      clientName: 'Acme Corp',
      clientEmail: 'billing@acme.test',
      rawBrief: 'Build redesign project.',
      currency: 'USD',
      totalAmountMinor: 350_000,
      status: 'IN_PROGRESS',
      aiSummary: 'Two milestones.',
      createdAt: '2026-12-10T12:00:00.000Z',
      updatedAt: '2026-12-10T15:00:00.000Z',
      milestones,
      recoveries,
      approvalEvents: [],
      auditLogs: [
        {
          id: 'audit_rec_1',
          eventType: 'RECOVERY_FOLLOWUP_CREATED',
          metadataJson: JSON.stringify({
            deliveryMode: 'SIMULATED_OUTBOX',
            aiGenerated: true,
            draftSubject: recoveries[0].draftSubject,
            triggerEventId: recoveries[0].triggerEventId,
          }),
          createdAt: '2026-12-10T15:00:00.000Z',
          user: { id: 'u1', name: 'Owner', email: 'owner@example.com' },
        },
      ],
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/milestones/ms_failed_1/checkout') {
        return new Response(
          JSON.stringify({
            paymentSessionId: 'ps_retry_1',
            stripeSessionId: 'cs_test_retry_ui_1',
            checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_test_retry_ui_1',
            amountMinor: 150_000,
            currency: 'USD',
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === `/api/deals/${deal.id}`) {
        return new Response(
          JSON.stringify({
            deal: {
              ...deal,
              milestones: [
                {
                  ...milestones[0],
                  paymentStatus: 'CHECKOUT_CREATED',
                  paymentSessions: [
                    {
                      id: 'ps_retry_1',
                      stripeSessionId: 'cs_test_retry_ui_1',
                      checkoutUrl:
                        'https://checkout.stripe.com/c/pay/cs_test_retry_ui_1',
                      currency: 'USD',
                      amountMinor: 150_000,
                      status: 'open',
                      expiresAt: null,
                      createdAt: '2026-12-10T15:10:00.000Z',
                    },
                  ],
                },
                milestones[1],
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const { container } = render(<DealApprovalWorkspace initialDeal={deal} />);

    expect(
      screen.getByRole('heading', { name: /payment recovery timeline/i })
    ).toBeDefined();
    expect(container.textContent).toContain('Outbox: SIMULATED_OUTBOX');

    const retryBtn = screen.getByRole('button', {
      name: /retry payment link/i,
    }) as HTMLButtonElement;
    expect(retryBtn.disabled).toBe(false);

    fireEvent.click(retryBtn);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/milestones/ms_failed_1/checkout',
        expect.objectContaining({ method: 'POST' })
      );
    });

    const retryLink = await screen.findByRole('link', {
      name: /open stripe checkout/i,
    });
    expect(retryLink.getAttribute('href')).toBe(
      'https://checkout.stripe.com/c/pay/cs_test_retry_ui_1'
    );
  });
});
