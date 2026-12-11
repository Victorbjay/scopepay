import { redirect } from 'next/navigation';
import { getOptionalSession } from '@/lib/auth/session';
import { LoginForm } from '@/components/auth/LoginForm';

interface LoginPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const session = await getOptionalSession();
  if (session) {
    redirect('/dashboard');
  }

  const resolvedParams = await searchParams;
  const rawNext = resolvedParams.next;
  const nextPath = typeof rawNext === 'string' ? rawNext : undefined;

  return (
    <main
      id="main-content"
      className="flex min-h-[calc(100vh-44px)] items-center justify-center px-4 py-12 sm:px-6 lg:px-8"
    >
      <LoginForm nextPath={nextPath} />
    </main>
  );
}
