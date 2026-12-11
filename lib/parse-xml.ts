export type MediaItem = {
  uri: string
  filename: string
  title: string
  type: string
  url?: string
  duration?: number | null
  width?: number | null
  height?: number | null
}

export type ParsedPreset = {
  name: string
  title: string
  resolution: string | null
  width: number | null
  height: number | null
  fps: number | null
  durationMs: number | null
  durationSec: number | null
  imageSlots: string[]
  audioList: { src: string; url: string }[]
  media: MediaItem[]
  xmlLength: number
}

function attr(tag: string, name: string): string {
  const m = tag.match(new RegExp(`${name}="([^"]*)"`, 'i'))
  return m ? m[1] : ''
}

export function parsePresetXml(
  xml: string,
  baseUrl: string,
  fallbackName = 'preset.xml'
): ParsedPreset {
  const sceneOpen = xml.match(/<scene\b[^>]*>/i)?.[0] || ''
  const width = parseInt(attr(sceneOpen, 'width'), 10) || null
  const height = parseInt(attr(sceneOpen, 'height'), 10) || null
  const fps = parseInt(attr(sceneOpen, 'fps'), 10) || null
  const durationMs = parseInt(attr(sceneOpen, 'totalTime'), 10) || null

  const media: MediaItem[] = []
  const mediaRe = /<media\b([^>]*)\/>/gi
  let m: RegExpExecArray | null
  while ((m = mediaRe.exec(xml)) !== null) {
    const attrs = m[1]
    const uri = attr(attrs, 'uri')
    const filename = attr(attrs, 'filename') || uri
    if (!uri && !filename) continue
    const type = attr(attrs, 'type') || 'image/png'
    media.push({
      uri,
      filename,
      title: attr(attrs, 'title') || filename,
      type,
      url: uri.startsWith('http') ? uri : `${baseUrl}/preset/${encodeURIComponent(uri)}`,
      duration: parseInt(attr(attrs, 'duration'), 10) || null,
      width: parseInt(attr(attrs, 'width'), 10) || null,
      height: parseInt(attr(attrs, 'height'), 10) || null,
    })
  }

  const imageSlots: string[] = []
  const fillRe = /fillImage="([^"]*)"/gi
  while ((m = fillRe.exec(xml)) !== null) {
    if (m[1] && m[1] !== 'null.' && !imageSlots.includes(m[1])) imageSlots.push(m[1])
  }

  const audioList: { src: string; url: string }[] = []
  const audRe = /<audio\b[^>]*\bsrc="([^"]*)"/gi
  while ((m = audRe.exec(xml)) !== null) {
    if (m[1]) {
      audioList.push({
        src: m[1],
        url: m[1].startsWith('http') ? m[1] : `${baseUrl}/preset/${encodeURIComponent(m[1])}`,
      })
    }
  }

  return {
    name: fallbackName,
    title: attr(sceneOpen, 'title') || fallbackName.replace(/\.xml$/i, ''),
    resolution: width && height ? `${width}x${height}` : null,
    width,
    height,
    fps,
    durationMs,
    durationSec: durationMs ? +(durationMs / 1000).toFixed(2) : null,
    imageSlots,
    audioList,
    media,
    xmlLength: xml.length,
  }
}