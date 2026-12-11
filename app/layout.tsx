import type { Metadata, Viewport } from 'next'
import { Inter } from 'next/font/google'
import './globals.css'

const inter = Inter({ subsets: ['latin'], variable: '--font-inter', display: 'swap' })

export const metadata: Metadata = {
  title: 'AMFinder — Alight Motion Preset Finder',
  description: 'Cari preset Alight Motion dari TikTok, Instagram, dan link video.',
  applicationName: 'AMFinder',
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#08090B',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="id" className={inter.variable}>
      <body className="min-h-screen bg-bg font-sans text-white antialiased">
        <nav className="sticky top-0 z-30 border-b border-line bg-bg/90 backdrop-blur">
          <div className="mx-auto flex max-w-3xl items-center justify-between px-4 py-3">
            <a href="/" className="text-sm font-semibold tracking-tight">
              <span className="text-accent">◆</span> AMFinder
            </a>
            <div className="flex gap-4 text-xs text-muted">
              <a href="/" className="hover:text-white">
                Cari
              </a>
              <a href="/docs" className="hover:text-white">
                Docs
              </a>
            </div>
          </div>
        </nav>
        <main className="mx-auto max-w-3xl px-4 py-6">{children}</main>
        <footer className="mx-auto max-w-3xl px-4 py-8 text-xs text-muted">
          <p>AMFinder — unofficial preset finder. Hak preset milik creator masing-masing.</p>
        </footer>
      </body>
    </html>
  )
}