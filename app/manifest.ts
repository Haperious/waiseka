import type { MetadataRoute } from 'next'

/** Lets people install WaiseKa. iPhones and iPads only allow notifications once it's on the Home Screen. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    // Identifies the installed app, so start_url can change later without becoming a new app
    id: '/',
    name: 'WaiseKa',
    short_name: 'WaiseKa',
    description: 'Track your income, expenses, budgets and financial goals.',
    start_url: '/dashboard',
    scope: '/',
    display: 'standalone',
    background_color: '#F7F6F0',
    theme_color: '#F7F6F0',
    icons: [
      { src: '/app-icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/app-icons/icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/app-icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  }
}
