import { NextResponse } from 'next/server'
import { logBotError } from '@/lib/bot-store'

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url)
  const query = searchParams.get('q')

  if (!query) {
    return NextResponse.json({ ok: false, error: 'Query wajib diisi' }, { status: 400 })
  }

  try {
    const res = await fetch(`https://am.izzxd.my.id/api/search?q=${encodeURIComponent(query)}`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Referer': 'https://am.izzxd.my.id/'
      },
      next: { revalidate: 30 } // Cache selama 30 detik
    })

    if (!res.ok) throw new Error(`API Pusat Error: ${res.status}`)
    
    const json = await res.json()
    return NextResponse.json({ ok: true, items: json.items || [] })
    
  } catch (error: any) {
    await logBotError({
      source: 'api_search',
      functionName: 'GET /api/search',
      error,
      route: '/api/search',
      httpStatus: 500,
      requestId: req.headers.get('x-vercel-id'),
    })
    return NextResponse.json({ ok: false, error: 'Pencarian gagal. Coba lagi.' }, { status: 500 })
  }
}