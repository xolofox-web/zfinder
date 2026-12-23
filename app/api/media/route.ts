import { NextResponse } from 'next/server'
import { logBotError } from '@/lib/bot-store'
import { AM_BASE_URL } from '@/lib/am-client'

export const runtime = 'nodejs'

const ALLOWED_PREFIX = `${AM_BASE_URL}/preset/`

export async function GET(req: Request) {
  const url = new URL(req.url).searchParams.get('url')?.trim()

  if (!url) {
    return NextResponse.json({ error: 'url wajib' }, { status: 400 })
  }
  if (!url.startsWith(ALLOWED_PREFIX)) {
    return NextResponse.json({ error: 'URL tidak diizinkan' }, { status: 403 })
  }

  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(15000),
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36',
        Referer: AM_BASE_URL,
      },
    })

    if (!res.ok || !res.body) {
      return NextResponse.json({ error: `Upstream ${res.status}` }, { status: 502 })
    }

    return new NextResponse(res.body, {
      status: 200,
      headers: {
        'Content-Type': res.headers.get('content-type') || 'application/octet-stream',
        'Cache-Control': 'public, max-age=3600, stale-while-revalidate=86400',
      },
    })
  } catch (e) {
    await logBotError({
      source: 'api_media',
      functionName: 'GET /api/media',
      error: e,
      route: '/api/media',
      httpStatus: 502,
      requestId: req.headers.get('x-vercel-id'),
    })
    return NextResponse.json(
      { error: 'Proxy tidak dapat dijangkau. Coba lagi.' },
      { status: 502 }
    )
  }
}