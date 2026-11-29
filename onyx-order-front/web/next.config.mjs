import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const here = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(here, '../.env') }); // .env à la racine du front

const publicApi = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000';
const serverApi = (process.env.API_INTERNAL_URL || publicApi).replace(/\/$/, '');
const localApi = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/?$/i.test(publicApi);

/** @type {import('next').NextConfig} */
export default {
  output: 'standalone',
  // dossier de build propre à chaque restaurant en test local (voir dev-restaurant.mjs)
  distDir: process.env.NEXT_DIST_DIR || '.next',
  outputFileTracingRoot: path.join(here, '..'),
  poweredByHeader: false,
  // En-têtes de sécurité (en plus de ceux de Caddy en production)
  async headers() {
    return [{
      source: '/:path*',
      headers: [
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()' },
      ],
    }];
  },
  // /cuisine et /admin : interfaces Vite construites dans public/ (npm run build)
  async rewrites() {
    return [
      { source: '/cuisine', destination: '/cuisine/index.html' },
      { source: '/admin', destination: '/admin/index.html' },
      ...(localApi ? [{ source: '/commande-api/:path*', destination: `${serverApi}/api/r/:path*` }] : []),
    ];
  },
  env: {
    NEXT_PUBLIC_API_URL: publicApi,
    NEXT_PUBLIC_USE_LOCAL_API_PROXY: localApi ? '1' : '0',
    NEXT_PUBLIC_RESTAURANT: process.env.NEXT_PUBLIC_RESTAURANT || 'fastcamion',
    // anti-robot Cloudflare Turnstile (clé publique ; vide = désactivé)
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || '',
  },
};
