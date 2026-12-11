import { NextResponse } from 'next/server'
import { searchPresets, findPresets, fetchPresetXml, AM_BASE_URL } from '@/lib/am-client'
import { parsePresetXml } from '@/lib/parse-xml'
import { sendMessage, sendChatAction, escapeHtml, type TgUpdate } from '@/lib/telegram'

export const runtime = 'nodejs'

const BOT_HELP = `<b>🤖 AMFinder Bot</b>

<b>Commands:</b>
/search &lt;query&gt; — cari preset
/find &lt;video_url&gt; — preset dari video
/detail &lt;preset_url&gt; — detail preset
/slots &lt;preset_url&gt; — daftar slot media
/status — cek status API
/help — bantuan`

export async function POST(req: Request) {
  // Verifikasi secret header dari Telegram
  const secret = req.headers.get('x-telegram-bot-api-secret-token') || ''
  if (
    !process.env.TELEGRAM_WEBHOOK_SECRET ||
    secret !== process.env.TELEGRAM_WEBHOOK_SECRET
  ) {
    return new NextResponse('Unauthorized', { status: 401 })
  }

  let update: TgUpdate
  try {
    update = (await req.json()) as TgUpdate
  } catch {
    return NextResponse.json({ ok: true })
  }

  const msg = update.message
  const text = msg?.text?.trim()
  if (!msg || !text) return NextResponse.json({ ok: true })

  const chatId = msg.chat.id
  const [rawCmd, ...rest] = text.split(/\s+/)
  const cmd = rawCmd.toLowerCase()
  const arg = rest.join(' ').trim()

  // Balas cepat ke Telegram; proses async (Telegram retry jika >30s)
  ;(async () => {
    try {
      await sendChatAction(chatId, 'typing')
      await handleCommand(cmd, arg, chatId)
    } catch (e) {
      await sendMessage(
        chatId,
        `❌ Error: ${escapeHtml(e instanceof Error ? e.message : String(e))}`
      ).catch(() => undefined)
    }
  })()

  return NextResponse.json({ ok: true })
}

async function handleCommand(cmd: string, arg: string, chatId: number) {
  if (cmd === '/start' || cmd === '/help' || cmd === '/menu') {
    await sendMessage(chatId, BOT_HELP)
    return
  }

  if (cmd === '/status') {
    let amOk = false
    let latency: number | null = null
    try {
      const t0 = Date.now()
      const r = await fetch(`${AM_BASE_URL}/api/search?q=test&filter=preset`, {
        signal: AbortSignal.timeout(8000),
      })
      amOk = r.ok
      latency = Date.now() - t0
    } catch {
      /* ignore */
    }

    await sendMessage(
      chatId,
      `📡 <b>Status</b>\n\n` +
        `AM API: ${amOk ? '✅ OK' : '❌ DOWN'}\n` +
        `Latency: ${latency ?? '—'} ms\n` +
        `Base: <code>${escapeHtml(AM_BASE_URL)}</code>`
    )
    return
  }

  if (cmd === '/search') {
    if (!arg) {
      await sendMessage(chatId, '⚠️ Format: <code>/search alight motion</code>')
      return
    }
    const r = await searchPresets(arg)
    if (!r.items.length) {
      await sendMessage(chatId, `🔍 Tidak ada hasil untuk "<b>${escapeHtml(arg)}</b>".`)
      return
    }
    const lines = r.items.slice(0, 8).map((it, i) => {
      const title = escapeHtml((it.title || it.url).slice(0, 90))
      const author = escapeHtml(it.author || '—')
      return `${i + 1}. <a href="${it.url}">${title}</a>\n   👤 ${author}`
    })
    await sendMessage(
      chatId,
      `<b>🔍 Hasil: ${escapeHtml(arg)}</b> (${r.items.length})\n\n${lines.join('\n\n')}`
    )
    return
  }

  if (cmd === '/find') {
    if (!/^https?:\/\//i.test(arg)) {
      await sendMessage(chatId, '⚠️ Format: <code>/find https://www.tiktok.com/...</code>')
      return
    }
    const r = await findPresets(arg)
    if (!r.presets.length) {
      await sendMessage(chatId, '❌ Tidak ada preset terdeteksi dari video ini.')
      return
    }
    const lines = r.presets.slice(0, 8).map((p, i) => {
      const title = escapeHtml((p.title || p.url).slice(0, 90))
      return `${i + 1}. <a href="${p.url}">${title}</a>`
    })
    await sendMessage(
      chatId,
      `<b>🎬 Preset ditemukan (${r.presets.length})</b>\n\n${lines.join('\n')}`
    )
    return
  }

  if (cmd === '/detail' || cmd === '/slots') {
    if (!arg) {
      await sendMessage(chatId, `⚠️ Format: <code>${cmd} &lt;preset_url&gt;</code>`)
      return
    }
    const { xml, name } = await fetchPresetXml(arg)
    const p = parsePresetXml(xml, AM_BASE_URL, name)

    if (cmd === '/detail') {
      await sendMessage(
        chatId,
        `<b>🎬 ${escapeHtml(p.title)}</b>\n\n` +
          `📐 Resolusi: ${p.resolution || '—'}\n` +
          `🎞 FPS: ${p.fps ?? '—'}\n` +
          `⏱ Durasi: ${p.durationSec ?? '—'} s\n` +
          `🖼 Slot gambar: ${p.imageSlots.length}\n` +
          `🔊 Audio: ${p.audioList.length}\n` +
          `📦 Total media: ${p.media.length}`
      )
      return
    }

    if (!p.imageSlots.length) {
      await sendMessage(chatId, 'ℹ️ Preset ini tidak punya slot gambar.')
      return
    }
    const lines = p.imageSlots
      .slice(0, 15)
      .map(
        (s, i) =>
          `${i + 1}. <a href="${AM_BASE_URL}/preset/${encodeURIComponent(s)}">${escapeHtml(s)}</a>`
      )
    const more =
      p.imageSlots.length > 15 ? `\n\n… +${p.imageSlots.length - 15} slot lainnya` : ''
    await sendMessage(chatId, `<b>🖼 Slot (${p.imageSlots.length})</b>\n\n${lines.join('\n')}${more}`)
    return
  }

  await sendMessage(chatId, `❓ Command tidak dikenal.\n\n${BOT_HELP}`)
}