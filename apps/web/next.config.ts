import type { NextConfig } from "next";
import {
  PHASE_DEVELOPMENT_SERVER,
  PHASE_PRODUCTION_BUILD,
  PHASE_PRODUCTION_SERVER,
} from "next/constants";
import { getApiBaseUrl } from "./lib/server/api-base-url";

/**
 * NEXT_PUBLIC_API_URL is compiled into the browser bundle by `next build`, so a
 * missing value cannot be corrected later and has to stop the build.
 */
function assertPublicApiUrl(): void {
  const url = process.env.NEXT_PUBLIC_API_URL
  if (!url || !URL.canParse(url)) {
    throw new Error(
      "NEXT_PUBLIC_API_URL must be set to the public URL of the API before running `next build`: " +
        "it is compiled into the browser bundle.",
    )
  }
  if (["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname)) {
    console.warn(
      `[next.config] NEXT_PUBLIC_API_URL is ${url}. This build only works in a browser on this machine.`,
    )
  }
}

/**
 * Inline scripts and styles stay allowed: Next.js emits inline scripts that would
 * need a per-request nonce, and the UI libraries inject style elements.
 */
function getContentSecurityPolicy(isDevelopment: boolean): string[] {
  const apiUrl = process.env.NEXT_PUBLIC_API_URL
  const connectSources = isDevelopment
    ? "http: https: ws: wss:" // The API port is discovered after startup; ws: is hot reload
    : apiUrl && URL.canParse(apiUrl)
      ? new URL(apiUrl).origin
      : ""

  return [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${isDevelopment ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    // Avatars are user-supplied URLs on any host
    `img-src 'self' data: blob: https:${isDevelopment ? " http:" : ""}`,
    "font-src 'self' data:",
    `connect-src 'self' ${connectSources}`.trim(),
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ]
}

function getSecurityHeaders(isDevelopment: boolean): Awaited<ReturnType<NonNullable<NextConfig["headers"]>>> {
  const csp = getContentSecurityPolicy(isDevelopment)

  return [
    {
      source: '/:path*',
      headers: [
        { key: 'Content-Security-Policy', value: csp.join('; ') },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        ...(isDevelopment ? [] : [{ key: 'Strict-Transport-Security', value: 'max-age=15552000' }]),
      ],
    },
    {
      // Public plugin pages under /p (forms, booking) may be embedded in other sites.
      // A later match overrides the same header from an earlier one.
      source: '/((?!p(?:/|$)).*)',
      headers: [
        { key: 'Content-Security-Policy', value: [...csp, "frame-ancestors 'none'"].join('; ') },
        { key: 'X-Frame-Options', value: 'DENY' },
      ],
    },
  ]
}

const nextConfig: NextConfig = {
  // Enable forbidden() function for 403 responses
  experimental: {
    authInterrupts: true,
  },
  // Redirect old plugin paths to the new catch-all host routes
  async redirects() {
    return [
      {
        source: '/plugins/notes/:path*',
        destination: '/apps/notes/:path*',
        permanent: true,
      },
      {
        source: '/support/:path*',
        destination: '/apps/support/:path*',
        permanent: true,
      },
      {
        source: '/admin/support/:path*',
        destination: '/apps/support/admin/:path*',
        permanent: true,
      },
      {
        source: '/f/:path*',
        destination: '/p/apps/forms/:path*',
        permanent: true,
      },
      {
        source: '/book/:path*',
        destination: '/p/apps/calendar/:path*',
        permanent: true,
      },
    ]
  },
  // Empty turbopack config to use Turbopack (Next.js 16 default)
  turbopack: {},
  // Enable polling for file watching on WSL2 with Windows filesystem (webpack fallback)
  webpack: (config) => {
    config.watchOptions = {
      poll: 15000,
      aggregateTimeout: 300,
    };
    return config;
  },
};

export default function config(phase: string): NextConfig {
  if (phase === PHASE_PRODUCTION_BUILD) {
    assertPublicApiUrl()
  }
  if (phase === PHASE_PRODUCTION_BUILD || phase === PHASE_PRODUCTION_SERVER) {
    getApiBaseUrl() // Throws when API_URL is missing or not trusted
  }

  return {
    ...nextConfig,
    headers: async () => getSecurityHeaders(phase === PHASE_DEVELOPMENT_SERVER),
  }
}
