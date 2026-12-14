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
        {/* Header dipindah ke page.tsx supaya tidak dobel */}
        {children}
      </body>
    </html>
  )
}
