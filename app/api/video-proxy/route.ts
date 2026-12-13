import { NextResponse } from 'next/server'

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url)
  const videoUrl = searchParams.get('url')

  if (!videoUrl) {
    return new NextResponse('Missing URL', { status: 400 })
  }

  try {
    const range = req.headers.get('range') // Penting untuk fitur seek/geser timeline video

    const response = await fetch(videoUrl, {
      headers: {
        // Trik agar server TikTok mengira ini diakses dari TikTok langsung
        'Referer': 'https://www.tiktok.com/',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Accept': '*/*',
        ...(range ? { 'Range': range } : {})
      },
    })

    if (!response.ok) {
      return new NextResponse(`Proxy Error: ${response.statusText}`, { status: response.status })
    }

    // Teruskan stream video
    const headers = new Headers()
    response.headers.forEach((value, key) => {
      // Teruskan header penting untuk video
      if (['content-type', 'content-length', 'content-range', 'accept-ranges'].includes(key.toLowerCase())) {
        headers.set(key, value)
      }
    })
    
    // Izinkan akses lintas domain
    headers.set('Access-Control-Allow-Origin', '*')

    return new NextResponse(response.body, {
      status: response.status,
      headers: headers,
    })
  } catch (error) {
    return new NextResponse('Error proxying video', { status: 500 })
  }
}