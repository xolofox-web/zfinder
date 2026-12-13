import type { Metadata, Viewport } from 'next'
import { Inter } from 'next/font/google'
import './globals.css'

const inter = Inter({ subsets: ['latin'], variable: '--font-inter', display: 'swap' })

export const metadata: Metadata = {
  title: 'Zfinder — Alight Motion Preset Extractor',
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
            <a href="/" className="flex items-center gap-3 text-lg font-bold tracking-tight">
              
              {/* LOGO BARU: Kotak Hitam dengan Ikon SVG Huruf Z */}
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#111] border border-[#252525] text-white">
                <svg 
                  className="h-5 w-5" 
                  viewBox="0 0 24 24" 
                  fill="currentColor"
                >
                  <path d="M6 5h14v4l-9 6h9v4H6v-4l9-6H6V5z" />
                </svg>
              </div>
              
              Zfinder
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