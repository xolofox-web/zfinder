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
            <a href="/" className="flex items-center gap-2.5 text-xl font-bold tracking-tight">
              
              {/* LOGO Z (SVG MURNI) */}
              <svg 
                viewBox="0 0 100 100" 
                className="h-8 w-8" 
                fill="none" 
                xmlns="http://www.w3.org/2000/svg"
              >
                {/* Bagian Atas Kiri (Putih) */}
                <path d="M30 20 L60 20 L40 40 L10 40 Z" fill="#FFFFFF" />
                {/* Bagian Atas Kanan (Abu Gelap) */}
                <path d="M65 20 L75 20 L55 40 L45 40 Z" fill="#2A2A2A" />
                {/* Bagian Bawah Kiri (Abu Gelap) */}
                <path d="M25 60 L35 60 L15 80 L5 80 Z" fill="#2A2A2A" />
                {/* Bagian Bawah Kanan (Putih) */}
                <path d="M35 60 L65 60 L45 80 L15 80 Z" fill="#FFFFFF" />
              </svg>

              Zfinder
            </a>
            {/* Tombol Donasi dihapus sesuai permintaan desain sebelumnya */}
          </div>
        </header>

        <main className="mx-auto max-w-3xl px-4 py-8 pb-24">{children}</main>
      </body>
    </html>
  )
}