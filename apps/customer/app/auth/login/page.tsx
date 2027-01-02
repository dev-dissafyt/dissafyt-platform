'use client';

import { Suspense, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { getSupabaseBrowserClient } from '@dissafyt/database';
import Image from 'next/image';
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input, Label } from '@dissafyt/ui';
import { Lock, Mail, ShieldCheck } from 'lucide-react';
import { PasswordInput } from '../../components/password-input';
import { FacebookLoginButton } from '../../components/facebook-login-button';

function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const redirectUrl = searchParams.get('redirect') || '/account';

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setErrorMsg(null);

    try {
      const supabase = getSupabaseBrowserClient();
      const { data, error } = await supabase.auth.signInWithPassword({
        email,
        password,
      });

      if (error) {
        setErrorMsg(error.message);
        setLoading(false);
        return;
      }

      if (data.session) {
        const cleanEmail = email.trim().toLowerCase();
        if (cleanEmail === 'curtislee@dissafyt.com' || cleanEmail === 'dissafyt@gmail.com') {
          const token = data.session.access_token;
          const maxAge = 60 * 60 * 24 * 7;
          const domainPart = typeof window !== 'undefined' && window.location.hostname.endsWith('dissafyt.com') ? '; domain=.dissafyt.com' : '';
          document.cookie = `dissafyt_admin_token=${encodeURIComponent(token)}; path=/; max-age=${maxAge}; SameSite=Lax${domainPart}`;
          document.cookie = `dissafyt_admin_email=${encodeURIComponent(cleanEmail)}; path=/; max-age=${maxAge}; SameSite=Lax${domainPart}`;
          document.cookie = `dissafyt_admin_role=admin; path=/; max-age=${maxAge}; SameSite=Lax${domainPart}`;
          try {
            const { setActiveOperator } = await import('@/lib/operator');
            setActiveOperator({
              email: cleanEmail,
              role: 'admin',
              fullName: cleanEmail.startsWith('curtis') ? 'Curtis-Lee' : 'Dissafyt Flagship',
            });
          } catch {
            // ignore
          }
        }
        router.push(redirectUrl);
      }
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'An unexpected error occurred.');
      setLoading(false);
    }
  }

  return (
    <Card className="w-full max-w-md border-zinc-800 bg-zinc-900/80">
      <CardHeader className="space-y-3 text-center flex flex-col items-center">
        <Link href="/" className="inline-block mb-1">
          <Image
            src="/logo.png"
            alt="Dissafyt"
            width={140}
            height={42}
            className="h-9 w-auto object-contain"
            priority
          />
        </Link>
        <CardTitle className="text-2xl font-bold text-white">Sign In to Dissafyt</CardTitle>
        <CardDescription className="text-zinc-400">
          Access your clothing orders, barbershop bookings, and profile.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {errorMsg && (
          <div className="mb-4 rounded-md border border-red-500/20 bg-red-500/10 p-3 text-sm text-red-400">
            {errorMsg}
          </div>
        )}

        <div className="mb-4 space-y-3">
          <FacebookLoginButton
            redirectTo={redirectUrl}
            label="Continue with Facebook"
            onError={(msg) => setErrorMsg(msg)}
          />
          <div className="relative flex items-center py-1">
            <div className="flex-grow border-t border-zinc-800" />
            <span className="mx-3 shrink text-[11px] uppercase tracking-wider text-zinc-500 font-mono">
              or with email
            </span>
            <div className="flex-grow border-t border-zinc-800" />
          </div>
        </div>

        <form onSubmit={handleLogin} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="email">Email</Label>
            <div className="relative">
              <Input
                id="email"
                type="email"
                placeholder="name@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label htmlFor="password">Password</Label>
              <Link
                href="/auth/forgot-password"
                className="text-xs text-amber-500 hover:text-amber-400 font-medium transition-colors"
              >
                Forgot password?
              </Link>
            </div>
            <PasswordInput
              id="password"
              placeholder="••••••••"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </div>

          <Button
            type="submit"
            disabled={loading}
            className="w-full bg-amber-500 hover:bg-amber-400 text-black font-semibold"
          >
            {loading ? 'Signing in...' : 'Sign In'}
          </Button>
        </form>

        <div className="mt-6 text-center text-sm text-zinc-400">
          Don&apos;t have an account?{' '}
          <Link
            href={`/auth/register${redirectUrl !== '/account' ? `?redirect=${encodeURIComponent(redirectUrl)}` : ''}`}
            className="font-medium text-amber-500 hover:text-amber-400"
          >
            Sign up
          </Link>
        </div>

        {/* Security Trust Badge */}
        <div className="mt-6 pt-4 border-t border-zinc-800/80 text-[11px] text-zinc-500 flex items-center justify-between font-mono">
          <div className="flex items-center space-x-1.5">
            <ShieldCheck className="h-3.5 w-3.5 text-amber-500" />
            <span>256-Bit SSL Encrypted</span>
          </div>
          <span>Dissafyt Cape Town</span>
        </div>
      </CardContent>
    </Card>
  );
}

export default function LoginPage() {
  return (
    <div className="flex min-h-[calc(100vh-12rem)] items-center justify-center px-4 py-12">
      <Suspense fallback={<div className="text-zinc-500">Loading sign in...</div>}>
        <LoginForm />
      </Suspense>
    </div>
  );
}
