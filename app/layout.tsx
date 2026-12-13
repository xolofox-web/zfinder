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
            <a href="/" className="flex items-center gap-2.5 text-lg font-bold tracking-tight text-white">
              
              {/* LOGO BARU MENGGUNAKAN GAMBAR */}
              <div className="flex h-7 w-7 items-center justify-center overflow-hidden rounded-md bg-[#111]">
                <img 
                  src="/logo.png" 
                  alt="Zfinder Logo" 
                  className="h-full w-full object-contain" 
                />
              </div>
              
              Zfinder
            </a>
            {/* Tombol Donasi sudah dihapus sesuai permintaan */}
          </div>
        </header>

        <main className="mx-auto max-w-3xl px-4 py-8 pb-24">{children}</main>
      </body>
    </html>
  )
}