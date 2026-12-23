// wa-worker/lk21-cmd.mjs
// Integrasi LK21 untuk WhatsApp Bot ZFinder.
// Adaptasi logika dari lk21-cmd.js, tetapi memakai fetch native supaya tidak
// menambah dependency axios/cheerio (keduanya tidak ada di package.json worker).
const LK21_BASE = (process.env.LK21_BASE || 'https://tv14.lk21official.cc').replace(/\/$/, '')
const LK21_TIMEOUT_MS = 20_000
const LK21_LIMIT = 10
const lastByChat = new Map() // jid -> { text, mode, at } untuk perintah ".lk21 kirim"

const clean = (s) => String(s ?? '')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&amp;/g, '&')
  .replace(/&quot;/g, '"')
  .replace(/&#039;/g, "'")
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/\s+/g, ' ')
  .trim()

const numOf = (x) => String(x ?? '').split('@')[0].split(':')[0]

async function fetchLk21Html(url) {
  const res = await fetch(url, {
    redirect: 'follow',
    headers: {
      'User-Agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36',
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
      'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
      Referer: LK21_BASE + '/',
    },
    signal: AbortSignal.timeout(LK21_TIMEOUT_MS),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return await res.text()
}

function parsePosterBlocks(html, limit = LK21_LIMIT) {
  const items = []
  const seen = new Set()
  const articleRe = /<article[^>]*itemscope[^>]*>([\s\S]*?)<\/article>/gi
  let match

  const extractPoster = (block) => {
    const linkM = block.match(/<a[^>]+href=["']([^"']+)["'][^>]*itemprop=["']url["']/i)
      || block.match(/<a[^>]+href=["']([^"']+)["'][^>]*>/i)
    if (!linkM) return null
    let url = linkM[1]
    if (url.startsWith('//')) url = 'https:' + url
    else if (url.startsWith('/')) url = LK21_BASE + url

    const titleM = block.match(/<h3[^>]*class=["'][^"']*poster-title[^"']*["'][^>]*>([\s\S]*?)<\/h3>/i)
      || block.match(/<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/i)
    const altM = block.match(/<img[^>]+alt=["']([^"']+)["']/i)
    const title = clean(titleM?.[1] || altM?.[1] || '')
    if (!title) return null

    const ratingM = block.match(/itemprop=["']ratingValue["'][^>]*>(\d+(?:\.\d+)?)/i)
      || block.match(/class=["'][^"']*rating[^"']*["'][^>]*>[\s\S]{0,200}?(\d+(?:\.\d+)?)/i)
    const yearM = block.match(/itemprop=["']datePublished["'][^>]*>(\d{4})</i)
      || block.match(/class=["'][^"']*year[^"']*["'][^>]*>(\d{4})</i)
      || block.match(/\b(19\d{2}|20\d{2})\b/)
    const genreMeta = block.match(/<meta[^>]+itemprop=["']genre["'][^>]+content=["']([^"']*)["']/i)
      || block.match(/<meta[^>]+content=["']([^"']*)["'][^>]*itemprop=["']genre["']/i)
    const genreDiv = block.match(/<div[^>]*class=["'][^"']*genre[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)
    const episodeM = block.match(/<span[^>]*class=["'][^"']*episode[^"']*["'][^>]*>([\s\S]*?)<\/span>/i)
    const durationM = block.match(/<span[^>]*class=["'][^"']*duration[^"']*["'][^>]*>([\s\S]*?)<\/span>/i)
    const episode = episodeM ? clean(episodeM[1]).replace(/^EPS\s*/i, 'E.') : ''
    const duration = durationM ? clean(durationM[1]) : ''
    const info = [episode, duration].filter(Boolean).join(' · ') || '-'

    return {
      title,
      url,
      poster: '',
      rating: ratingM?.[1] || '-',
      year: yearM?.[1] || '-',
      info,
      badge: /HD/i.test(block) ? 'HD' : '',
      genre: clean(genreMeta?.[1] || genreDiv?.[1] || ''),
    }
  }

  while ((match = articleRe.exec(html)) !== null && items.length < limit) {
    const data = extractPoster(match[1])
    if (data && !seen.has(data.url)) {
      seen.add(data.url)
      items.push(data)
    }
  }

  return items
}

function parseLk21Html(html, limit = LK21_LIMIT) {
  const items = []
  const seen = new Set()

  // Pola 1: blok item/film standar.
  const blockRe = /<div[^>]+class=["'][^"']*(?:item|film-item|movie-item|post-item|col-item)[^"']*["'][^>]*>([\s\S]*?)<\/div>\s*(?=<div[^>]+class=["'][^"']*(?:item|film-item|movie-item|post-item|col-item)|<\/main|<footer|$)/gi
  let match

  const extractFromBlock = (block) => {
    const linkM = block.match(/href=["'](https?:\/\/[^"']+|\/[^"']+)["']/i)
    const imgM = block.match(/<img[^>]+(?:data-src|data-lazy-src|src)=["']([^"']+)["'][^>]*>/i)
    if (!linkM || !imgM) return null
    let url = linkM[1]
    if (url.startsWith('/')) url = LK21_BASE + url
    const poster = imgM[1].startsWith('//') ? 'https:' + imgM[1] : imgM[1]

    const titleTagM = block.match(/<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/i)
    const altM = imgM[0].match(/alt=["']([^"']+)["']/i)
    const title = clean(titleTagM?.[1] || altM?.[1] || '')
    if (!title) return null

    const ratingM = block.match(/(?:rating|score|star)[^>]*>[\s\S]*?(\d+(?:\.\d+)?)/i) || block.match(/★\s*(\d+(?:\.\d+)?)/)
    const yearM = block.match(/\b(19\d{2}|20\d{2})\b/)
    const epM = block.match(/\b(?:EPS?|Episode|S)\s*\.?\s*(\d+)\b/i)
    const durM = block.match(/\b(\d{1,2}:\d{2})\b/)
    const genreM = block.match(/(?:genre|kategori|category)[^>]*>([\s\S]*?)<\/(?:span|div|p|a)>/i)
    const badgeM = block.match(/\b(HD|CAM|WEB-DL|HDRip|BLURAY|EPS\s*\d+)\b/i)

    const info = epM ? `S.${epM[1]}` : durM ? durM[1] : '-'
    return {
      title,
      url,
      poster,
      rating: ratingM?.[1] || '-',
      year: yearM?.[1] || '-',
      info,
      badge: badgeM?.[1]?.toUpperCase() || '',
      genre: genreM ? clean(genreM[1]) : '',
    }
  }

  while ((match = blockRe.exec(html)) !== null && items.length < limit) {
    const data = extractFromBlock(match[1])
    if (data && !seen.has(data.url)) {
      seen.add(data.url)
      items.push(data)
    }
  }

  if (items.length > 0) return items

  // Struktur utama situs LK21: artikel schema.org (poster/title/rating/year/genre).
  return parsePosterBlocks(html, limit)
}

function formatLk21(movies, mode) {
  const lines = [
    `🎬 *${mode.toUpperCase()}*`,
    '━━━━━━━━━━━━━━━━━━━━',
    '',
  ]
  movies.forEach((mv, i) => {
    lines.push(`${i + 1}. *${clean(mv.title)}* (${mv.year || '-'})`)
    const meta = []
    if (mv.rating && mv.rating !== '-') meta.push(`⭐ ${mv.rating}`)
    if (mv.badge) meta.push(`🏷 ${mv.badge}`)
    if (mv.info && mv.info !== '-') meta.push(`⏱ ${mv.info}`)
    if (meta.length) lines.push(`   ${meta.join(' | ')}`)
    if (mv.genre) lines.push(`   🎭 ${clean(mv.genre).slice(0, 80)}`)
    lines.push(`   🔗 ${mv.url}`)
    lines.push('')
  })
  lines.push('━━━━━━━━━━━━━━━━━━━━')
  lines.push(`Sumber: ${LK21_BASE}`)
  return lines.join('\n')
}

function emptyMessage(mode, arg) {
  if (/series/i.test(mode)) {
    return '⚠️ Tidak ada series yang ditemukan di LK21.\nSumber bisa diblokir, sedang maintenance, atau struktur HTML berubah. Coba lagi nanti.'
  }
  if (/pencarian/i.test(mode)) {
    return `⚠️ Tidak ada film untuk "${arg}" di LK21.\nSumber bisa diblokir, sedang maintenance, atau struktur HTML berubah. Coba kata kunci lain.`
  }
  return '⚠️ Tidak ada film terbaru dari LK21.\nSumber bisa diblokir, sedang maintenance, atau struktur HTML berubah. Coba lagi nanti.'
}

export function isLk21Cmd(text) {
  return /^\.lk21(\s|$)/i.test(String(text ?? '').trim())
}

export async function handleLk21(sock, m, jid, text, log = console.log, policy = {}) {
  const { isOk, canUse, isOwner, sendDenied } = policy
  const own = String(process.env.WA_PHONE ?? '').replace(/\D/g, '')
  const raw = String(m?.message?.conversation ?? m?.message?.extendedTextMessage?.text ?? '').trim()
  const sender = m?.key?.fromMe ? own : numOf(m?.key?.participantAlt || m?.key?.remoteJidAlt || m?.key?.participant || jid)

  if (!isOk || !canUse || !isOk(sender) || !canUse(sender)) {
    if (sendDenied) await sendDenied(sock, jid)
    else await sock.sendMessage(jid, { text: '🚫 Akses ditolak.' }).catch(() => undefined)
    return
  }

  const react = (t) => sock.sendMessage(jid, { react: { text: t, key: m.key } }).catch(() => undefined)
  const say = (t) => sock.sendMessage(jid, { text: t })
  const arg = raw.replace(/^\.lk21\s*/i, '').trim()
  const isSeries = /^series$/i.test(arg)
  const isKirim = /^kirim$/i.test(arg)
  const ownerCheck = typeof isOwner === 'function' ? isOwner : (s) => s === own
  if (isKirim && !ownerCheck(sender)) {
    await say('⚠️ Perintah .lk21 kirim hanya untuk owner.')
    await react('❌')
    return
  }
  const last = isKirim ? lastByChat.get(jid) : null

  let targetUrl = LK21_BASE + '/'
  let mode = 'Film Terbaru & Unggulan LK21'
  let textOut = null
  let useLast = false

  if (isKirim && last) {
    textOut = last.text
    useLast = true
  } else if (isSeries) {
    targetUrl = LK21_BASE + '/series/ongoing'
    mode = 'Series Unggulan LK21'
  } else if (isKirim) {
    // Belum ada hasil terakhir: ambil daftar terbaru sebagai cadangan.
    targetUrl = LK21_BASE + '/'
    mode = 'Film Terbaru LK21 (Kirim ke Owner)'
  } else if (/^(cari|search)\s+/i.test(arg)) {
    const q = arg.replace(/^(cari|search)\s+/i, '').trim()
    targetUrl = `${LK21_BASE}/search/?s=${encodeURIComponent(q)}`
    mode = `Pencarian LK21: "${q}"`
  } else if (arg) {
    targetUrl = `${LK21_BASE}/search/?s=${encodeURIComponent(arg)}`
    mode = `Pencarian LK21: "${arg}"`
  }

  await react('🕑')
  try {
    if (!useLast) {
      const html = await fetchLk21Html(targetUrl)
      const movies = parseLk21Html(html, LK21_LIMIT)
      if (movies.length === 0) {
        await say(emptyMessage(mode, arg))
        await react('❌')
        return
      }
      textOut = formatLk21(movies, mode)
      lastByChat.set(jid, { text: textOut, mode, at: Date.now() })
    }

    if (isKirim) {
      if (!own) {
        await say('⚠️ WA_PHONE belum disiapkan, sehingga hasil LK21 tidak bisa dikirim ke owner.')
        await react('❌')
        return
      }
      await sock.sendMessage(`${own}@s.whatsapp.net`, { text: textOut })
      await say(`✅ Hasil LK21 telah dikirim ke owner.`)
      await react('✅')
      return
    }

    await say(textOut)
    await react('✅')
  } catch (e) {
    const msg = String(e?.message ?? e).slice(0, 200)
    log('.Lk21 error:', msg)
    await say(`⚠️ Gagal mengambil data LK21: ${msg}`)
    await say('Periksa koneksi/situs LK21. Jika situs memblokir akses atau struktur HTML berubah, hasil mungkin tidak tersedia.')
    await react('❌')
  }
}