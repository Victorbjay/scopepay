import { redirect } from 'next/navigation';
import { getOptionalSession } from '@/lib/auth/session';
import { RegisterForm } from '@/components/auth/RegisterForm';

export default async function RegisterPage() {
  const session = await getOptionalSession();
  if (session) {
    redirect('/dashboard');
  }

  return (
    <main
      id="main-content"
      className="flex min-h-[calc(100vh-44px)] items-center justify-center px-4 py-12 sm:px-6 lg:px-8"
    >
      <RegisterForm />
    </main>
  );
}
