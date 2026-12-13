import { NextResponse } from 'next/server'

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url)
  const videoUrl = searchParams.get('url')

  if (!videoUrl) {
    return new NextResponse('Missing URL', { status: 400 })
  }

  try {
    const urlObj = new URL(videoUrl)
    
    // TAMBAHAN: Deteksi asal domain untuk Referer yang tepat agar tidak diblokir
    let referer = 'https://www.tiktok.com/'
    if (urlObj.hostname.includes('snaptik')) referer = 'https://snaptik.fit/'
    if (urlObj.hostname.includes('tiktokcdn')) referer = 'https://www.tiktok.com/'

    const response = await fetch(videoUrl, {
      headers: {
        // Trik agar server mengira ini diakses langsung dari web asalnya
        'Referer': referer,
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Accept': '*/*',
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
    return new NextResponse('Error proxying video', { status: 500 })
  }
}