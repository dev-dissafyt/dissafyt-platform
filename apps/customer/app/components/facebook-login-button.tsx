'use client';

import { useState } from 'react';
import { getSupabaseBrowserClient } from '@dissafyt/database';

interface FacebookLoginButtonProps {
  redirectTo?: string;
  label?: string;
  onError?: (message: string) => void;
}

/**
 * Official "Continue with Facebook" button backed by Supabase Auth OAuth.
 * Keeps one unified Supabase user session across bookings, streetwear orders,
 * Annual Cut Pass, and Unified Inbox customer stitching.
 */
export function FacebookLoginButton({
  redirectTo = '/account',
  label = 'Continue with Facebook',
  onError,
}: FacebookLoginButtonProps) {
  const [loading, setLoading] = useState(false);

  async function handleFacebookLogin() {
    setLoading(true);
    try {
      const supabase = getSupabaseBrowserClient();
      const safePath = redirectTo.startsWith('/') ? redirectTo : '/account';
      const targetUrl = `${window.location.origin}${safePath}`;

      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'facebook',
        options: {
          redirectTo: targetUrl,
          scopes: 'email public_profile',
        },
      });

      if (error) {
        const msg =
          error.message.toLowerCase().includes('provider')
            ? 'Facebook sign-in is being finalized in our auth dashboard. Please use email & password for now.'
            : error.message;
        onError?.(msg);
        setLoading(false);
      }
    } catch (err: unknown) {
      onError?.(err instanceof Error ? err.message : 'Unable to start Facebook sign-in.');
      setLoading(false);
    }
  }

  return (
    <button
      type="button"
      onClick={handleFacebookLogin}
      disabled={loading}
      className="w-full flex items-center justify-center gap-2.5 rounded-md border border-[#1877F2]/40 bg-[#1877F2] hover:bg-[#166FE5] disabled:opacity-60 px-4 py-2.5 text-sm font-semibold text-white transition-colors"
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        className="h-4 w-4 fill-current shrink-0"
      >
        <path d="M24 12.073C24 5.405 18.627 0 12 0S0 5.405 0 12.073C0 18.1 4.388 23.094 10.125 24v-8.437H7.078v-3.49h3.047V9.41c0-3.025 1.792-4.697 4.533-4.697 1.312 0 2.686.236 2.686.236v2.97h-1.513c-1.491 0-1.956.93-1.956 1.886v2.268h3.328l-.532 3.49h-2.796V24C19.612 23.094 24 18.1 24 12.073z" />
      </svg>
      <span>{loading ? 'Connecting to Facebook...' : label}</span>
    </button>
  );
}
