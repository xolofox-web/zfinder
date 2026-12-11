import { NextResponse } from 'next/server'
import { findPresets } from '@/lib/am-client'

export const runtime = 'nodejs'

export async function GET(req: Request) {
  const url = new URL(req.url).searchParams.get('url')?.trim()

  if (!url || !/^https?:\/\//i.test(url)) {
    return NextResponse.json(
      { ok: false, error: 'Parameter url (http/https) wajib' },
      { status: 400 }
    )
  }
  if (url.length > 500) {
    return NextResponse.json({ ok: false, error: 'URL terlalu panjang' }, { status: 400 })
  }

  try {
    const data = await findPresets(url)
    return NextResponse.json({ ok: true, ...data })
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: e instanceof Error ? e.message : 'Upstream error' },
      { status: 502 }
    )
  }
}