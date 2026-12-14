import type { Config } from 'tailwindcss'

const config: Config = {
  content: ['./app/**/*.{ts,tsx}', './lib/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        bg: '#000000',
        surface: '#111111',
        border: 'rgba(255, 255, 255, 0.1)',
        primary: '#FFFFFF',
        muted: '#8C8C8C',
        // Diganti dari hijau (#00D99A) ke silver netral, mengikuti konsep "Black & Silver".
        // Nama token tetap "accent" biar file lain yang masih pakai text-accent/bg-accent/border-accent
        // otomatis ikut ke tampilan baru, tanpa perlu ganti nama class satu-satu.
        accent: '#D4D4D8',
      },
      fontFamily: {
        sans: ['var(--font-inter)', 'system-ui', 'sans-serif'],
      },
    },
  },
  plugins: [],
}

export default config