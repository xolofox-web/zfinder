import { NextResponse } from 'next/server'
import { logBotError } from '@/lib/bot-store'
import { traceCreatorSource, fetchTikTokOembed } from '@/lib/trace'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams
  const url = (sp.get('url') || '').trim()
  const author = (sp.get('author') || '').replace(/^@/, '').trim()
  const key = process.env.WA_TRACE_KEY
  if (key && sp.get('key') !== key) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })
  }
  if (!/^https?:\/\//i.test(url) || !author) {
    return NextResponse.json({ ok: false, error: 'url dan author wajib diisi' }, { status: 400 })
  }
  try {
    let video: any = await fetchTikTokOembed(url).catch(() => null)
    if (!video) video = { url }
    const r: any = await traceCreatorSource(author, undefined, video)
    return NextResponse.json({
      ok: true,
      presets: (r.presets ?? [])
        .filter((p: any) => p.state !== 'dead')
        .map((p: any) => ({ url: p.url, state: p.state, origin: p.origin, via: p.via ?? null })),
      failure: r.failure ?? null,
      deadPresets: r.deadPresets ?? 0,
      profile: r.profile,
      sources: r.sources ?? [],
    })
  } catch (e: any) {
    await logBotError({
      source: 'api_trace',
      functionName: 'GET /api/trace',
      error: e,
      route: '/api/trace',
      httpStatus: 500,
      requestId: req.headers.get('x-vercel-id'),
    })
    return NextResponse.json({ ok: false, error: 'Gagal melacak sumber. Coba lagi.' }, { status: 500 })
  }
}
