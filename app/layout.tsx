import type { Metadata, Viewport } from 'next'
import { Inter } from 'next/font/google'
import './globals.css'

const inter = Inter({ subsets: ['latin'], variable: '--font-inter', display: 'swap' })

export const metadata: Metadata = {
  title: 'AMFinder — Alight Motion Preset Finder',
  description: 'Cari preset Alight Motion dari TikTok, Instagram, dan link video.',
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#08090B',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="id" className={inter.variable}>
      <body className="min-h-screen bg-bg font-sans antialiased selection:bg-accent/30">
        <nav className="sticky top-0 z-30 border-b border-zinc-800/50 bg-[#08090B]/80 backdrop-blur-md">
          <div className="mx-auto flex max-w-2xl items-center justify-between px-4 py-3">
            <a href="/" className="flex items-center gap-2 text-sm font-semibold tracking-tight text-white">
              <div className="flex h-6 w-6 items-center justify-center rounded bg-white text-black">
                A
              </div>
              AMFinder
            </a>
            <div className="flex gap-5 text-sm font-medium text-zinc-400">
              <a href="/" className="transition-colors hover:text-white">
                Cari
              </a>
              <a href="/docs" className="transition-colors hover:text-white">
                Docs
              </a>
            </div>
          </div>
        </nav>
        
        <main className="mx-auto max-w-2xl px-4 py-6">{children}</main>
        
        <footer className="mx-auto max-w-2xl px-4 py-8 text-center text-xs text-zinc-600">
          <p>AMFinder &copy; 2024 — Unofficial preset finder.</p>
        </footer>
      </body>
    </html>
  )
}