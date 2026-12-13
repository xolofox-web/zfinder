import type { Metadata, Viewport } from 'next'
import { Inter } from 'next/font/google'
import './globals.css'

const inter = Inter({ subsets: ['latin'], variable: '--font-inter', display: 'swap' })

export const metadata: Metadata = {
  title: 'Zfinded — Alight Motion Preset Finder',
  description: 'Cari link preset Alight Motion dari video TikTok, YouTube, dan Instagram.',
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#090909',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="id" className={inter.variable}>
      <body className="min-h-screen bg-[#090909] font-sans antialiased text-[#F5F5F5]">
        {/* Header Minimalis */}
        <header className="sticky top-0 z-40 border-b border-[rgba(255,255,255,0.09)] bg-[#090909]/80 backdrop-blur-md">
          <div className="mx-auto flex max-w-2xl items-center px-4 py-4">
            <a href="/" className="flex items-center gap-2 text-lg font-bold tracking-tight text-[#F5F5F5]">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#00D99A] text-black">
                <svg className="h-5 w-5" fill="currentColor" viewBox="0 0 24 24"><path d="M12 2L2 22h20L12 2zm0 3.8l7.5 15.2H4.5L12 5.8z"/></svg>
              </div>
              AMFinder
            </a>
          </div>
        </header>

        <main className="mx-auto max-w-2xl px-4 py-8 pb-24">{children}</main>
      </body>
    </html>
  )
}
