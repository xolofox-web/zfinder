import type { Metadata, Viewport } from 'next'
import { Inter } from 'next/font/google'
import './globals.css'

const inter = Inter({ subsets: ['latin'], variable: '--font-inter', display: 'swap' })

export const metadata: Metadata = {
  title: 'AMFinder — Alight Motion Preset Finder',
  description: 'Cari dan ekstrak preset Alight Motion dengan mudah.',
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#09090B',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="id" className={inter.variable}>
      <body className="min-h-screen bg-bg font-sans antialiased">
        {/* Navbar Minimalis */}
        <nav className="sticky top-0 z-40 border-b border-border/50 bg-bg/80 backdrop-blur-md">
          <div className="mx-auto flex max-w-3xl items-center justify-between px-4 py-4">
            <a href="/" className="flex items-center gap-2 text-sm font-semibold tracking-tight text-primary">
              <span className="flex h-6 w-6 items-center justify-center rounded-md bg-primary text-xs text-black">
                A
              </span>
              AMFinder
            </a>
          </div>
        </nav>

        <main className="mx-auto max-w-3xl px-4 py-8">{children}</main>

        <footer className="mx-auto mt-auto max-w-3xl px-4 py-8 text-center text-xs text-muted">
          <p>AMFinder &copy; {new Date().getFullYear()} — Unofficial Preset Finder.</p>
        </footer>
      </body>
    </html>
  )
}