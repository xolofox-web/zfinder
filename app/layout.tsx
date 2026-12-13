import type { Metadata, Viewport } from 'next'
import { Inter } from 'next/font/google'
import './globals.css'

const inter = Inter({ subsets: ['latin'], variable: '--font-inter', display: 'swap' })

export const metadata: Metadata = {
  title: 'AMFinder — Alight Motion Preset Extractor',
  description: 'Ekstrak dan unduh preset Alight Motion dari video TikTok dan Instagram.',
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#080808',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="id" className={inter.variable}>
      <body className="min-h-screen bg-bg font-sans antialiased text-primary">
        {/* Header Minimalis */}
        <header className="sticky top-0 z-40 border-b border-border/50 bg-bg/80 backdrop-blur-md">
          <div className="mx-auto flex max-w-3xl items-center justify-between px-4 py-4">
            <a href="/" className="flex items-center gap-2 text-lg font-bold tracking-tight">
              <div className="flex h-7 w-7 items-center justify-center rounded-md bg-accent text-black">
                <svg className="h-4 w-4" fill="currentColor" viewBox="0 0 24 24"><path d="M12 2L2 22h20L12 2zm0 3.8l7.5 15.2H4.5L12 5.8z"/></svg>
              </div>
              AMFinder
            </a>
            <a 
              href="https://whatsapp.com/channel/0029VbDyL6d9RZAh3JjEM325" 
              target="_blank" 
              rel="noreferrer"
              className="rounded-full border border-border bg-surface px-4 py-1.5 text-xs font-semibold text-primary transition-colors hover:bg-border"
            >
              Donasi
            </a>
          </div>
        </header>

        <main className="mx-auto max-w-3xl px-4 py-8 pb-24">{children}</main>
      </body>
    </html>
  )
}