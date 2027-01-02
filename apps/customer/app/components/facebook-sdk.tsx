'use client';

import Script from 'next/script';

declare global {
  interface Window {
    fbAsyncInit?: () => void;
    FB?: {
      init: (params: {
        appId: string;
        cookie: boolean;
        xfbml: boolean;
        version: string;
      }) => void;
      AppEvents?: {
        logPageView: () => void;
      };
      getLoginStatus?: (cb: (res: any) => void) => void;
    };
  }
}

const META_APP_ID = process.env.NEXT_PUBLIC_META_APP_ID || '1094674133053243';
const META_GRAPH_VERSION = process.env.NEXT_PUBLIC_WHATSAPP_API_VERSION || 'v23.0';

/**
 * Loads the Meta / Facebook JS SDK cleanly inside Next.js (no hydration warnings).
 * Scoped to storefront pages only (never loaded on internal /admin or /pos routes).
 */
export function FacebookSdk() {
  if (!META_APP_ID) return null;

  return (
    <>
      <Script id="facebook-sdk-init" strategy="afterInteractive">
        {`
          window.fbAsyncInit = function() {
            if (!window.FB) return;
            window.FB.init({
              appId: '${META_APP_ID}',
              cookie: true,
              xfbml: false,
              version: '${META_GRAPH_VERSION}'
            });
            if (window.FB.AppEvents && typeof window.FB.AppEvents.logPageView === 'function') {
              window.FB.AppEvents.logPageView();
            }
          };
        `}
      </Script>
      <Script
        id="facebook-jssdk"
        src="https://connect.facebook.net/en_US/sdk.js"
        strategy="afterInteractive"
        crossOrigin="anonymous"
      />
    </>
  );
}
