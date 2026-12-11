import { redirect } from 'next/navigation';
import { getOptionalSession } from '@/lib/auth/session';

export default async function HomePage() {
  const session = await getOptionalSession();
  if (session) {
    redirect('/dashboard');
  }
  redirect('/login');
}
