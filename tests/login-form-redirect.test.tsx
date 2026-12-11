// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LoginForm } from '@/components/auth/LoginForm';

const pushMock = vi.fn();
const refreshMock = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: pushMock,
    refresh: refreshMock,
  }),
}));

describe('LoginForm open-redirect hardening', () => {
  beforeEach(() => {
    pushMock.mockReset();
    refreshMock.mockReset();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ user: { id: 'user_1' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      )
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  async function submitLoginWithNext(nextPath?: string) {
    render(<LoginForm nextPath={nextPath} />);

    fireEvent.change(screen.getByLabelText(/email address/i), {
      target: { value: 'founder@studio.com' },
    });
    fireEvent.change(screen.getByLabelText(/password/i), {
      target: { value: 'strong-password-2026' },
    });
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }));

    await waitFor(() => {
      expect(pushMock).toHaveBeenCalledTimes(1);
    });
    return pushMock.mock.calls[0][0] as string;
  }

  it.each([
    '//evil.com',
    '/\\evil.com',
    'https://evil.com',
    '///evil.com',
    'javascript:alert(1)',
    '/path\\with-backslash',
    '/\t/evil.com',
  ])('falls back to /dashboard for unsafe nextPath %j', async (unsafeNext) => {
    const destination = await submitLoginWithNext(unsafeNext);
    expect(destination).toBe('/dashboard');
  });

  it('allows relative same-origin workspace paths such as /dashboard?tab=1', async () => {
    const destination = await submitLoginWithNext('/dashboard?tab=1');
    expect(destination).toBe('/dashboard?tab=1');
  });
});
