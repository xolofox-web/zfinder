// Perintah .film untuk WhatsApp bot ZFinder (data dari TMDb). Butuh env TMDB_API_KEY.
const BASE = 'https://api.themoviedb.org/3'
const IMG = 'https://image.tmdb.org/t/p/w500'

export function isFilmCmd(text) {
  return /^\.film(\s|$)/i.test(String(text ?? '').trim())
}

async function tmdb(path, params = {}) {
  const url = new URL(BASE + path)
  url.search = new URLSearchParams({ api_key: process.env.TMDB_API_KEY, language: 'id-ID', ...params })
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) })
  if (!res.ok) throw new Error(`TMDb HTTP ${res.status}`)
  return res.json()
}

export async function handleFilm(sock, m, jid, text, log = console.log) {
  const reply = (t) => sock.sendMessage(jid, { text: t }, { quoted: m })
  const fail = async (err) => {
    log('.film gagal:', err?.message ?? err)
    await reply('⚠️ Terjadi kesalahan saat mengambil data film/serial.').catch(() => {})
  }
  const query = String(text).trim().slice(5).trim().slice(0, 100)
  if (!query) return reply('Format: *.film <judul film/series>*\nContoh: *.film karma*')
  if (!process.env.TMDB_API_KEY) return reply('Fitur film belum dikonfigurasi.')

  const kirimDetail = async (item) => {
    const isTv = item.media_type === 'tv'
    const path = `/${isTv ? 'tv' : 'movie'}/${item.id}`
    const d = await tmdb(path, { append_to_response: 'credits' })
    const sinopsis = d.overview || (await tmdb(path, { language: 'en-US' })).overview || 'Sinopsis tidak tersedia.'
    const judul = isTv ? d.name : d.title
    const asli = isTv ? d.original_name : d.original_title
    const rilis = isTv ? d.first_air_date : d.release_date
    const menit = isTv ? d.episode_run_time?.[0] : d.runtime
    const sutradara = isTv
      ? d.created_by?.map((c) => c.name).join(', ')
      : d.credits?.crew?.find((c) => c.job === 'Director')?.name

    const caption =
      `🎬 *${judul}* (${rilis ? rilis.split('-')[0] : '-'})\n` +
      (asli && asli !== judul ? `🏷️ *Judul Asli:* ${asli}\n` : '') +
      `📌 *Tipe:* ${isTv ? `Serial TV (${d.number_of_episodes || '?'} Episode)` : 'Film Layar Lebar'}\n\n` +
      `⭐ *Rating TMDb:* ${d.vote_average ? d.vote_average.toFixed(1) : '-'}/10\n` +
      `🎭 *Genre:* ${d.genres?.map((g) => g.name).join(', ') || '-'}\n` +
      `🕒 *Durasi:* ${menit ? `${menit} menit${isTv ? '/eps' : ''}` : '-'}\n` +
      `🎥 *Sutradara/Kreator:* ${sutradara || '-'}\n` +
      `👥 *Pemain:* ${d.credits?.cast?.slice(0, 5).map((c) => c.name).join(', ') || '-'}\n` +
      `📅 *Rilis:* ${rilis || '-'}\n\n` +
      `📝 *Sinopsis:*\n${sinopsis}\n\n_Data: TMDb_`

    if (d.poster_path) await sock.sendMessage(jid, { image: { url: IMG + d.poster_path }, caption }, { quoted: m })
    else await reply(caption)
  }

  const pilih = query.match(/^detail (movie|tv) (\d+)$/i) // ZH-TOMBOL
  if (pilih) return kirimDetail({ media_type: pilih[1].toLowerCase(), id: pilih[2] }).catch(fail)

  try {
    await reply(`🔎 Mencari "*${query}*" di TMDb...`)
    const hasil = ((await tmdb('/search/multi', { query })).results || [])
      .filter((i) => i.media_type === 'movie' || i.media_type === 'tv')
      .slice(0, 7)
    if (!hasil.length) return await reply(`❌ Film atau serial "*${query}*" tidak ditemukan.`)
    if (hasil.length === 1) return await kirimDetail(hasil[0])

    const baris = hasil.map((i, n) => {
      const tgl = i.media_type === 'tv' ? i.first_air_date : i.release_date
      const negara = i.origin_country?.join('/') || i.original_language?.toUpperCase() || '-'
      return `*${n + 1}.* ${i.media_type === 'tv' ? i.name : i.title} (${tgl ? tgl.split('-')[0] : '-'}) — [${i.media_type === 'tv' ? 'Series' : 'Movie'} | ${negara}]`
    })
    const sent = await tombolFilm(sock, m, jid, hasil, log, `🎬 *Hasil pencarian untuk "${query}":*\n\n${baris.join('\n')}\n\n_Balas (reply) pesan ini dengan angka *1 - ${hasil.length}* untuk melihat detail._`)

    let timer
    const listener = async ({ messages }) => {
      for (const msg of messages) {
        if (msg.key?.remoteJid !== jid) continue
        const ext = msg.message?.extendedTextMessage ?? msg.message?.ephemeralMessage?.message?.extendedTextMessage
        if (ext?.contextInfo?.stanzaId !== sent.key.id) continue
        const n = Number((ext.text || '').trim())
        if (!Number.isInteger(n) || n < 1 || n > hasil.length) continue
        clearTimeout(timer)
        sock.ev.off('messages.upsert', listener)
        await kirimDetail(hasil[n - 1]).catch(fail)
        return
      }
    }
    sock.ev.on('messages.upsert', listener)
    timer = setTimeout(() => sock.ev.off('messages.upsert', listener), 60_000)
  } catch (err) {
    await fail(err)
  }
}

async function tombolFilm(sock, m, jid, hasil, log, text) {
  const rows = hasil.map((i, n) => {
    const tv = i.media_type === 'tv'
    const tgl = tv ? i.first_air_date : i.release_date
    return { title: (n + 1 + '. ' + (tv ? i.name : i.title)).slice(0, 60),
      description: (tgl ? tgl.split('-')[0] : '-') + ' • ' + (tv ? 'Series' : 'Movie'),
      id: '.film detail ' + i.media_type + ' ' + i.id }
  })
  try {
    const b = await import('@whiskeysockets/baileys')
    const lib = { ...(b.default && typeof b.default === 'object' ? b.default : {}), ...b }
    const I = lib.proto.Message.InteractiveMessage
    const buttons = [{ name: 'single_select', buttonParamsJson: JSON.stringify({ title: '🎬 Pilih Film', sections: [{ title: 'Hasil pencarian', rows }] }) }]
    const msg = lib.generateWAMessageFromContent(jid, { viewOnceMessage: { message: {
      messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 },
      interactiveMessage: I.create({
        header: I.Header.create({ title: '', hasMediaAttachment: false }),
        body: I.Body.create({ text }),
        footer: I.Footer.create({ text: 'ZFinder · Data TMDb' }),
        nativeFlowMessage: I.NativeFlowMessage.create({ buttons, messageParamsJson: '' }),
      }),
    } } }, { userJid: sock.user?.id })
    await sock.relayMessage(jid, msg.message, { messageId: msg.key.id,
      additionalNodes: [{ tag: 'biz', attrs: {}, content: [{ tag: 'interactive', attrs: { type: 'native_flow', v: '1' }, content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }] }] }] })
    return msg
  } catch (e) {
    log('.film tombol gagal:', e?.message ?? e)
    return sock.sendMessage(jid, { text }, { quoted: m })
  }
}
