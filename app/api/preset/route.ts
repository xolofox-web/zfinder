import { NextResponse } from 'next/server'
import { logBotError } from '@/lib/bot-store'
import { fetchPresetXml, AM_BASE_URL } from '@/lib/am-client'
import { parsePresetXml } from '@/lib/parse-xml'

export const runtime = 'nodejs'

export async function GET(req: Request) {
  const target = new URL(req.url).searchParams.get('url')?.trim()

  if (!target) {
    return NextResponse.json({ ok: false, error: 'Parameter url wajib' }, { status: 400 })
  }
  if (target.length > 1000) {
    return NextResponse.json({ ok: false, error: 'URL terlalu panjang' }, { status: 400 })
  }

  try {
    const { xml, name } = await fetchPresetXml(target)
    if (!xml) throw new Error('XML kosong dari upstream')

    const parsed = parsePresetXml(xml, AM_BASE_URL, name)
    return NextResponse.json({
      ok: true,
      target,
      ...parsed,
      // Kirim hanya preview — XML penuh bisa ratusan KB.
      xmlPreview: xml.slice(0, 400) + (xml.length > 400 ? '…' : ''),
    })
  } catch (e) {
    await logBotError({
      source: 'api_preset',
      functionName: 'GET /api/preset',
      error: e,
      route: '/api/preset',
      httpStatus: 502,
      requestId: req.headers.get('x-vercel-id'),
    })
    return NextResponse.json(
      { ok: false, error: 'Gagal mengambil preset. Coba lagi.' },
      { status: 502 }
    )
  }
}