import Link from 'next/link';
import { FileCheck2 } from 'lucide-react';
import { requireWorkspaceSession } from '@/lib/auth/session';
import { SignOutButton } from '@/components/SignOutButton';

export default async function WorkspaceLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const session = await requireWorkspaceSession();

  return (
    <div className="min-h-screen bg-[#F8FAFC]">
      <header className="border-b border-[#CBD5E1] bg-white">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-6 lg:px-8">
          <div className="flex items-center gap-6">
            <Link
              href="/dashboard"
              className="inline-flex items-center gap-2.5 text-[#0F172A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]"
            >
              <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#1E3A5F] text-white">
                <FileCheck2 className="h-5 w-5" aria-hidden="true" />
              </span>
              <span className="font-display text-xl tracking-tight">ScopePay</span>
            </Link>
            <nav aria-label="Workspace navigation" className="hidden sm:flex sm:items-center sm:gap-4">
              <Link
                href="/dashboard"
                className="rounded-md px-2.5 py-1.5 text-sm font-medium text-[#1E3A5F] hover:bg-[#F8FAFC] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]"
              >
                Dashboard
              </Link>
            </nav>
          </div>

          <div className="flex min-w-0 items-center gap-3">
            <div className="min-w-0 text-right">
              <p className="max-w-[160px] truncate text-sm font-medium text-[#0F172A] sm:max-w-xs">
                {session.name}
              </p>
              <p className="max-w-[160px] truncate font-mono text-xs text-[#475569] sm:max-w-xs">
                {session.email}
              </p>
            </div>
            <SignOutButton />
          </div>
        </div>
      </header>

      <main id="main-content" className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
        {children}
      </main>
    </div>
  );
}
