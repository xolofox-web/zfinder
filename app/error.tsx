'use client'

export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-[#090909] px-4 text-center">
      <h2 className="mb-2 text-xl font-bold text-red-400">Terjadi Kesalahan</h2>
      <p className="mb-4 max-w-md text-sm text-[#929292]">
        {error.message || 'Ada yang tidak beres. Silakan coba lagi.'}
      </p>
      <button
        onClick={() => reset()}
        className="rounded-lg bg-white px-6 py-2 text-sm font-bold text-black hover:bg-gray-200"
      >
        Coba Lagi
      </button>
    </div>
  )
}