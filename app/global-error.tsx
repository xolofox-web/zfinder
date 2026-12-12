'use client'

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  return (
    <html lang="id">
      <body className="bg-[#090909] text-white">
        <div className="flex min-h-screen flex-col items-center justify-center px-4 text-center">
          <h2 className="mb-2 text-xl font-bold text-red-400">Terjadi Kesalahan Fatal</h2>
          <p className="mb-4 max-w-md text-sm text-[#929292]">
            {error.message || 'Aplikasi mengalami crash. Silakan muat ulang halaman.'}
          </p>
          <button
            onClick={() => reset()}
            className="rounded-lg bg-white px-6 py-2 text-sm font-bold text-black hover:bg-gray-200"
          >
            Muat Ulang
          </button>
        </div>
      </body>
    </html>
  )
}