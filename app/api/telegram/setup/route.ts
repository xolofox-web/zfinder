// app/api/telegram/setup/route.ts
import { NextResponse } from 'next/server'
import { logBotError } from '@/lib/bot-store'
import { setWebhook, getWebhookInfo } from '@/lib/telegram'

export const runtime = 'nodejs'

function authorized(req: Request): boolean {
  const key = new URL(req.url).searchParams.get('key')
  return Boolean(process.env.TELEGRAM_ADMIN_SECRET) && key === process.env.TELEGRAM_ADMIN_SECRET
}

/**
 * GET /api/telegram/setup?key=ADMIN_SECRET
 *   → cek status webhook saat ini
 */
export async function GET(req: Request) {
  if (!authorized(req)) {
    return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 })
  }
  try {
    const info = await getWebhookInfo()
    return NextResponse.json({ ok: true, info })
  } catch (e) {
    await logBotError({
      source: 'telegram_setup',
      functionName: 'GET /api/telegram/setup',
      error: e,
      route: '/api/telegram/setup',
      httpStatus: 502,
      requestId: req.headers.get('x-vercel-id'),
    })
    return NextResponse.json(
      { ok: false, error: 'Gagal membaca status webhook. Coba lagi.' },
      { status: 502 }
    )
  }
}

/**
 * POST /api/telegram/setup?key=ADMIN_SECRET
 *   body: { url?: string }
 *   → daftarkan webhook ke Telegram
 */
export async function POST(req: Request) {
  if (!authorized(req)) {
    return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 })
  }

  const body = (await req.json().catch(() => ({}))) as { url?: string }
  const fallback = process.env.NEXT_PUBLIC_APP_URL
    ? `${process.env.NEXT_PUBLIC_APP_URL.replace(/\/$/, '')}/api/telegram/webhook`
    : ''
  const url = body.url || fallback

  if (!url || !/^https:\/\//i.test(url)) {
    return NextResponse.json({ ok: false, error: 'URL wajib https' }, { status: 400 })
  }
  if (!process.env.TELEGRAM_WEBHOOK_SECRET) {
    return NextResponse.json(
      { ok: false, error: 'TELEGRAM_WEBHOOK_SECRET belum diset di env' },
      { status: 500 }
    )
  }

  try {
    const result = await setWebhook(url, process.env.TELEGRAM_WEBHOOK_SECRET)
    return NextResponse.json({ ok: true, url, result })
  } catch (e) {
    await logBotError({
      source: 'telegram_setup',
      functionName: 'POST /api/telegram/setup',
      error: e,
      route: '/api/telegram/setup',
      httpStatus: 502,
      requestId: req.headers.get('x-vercel-id'),
    })
    return NextResponse.json(
      { ok: false, error: 'Gagal mengatur webhook. Coba lagi.' },
      { status: 502 }
    )
  }
}
