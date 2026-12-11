// @vitest-environment jsdom

import {
  afterAll,
  afterEach,
  beforeAll,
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
import { ApprovalGateDialog } from '@/components/ApprovalGateDialog';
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

const showModalSpy = vi.fn(function (this: HTMLDialogElement) {
  this.setAttribute('open', '');
});

const closeSpy = vi.fn(function (
  this: HTMLDialogElement,
  returnValue?: string
) {
  if (returnValue !== undefined) {
    this.returnValue = returnValue;
  }
  this.removeAttribute('open');
  this.dispatchEvent(new Event('close'));
});

let originalShowModal: PropertyDescriptor | undefined;
let originalClose: PropertyDescriptor | undefined;

function makeSampleDeal(overrides: Partial<DealDetailDTO> = {}): DealDetailDTO {
  return {
    id: 'deal_ui_1',
    title: 'Acme Onboarding Portal',
    clientName: 'Acme Logistics',
    clientEmail: 'ops@acmelogistics.com',
    rawBrief: 'Need onboarding portal split into 2 milestones.',
    currency: 'USD',
    totalAmountMinor: 330_050,
    status: 'PENDING_APPROVAL',
    aiSummary: 'Two-phase onboarding portal.',
    createdAt: '2026-12-10T10:00:00.000Z',
    updatedAt: '2026-12-10T10:00:00.000Z',
    milestones: [
      {
        id: 'ms_1',
        sequenceOrder: 1,
        title: 'Discovery & Specs',
        deliverableSummary: 'Wireframes and architecture plan',
        dueDays: 7,
        currency: 'USD',
        amountMinor: 150_000,
        approvalStatus: 'PENDING_APPROVAL',
        paymentStatus: 'UNPAID',
      },
      {
        id: 'ms_2',
        sequenceOrder: 2,
        title: 'Core Build',
        deliverableSummary: 'Production app & webhook verification',
        dueDays: 14,
        currency: 'USD',
        amountMinor: 180_050,
        approvalStatus: 'PENDING_APPROVAL',
        paymentStatus: 'UNPAID',
      },
    ],
    approvalEvents: [],
    auditLogs: [
      {
        id: 'log_1',
        eventType: 'BRIEF_PARSED',
        metadataJson: JSON.stringify({
          currency: 'USD',
          totalAmountMinor: 330_050,
          milestoneCount: 2,
        }),
        createdAt: '2026-12-10T10:00:00.000Z',
        user: { id: 'u1', name: 'Owner', email: 'owner@example.com' },
      },
    ],
    ...overrides,
  };
}

describe('ApprovalGateDialog, MilestoneEditorList, and DealApprovalWorkspace UI', () => {
  beforeAll(() => {
    originalShowModal = Object.getOwnPropertyDescriptor(
      HTMLDialogElement.prototype,
      'showModal'
    );
    originalClose = Object.getOwnPropertyDescriptor(
      HTMLDialogElement.prototype,
      'close'
    );
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      configurable: true,
      writable: true,
      value: showModalSpy,
    });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', {
      configurable: true,
      writable: true,
      value: closeSpy,
    });
  });

  afterAll(() => {
    if (originalShowModal) {
      Object.defineProperty(
        HTMLDialogElement.prototype,
        'showModal',
        originalShowModal
      );
    } else {
      delete (HTMLDialogElement.prototype as unknown as Record<string, unknown>)
        .showModal;
    }
    if (originalClose) {
      Object.defineProperty(
        HTMLDialogElement.prototype,
        'close',
        originalClose
      );
    } else {
      delete (HTMLDialogElement.prototype as unknown as Record<string, unknown>)
        .close;
    }
  });

  beforeEach(() => {
    pushMock.mockReset();
    refreshMock.mockReset();
    showModalSpy.mockClear();
    closeSpy.mockClear();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('opens native <dialog> via showModal() without redundant role/aria-modal and closes cleanly on Cancel', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    render(<ApprovalGateDialog deal={makeSampleDeal()} />);

    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(
      screen.getByRole('button', { name: /review & approve milestones/i })
    );

    expect(showModalSpy).toHaveBeenCalledTimes(1);
    const dialog = screen.getByRole('dialog', {
      name: /approve deal milestones/i,
    }) as HTMLDialogElement;

    expect(dialog.tagName).toBe('DIALOG');
    expect(dialog.hasAttribute('role')).toBe(false);
    expect(dialog.hasAttribute('aria-modal')).toBe(false);
    expect(dialog.textContent).toContain('$3,300.50');
    expect(dialog.textContent).toContain(
      'No Stripe Checkout link is created until you approve'
    );
    expect(dialog.textContent).toContain('Discovery & Specs');
    expect(dialog.textContent).toContain('Core Build');

    // Cancel closes without calling fetch
    fireEvent.click(screen.getByRole('button', { name: /^cancel$/i }));
    expect(closeSpy).toHaveBeenCalledWith('cancel');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();

    // Esc / cancel event closes cleanly
    fireEvent.click(
      screen.getByRole('button', { name: /review & approve milestones/i })
    );
    const reopened = screen.getByRole('dialog') as HTMLDialogElement;
    fireEvent(reopened, new Event('cancel'));
    reopened.close();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('submits { confirmGate: true, notes } without prices, preserves notes on error, and handles 401 redirect', async () => {
    const deal = makeSampleDeal();
    const onApproved = vi.fn();

    // 1. Server error keeps dialog open and preserves notes
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({ error: 'Approval gate conflict occurred.' }),
          { status: 409, headers: { 'Content-Type': 'application/json' } }
        )
      )
    );

    render(<ApprovalGateDialog deal={deal} onApproved={onApproved} />);

    fireEvent.click(
      screen.getByRole('button', { name: /review & approve milestones/i })
    );
    const notesField = screen.getByLabelText(
      /approval notes/i
    ) as HTMLTextAreaElement;
    fireEvent.change(notesField, {
      target: { value: 'Client approved phase breakdown.' },
    });

    fireEvent.click(
      screen.getByRole('button', { name: /approve milestones & unlock gate/i })
    );

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Approval gate conflict occurred.');
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(notesField.value).toBe('Client approved phase breakdown.');
    expect(onApproved).not.toHaveBeenCalled();

    // 2. 200 OK sends exact payload and closes dialog
    const approvedDeal = makeSampleDeal({
      status: 'APPROVED',
      milestones: deal.milestones.map((m) => ({
        ...m,
        approvalStatus: 'APPROVED',
      })),
    });

    const okFetch = vi.fn(async () =>
      new Response(JSON.stringify({ deal: approvedDeal }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    vi.stubGlobal('fetch', okFetch);

    fireEvent.click(
      screen.getByRole('button', { name: /approve milestones & unlock gate/i })
    );

    await waitFor(() => {
      expect(onApproved).toHaveBeenCalledWith(approvedDeal);
      expect(refreshMock).toHaveBeenCalledTimes(1);
    });

    const [url, init] = okFetch.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe(`/api/deals/${deal.id}/approve`);
    expect(init.method).toBe('POST');
    const sentBody = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(sentBody).toEqual({
      confirmGate: true,
      notes: 'Client approved phase breakdown.',
    });
    expect(sentBody.totalAmountMinor).toBeUndefined();
    expect(sentBody.amountMinor).toBeUndefined();
    expect(screen.queryByRole('dialog')).toBeNull();

    // 3. 401 redirects to /login?next=...
    cleanup();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 }))
    );

    render(<ApprovalGateDialog deal={makeSampleDeal()} />);
    fireEvent.click(
      screen.getByRole('button', { name: /review & approve milestones/i })
    );
    fireEvent.click(
      screen.getByRole('button', { name: /approve milestones & unlock gate/i })
    );

    await waitFor(() => {
      expect(pushMock).toHaveBeenCalledWith(
        `/login?next=${encodeURIComponent('/deals/deal_ui_1')}`
      );
    });
  });

  it('validates amounts client-side, adds/removes milestones, excludes tampered fields from PATCH, and shows EDITED_RESET notice', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const approvedDeal = makeSampleDeal({
      status: 'APPROVED',
      milestones: [
        {
          id: 'ms_1',
          sequenceOrder: 1,
          title: 'Discovery & Specs',
          deliverableSummary: 'Wireframes and architecture plan',
          dueDays: 7,
          currency: 'USD',
          amountMinor: 150_000,
          approvalStatus: 'APPROVED',
          paymentStatus: 'UNPAID',
        },
        {
          id: 'ms_2',
          sequenceOrder: 2,
          title: 'Core Build',
          deliverableSummary: 'Production app & webhook verification',
          dueDays: 14,
          currency: 'USD',
          amountMinor: 180_050,
          approvalStatus: 'APPROVED',
          paymentStatus: 'UNPAID',
        },
      ],
    });

    const { container } = render(<MilestoneEditorList deal={approvedDeal} />);

    // Pre-save edit-resets-approval warning
    expect(container.textContent).toContain('EDITED_RESET');

    // Remove second milestone -> remaining remove button must be disabled
    fireEvent.click(
      screen.getByRole('button', { name: /remove milestone #2: core build/i })
    );
    const remainingRemove = screen.getByRole('button', {
      name: /remove milestone #1: discovery & specs/i,
    }) as HTMLButtonElement;
    expect(remainingRemove.disabled).toBe(true);

    // Below-minimum USD amount ($0.10) triggers accessible alert without calling fetch
    const amountInput = screen.getByLabelText(
      /amount \(usd\)/i
    ) as HTMLInputElement;
    fireEvent.change(amountInput, { target: { value: '0.10' } });
    fireEvent.click(
      screen.getByRole('button', { name: /save milestone changes/i })
    );

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('$0.50 USD');
    expect(fetchMock).not.toHaveBeenCalled();

    // Add a milestone and fill valid amounts
    fireEvent.click(screen.getByRole('button', { name: /add milestone/i }));
    fireEvent.change(amountInput, { target: { value: '1600.00' } });
    fireEvent.change(screen.getByLabelText(/milestone #2 title/i), {
      target: { value: 'Launch & QA' },
    });
    fireEvent.change(
      screen.getByLabelText(/milestone #2 deliverable summary/i),
      { target: { value: 'Final acceptance tests' } }
    );
    const amountInputs = screen.getAllByLabelText(/amount \(usd\)/i);
    fireEvent.change(amountInputs[1], { target: { value: '900.00' } });

    const resetDealResponse = makeSampleDeal({
      status: 'PENDING_APPROVAL',
      totalAmountMinor: 250_000,
      milestones: [
        {
          id: 'ms_1',
          sequenceOrder: 1,
          title: 'Discovery & Specs',
          deliverableSummary: 'Wireframes and architecture plan',
          dueDays: 7,
          currency: 'USD',
          amountMinor: 160_000,
          approvalStatus: 'PENDING_APPROVAL',
          paymentStatus: 'UNPAID',
        },
        {
          id: 'ms_new',
          sequenceOrder: 2,
          title: 'Launch & QA',
          deliverableSummary: 'Final acceptance tests',
          dueDays: null,
          currency: 'USD',
          amountMinor: 90_000,
          approvalStatus: 'PENDING_APPROVAL',
          paymentStatus: 'UNPAID',
        },
      ],
    });

    const patchMock = vi.fn(async () =>
      new Response(JSON.stringify({ deal: resetDealResponse }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    vi.stubGlobal('fetch', patchMock);

    fireEvent.click(
      screen.getByRole('button', { name: /save milestone changes/i })
    );

    const statusBanner = await screen.findByRole('status');
    expect(statusBanner.textContent).toContain(
      'Approval status reset to Pending Approval'
    );
    expect(refreshMock).toHaveBeenCalledTimes(1);

    const [url, init] = patchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe(`/api/deals/${approvedDeal.id}`);
    expect(init.method).toBe('PATCH');
    const sent = JSON.parse(String(init.body)) as {
      totalAmountMinor?: unknown;
      status?: unknown;
      userId?: unknown;
      milestones: Array<Record<string, unknown>>;
    };
    expect(sent.totalAmountMinor).toBeUndefined();
    expect(sent.status).toBeUndefined();
    expect(sent.userId).toBeUndefined();
    expect(sent.milestones).toHaveLength(2);
    expect(sent.milestones[0].majorAmount).toBe('1600.00');
    expect(sent.milestones[0].amountMinor).toBeUndefined();
    expect(sent.milestones[0].approvalStatus).toBeUndefined();
    expect(sent.milestones[0].paymentStatus).toBeUndefined();
    expect(sent.milestones[0].sequenceOrder).toBeUndefined();
  });

  it('coordinates unsaved dirty state, renders audit trail, and leaks zero Stripe URLs or secrets in DOM', async () => {
    const initialDeal = makeSampleDeal({
      approvalEvents: [
        {
          id: 'evt_1',
          action: 'EDITED_RESET',
          notes: 'Prior scope changed',
          snapshotJson: JSON.stringify({
            currency: 'USD',
            totalAmountMinor: 330_050,
            milestones: [{ id: 'ms_1' }, { id: 'ms_2' }],
          }),
          createdAt: '2026-12-10T11:00:00.000Z',
          actor: { id: 'u1', name: 'Owner', email: 'owner@example.com' },
        },
      ],
    });

    const { container } = render(
      <DealApprovalWorkspace initialDeal={initialDeal} />
    );

    const approveBtn = screen.getByRole('button', {
      name: /review & approve milestones/i,
    }) as HTMLButtonElement;
    expect(approveBtn.disabled).toBe(false);

    // Dirty edit blocks approval trigger until saved
    const dealTitleInput = screen.getByLabelText(
      /^deal title$/i
    ) as HTMLInputElement;
    fireEvent.change(dealTitleInput, {
      target: { value: 'Acme Portal Updated' },
    });

    await waitFor(() => {
      expect(approveBtn.disabled).toBe(true);
      expect(container.textContent).toContain(
        'Save your milestone edits before approving.'
      );
    });

    // Audit trail & approval history visible
    expect(container.textContent).toContain('Approval History');
    expect(container.textContent).toContain('Audit Trail');
    expect(container.textContent).toContain('BRIEF_PARSED');
    expect(container.textContent).toContain('Prior scope changed');

    // Zero Stripe Checkout URLs or secrets in DOM
    const html = container.innerHTML;
    expect(html).not.toContain('checkout.stripe.com');
    expect(html).not.toContain('sk_test_');
    expect(html).not.toContain('sk_live_');
    expect(html).not.toContain('whsec_');
    expect(html).not.toContain('AIza');
  });

  it('does not show false-positive EDITED_RESET banner on metadata-only edit of an IN_PROGRESS / partially approved deal and sends null when dueDays is cleared', async () => {
    const partialDeal = makeSampleDeal({
      status: 'IN_PROGRESS',
      milestones: [
        {
          id: 'ms_1',
          sequenceOrder: 1,
          title: 'Discovery & Specs',
          deliverableSummary: 'Wireframes and architecture plan',
          dueDays: 7,
          currency: 'USD',
          amountMinor: 150_000,
          approvalStatus: 'APPROVED',
          paymentStatus: 'PAID',
        },
        {
          id: 'ms_2',
          sequenceOrder: 2,
          title: 'Core Build',
          deliverableSummary: 'Production app & webhook verification',
          dueDays: 14,
          currency: 'USD',
          amountMinor: 180_050,
          approvalStatus: 'PENDING_APPROVAL',
          paymentStatus: 'UNPAID',
        },
      ],
      approvalEvents: [
        {
          id: 'evt_partial_1',
          action: 'APPROVED',
          notes: 'Approved phase 1',
          snapshotJson: JSON.stringify({
            currency: 'USD',
            totalAmountMinor: 330_050,
            milestones: [{ id: 'ms_1' }, { id: 'ms_2' }],
          }),
          createdAt: '2026-12-10T10:30:00.000Z',
          actor: { id: 'u1', name: 'Owner', email: 'owner@example.com' },
        },
      ],
    });

    const updatedPartialDeal = makeSampleDeal({
      ...partialDeal,
      title: 'Acme Onboarding Portal (Renamed)',
    });

    const patchMock = vi.fn(async () =>
      new Response(JSON.stringify({ deal: updatedPartialDeal }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    vi.stubGlobal('fetch', patchMock);

    render(<MilestoneEditorList deal={partialDeal} />);

    // Metadata-only edit on IN_PROGRESS deal
    const dealTitleInput = screen.getByLabelText(
      /^deal title$/i
    ) as HTMLInputElement;
    fireEvent.change(dealTitleInput, {
      target: { value: 'Acme Onboarding Portal (Renamed)' },
    });

    fireEvent.click(
      screen.getByRole('button', { name: /save milestone changes/i })
    );

    const statusBanner = await screen.findByRole('status');
    expect(statusBanner.textContent).toContain('Changes saved.');
    expect(statusBanner.textContent).not.toContain(
      'Approval status reset to Pending Approval'
    );

    // Clearing target days in UI still sends explicit null
    const dueDaysInputs = screen.getAllByLabelText(/target days/i);
    fireEvent.change(dueDaysInputs[1], { target: { value: '' } });

    const clearedResponse = makeSampleDeal({
      ...updatedPartialDeal,
      milestones: [
        updatedPartialDeal.milestones[0],
        {
          ...updatedPartialDeal.milestones[1],
          dueDays: null,
        },
      ],
    });
    const clearPatchMock = vi.fn(async () =>
      new Response(JSON.stringify({ deal: clearedResponse }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    vi.stubGlobal('fetch', clearPatchMock);

    fireEvent.click(
      screen.getByRole('button', { name: /save milestone changes/i })
    );

    await screen.findByRole('status');
    const [, clearInit] = clearPatchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    const sentClearBody = JSON.parse(String(clearInit.body)) as {
      milestones: Array<{ dueDays: number | null }>;
    };
    expect(sentClearBody.milestones[0].dueDays).toBe(7);
    expect(sentClearBody.milestones[1].dueDays).toBeNull();
  });
});
