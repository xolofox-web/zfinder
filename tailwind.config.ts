import type { Config } from 'tailwindcss'

const config: Config = {
  // Gunakan path yang lebih luas agar Tailwind pasti menemukan file .tsx
  content: [
    './app/**/*.{ts,tsx}',
    './src/app/**/*.{ts,tsx}',
    './lib/**/*.{ts,tsx}',
    './components/**/*.{ts,tsx}',
  ],
  theme: {
    extend: {
      colors: {
        bg: '#080808',
        surface: '#101010',
        border: '#252525',
        primary: '#FFFFFF',
        muted: '#999999',
        accent: '#00D99A',
      },
      fontFamily: {
        sans: ['var(--font-inter)', 'system-ui', 'sans-serif'],
      },
    },
  },
  plugins: [],
}

export default config