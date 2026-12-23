import { NextResponse } from 'next/server'
import { logBotError } from '@/lib/bot-store'

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url)
  const videoUrl = searchParams.get('url')

  if (!videoUrl) {
    return new NextResponse('Missing URL', { status: 400 })
  }

  try {
    const urlObj = new URL(videoUrl)
    
    let referer = 'https://www.tiktok.com/'
    if (urlObj.hostname.includes('snaptik')) referer = 'https://snaptik.fit/'
    if (urlObj.hostname.includes('tiktokcdn')) referer = 'https://www.tiktok.com/'

    // TAMBAHAN: Header Origin & Range agar video tidak diblokir dan bisa di-seek (geser timeline)
    const response = await fetch(videoUrl, {
      headers: {
        'Referer': referer,
        'Origin': referer.replace(/\/$/, ''), // Origin harus tanpa trailing slash
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Accept': 'video/webm,video/ogg,video/*;q=0.9,application/ogg;q=0.7,audio/*;q=0.6,*/*;q=0.5',
        'Accept-Language': 'en-US,en;q=0.5',
        'Range': req.headers.get('range') || '', // Teruskan request Range untuk fitur seek
      },
    })

    if (!response.ok) {
      return new NextResponse(`Proxy Error: ${response.statusText}`, { status: response.status })
    }

    const headers = new Headers()
    response.headers.forEach((value, key) => {
      if (['content-type', 'content-length', 'content-range', 'accept-ranges'].includes(key.toLowerCase())) {
        headers.set(key, value)
      }
    })
    headers.set('Access-Control-Allow-Origin', '*')

    return new NextResponse(response.body, {
      status: response.status,
      headers: headers,
    })
  } catch (error) {
    await logBotError({
      source: 'api_video_proxy',
      functionName: 'GET /api/video-proxy',
      error,
      route: '/api/video-proxy',
      httpStatus: 500,
      requestId: req.headers.get('x-vercel-id'),
    })
    return new NextResponse('Error proxying video', { status: 500 })
  }
}