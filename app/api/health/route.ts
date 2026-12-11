import { NextResponse } from 'next/server'
import { AM_BASE_URL } from '@/lib/am-client'

export const runtime = 'nodejs'

export async function GET() {
  let amOk = false
  let amLatency: number | null = null
  let amError: string | null = null

  try {
    const t0 = Date.now()
    const r = await fetch(`${AM_BASE_URL}/api/search?q=test&filter=preset`, {
      signal: AbortSignal.timeout(8000),
      headers: { 'User-Agent': 'amfinder-healthcheck' },
    })
    amLatency = Date.now() - t0
    amOk = r.ok
    if (!r.ok) amError = `HTTP ${r.status}`
  } catch (e) {
    amError = e instanceof Error ? e.message : 'fetch error'
  }

  return NextResponse.json({
    amApi: { ok: amOk, base: AM_BASE_URL, latencyMs: amLatency, error: amError },
    telegram: {
      configured: Boolean(process.env.TELEGRAM_BOT_TOKEN),
      webhookSecretSet: Boolean(process.env.TELEGRAM_WEBHOOK_SECRET),
      adminSecretSet: Boolean(process.env.TELEGRAM_ADMIN_SECRET),
    },
    time: new Date().toISOString(),
  })
}