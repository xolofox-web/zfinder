// Perintah .tv untuk WhatsApp bot ZFinder (TemplateViral).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { home, search, detail, related, resolveLink, downloadMedia } from './templateviral.mjs'

const COOLDOWN_MS = 3_000
const MAX_BYTES = 30 * 1024 * 1024
const FILTERS = ['app', 'ratio', 'slots', 'sort', 'ai', 'tier', 'offset', 'limit']
const last = new Map()

const HELP = `*MENU .tv*
.tv — template terbaru
.tv home [limit] [offset]
.tv search <kata>  (atau .tv <kata>)
.tv detail <id>
.tv related <id>
.tv resolve <link>
.tv download <id> [preview|cover|tiktok]
Filter: --app --ratio 9:16 --slots 3 --sort --tier free|pro --ai --limit --offset`

const timeout = (p, ms = 45_000) => {
  let t
  const limit = new Promise((_, rej) => { t = setTimeout(() => rej(new Error('timeout')), ms) })
  return Promise.race([p, limit]).finally(() => clearTimeout(t))
}

function parse(text) {
  const args = String(text).trim().split(/\s+/).slice(1)
  const pos = [], opts = {}
  for (let i = 0; i < args.length; i++) {
    const k = args[i].replace(/^(--|—)/, '')
    if (k !== args[i]) { if (FILTERS.includes(k) && args[i + 1]) opts[k] = args[++i] }
    else pos.push(args[i].replace(/^["“]|["”]$/g, ''))
  }
  return { pos, opts }
}

const bersih = (t) => String(t ?? '').replace(/[*_~`]/g, '').replace(/\s+/g, ' ').trim()

const tebal = (t) => `*${t}*`

const list = (title, items) => !items.length ? `${tebal(bersih(title))}\n\n${tebal('Tidak ada hasil.')}` : `${tebal(bersih(title))}\n\n` + items.map((it, i) =>
  [`${i + 1}. ${bersih(it.title)}`,
    `ID: ${it.id}`,
    [it.ratio, it.slots != null ? `${it.slots} slot` : null, it.tier].filter(Boolean).join(' • '),
    it.page_url].filter(Boolean).map(tebal).join('\n')).join('\n\n━━━━━━━━━━━━\n\n') +
  `\n\n${tebal('Detail: .tv detail <ID>')}\n${tebal('website: zyxell.my.id')}`

export function isTvCmd(text) {
  return /^\.tv(\s|$)/i.test(String(text ?? '').trim())
}

export async function handleTv(sock, m, jid, text, log = console.log) {
  const send = (content) => sock.sendMessage(jid, content, { quoted: m })
  const reply = (t) => kirimTombol(sock, m, jid, t, log) // ZH-TOMBOL
  const { pos, opts } = parse(text)
  let cmd = (pos[0] ?? 'home').toLowerCase()
  if (cmd === 'help') return reply(HELP)
  let rest = pos.slice(1)
  if (!['home', 'search', 'detail', 'related', 'resolve', 'download'].includes(cmd)) { rest = pos; cmd = 'search' }

  const now = Date.now()
  if (now - (last.get(jid) ?? 0) < COOLDOWN_MS) return reply('Tunggu sebentar sebelum memakai .tv lagi.')
  last.set(jid, now)

  const limit = Math.min(Math.max(Number(opts.limit ?? (cmd === 'home' && rest[0])) || 5, 1), 10)
  const offset = Math.max(Number(opts.offset ?? (cmd === 'home' && rest[1])) || 0, 0)
  const query = { ...opts, limit, offset }
  const id = /^[\w-]{1,40}$/.test(rest[0] ?? '') ? rest[0] : null

  try {
    if (cmd === 'home') return await reply(list('*TEMPLATE TERBARU*', (await timeout(home(query))).items))
    if (cmd === 'search') {
      const q = rest.join(' ').slice(0, 60)
      if (!q) return await reply(HELP)
      return await reply(list(`*HASIL: ${q}*`, (await timeout(search(q, query))).items))
    }
    if (cmd === 'resolve') {
      if (!/^https:\/\/\S{4,300}$/.test(rest[0] ?? '')) return await reply('Format: .tv resolve https://alight.link/...')
      const r = await timeout(resolveLink(rest[0]))
      const clean = JSON.stringify(r, (k, v) => (/assetSig|am_pack/i.test(k) ? undefined : v), 2)
      return await reply(`*RESOLVE*\n${clean.slice(0, 3000)}`)
    }
    if (!id) return await reply(`Format: .tv ${cmd} <id>`)
    if (cmd === 'related') {
      const r = await timeout(related(id))
      return await reply(list(`*MIRIP: ${r.title}*`, r.items.slice(0, limit)))
    }
    if (cmd === 'detail') {
      const d = await timeout(detail(id))
      return await reply([`*${d.title}*`, `ID: ${d.id}`, `App: ${d.app} | ${d.tier}`,
        `Rasio: ${d.ratio} (${d.width}x${d.height})`, `Durasi: ${d.duration_s} dtk | Slot: ${d.slots}`,
        d.tiktokUsername ? `TikTok: @${d.tiktokUsername}` : null,
        d.slot_details.length ? `Isian: ${d.slot_details.map((s) => `${s.index}.${s.type}`).join(', ')}` : null,
        d.page_url].filter(Boolean).join('\n'))
    }
    const type = (rest[1] ?? 'preview').toLowerCase()
    if (!['preview', 'cover', 'tiktok'].includes(type)) return await reply('Jenis unduhan: preview, cover, atau tiktok.')
    const out = path.join(os.tmpdir(), `tv-${id}-${type}-${now}.${type === 'cover' ? 'webp' : 'mp4'}`)
    try {
      const r = await timeout(downloadMedia(id, { type, outputPath: out }), 90_000)
      if (r.size_bytes > MAX_BYTES) return await reply(`File terlalu besar. Buka: ${r.url}`)
      const file = fs.readFileSync(out)
      await send(type === 'cover'
        ? { image: file, caption: `Cover template ${id}` }
        : { video: file, caption: `${type} template ${id} — templateviral.web.id` })
    } finally {
      fs.rmSync(out, { force: true })
    }
  } catch (e) {
    log('.tv gagal:', e?.message ?? e)
    await reply('Permintaan .tv gagal, coba lagi nanti.')
  }
}

async function kirimTombol(sock, m, jid, text, log) {
  const btn = (name, o) => ({ name, buttonParamsJson: JSON.stringify(o) })
  const qr = (display_text, id) => btn('quick_reply', { display_text, id })
  const rows = [...text.matchAll(/^\*\d+\. (.+)\*\n\*ID: ([\w-]+)\*(?:\n\*(?!https?:)(.+)\*)?/gm)]
    .map(([, title, id, info]) => ({ title: title.slice(0, 60), description: info || 'ID ' + id, id: '.tv detail ' + id }))
  const detailId = !rows.length && /^App: /m.test(text) && text.match(/^ID: ([\w-]+)$/m)?.[1]
  let buttons
  if (rows.length) buttons = [
    btn('single_select', { title: '📋 Pilih Template', sections: [{ title: 'Template', rows }] }),
    qr('🔄 Terbaru', '.tv'), qr('❓ Bantuan', '.tv help')]
  else if (detailId) buttons = [
    qr('▶️ Preview', '.tv download ' + detailId + ' preview'),
    qr('🖼️ Cover', '.tv download ' + detailId + ' cover'),
    qr('🔗 Mirip', '.tv related ' + detailId)]
  if (!buttons) return sock.sendMessage(jid, { text }, { quoted: m })
  try {
    const b = await import('@whiskeysockets/baileys')
    const lib = { ...(b.default && typeof b.default === 'object' ? b.default : {}), ...b }
    const I = lib.proto.Message.InteractiveMessage
    const msg = lib.generateWAMessageFromContent(jid, { viewOnceMessage: { message: {
      messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 },
      interactiveMessage: I.create({
        header: I.Header.create({ title: '', hasMediaAttachment: false }),
        body: I.Body.create({ text }),
        footer: I.Footer.create({ text: 'ZFinder · Preset Finder' }),
        nativeFlowMessage: I.NativeFlowMessage.create({ buttons, messageParamsJson: '' }),
      }),
    } } }, { userJid: sock.user?.id })
    await sock.relayMessage(jid, msg.message, { messageId: msg.key.id,
      additionalNodes: [{ tag: 'biz', attrs: {}, content: [{ tag: 'interactive', attrs: { type: 'native_flow', v: '1' }, content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }] }] }] })
  } catch (e) {
    log('.tv tombol gagal:', e?.message ?? e)
    await sock.sendMessage(jid, { text }, { quoted: m })
  }
}
