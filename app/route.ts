import { NextResponse } from 'next/server'

export const runtime = 'nodejs'

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url)
  const videoUrl = searchParams.get('url')

  if (!videoUrl) {
    return new NextResponse('Missing URL parameter', { status: 400 })
  }

  try {
    const response = await fetch(videoUrl, {
      headers: {
        // Menyamarkan permintaan seolah-olah berasal dari TikTok
        'Referer': 'https://www.tiktok.com/',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Accept': '*/*',
      },
    })

    if (!response.ok) {
      return new NextResponse(`Failed to fetch video: ${response.statusText}`, { status: response.status })
    }

    // Meneruskan stream video langsung ke browser
    return new NextResponse(response.body, {
      status: 200,
      headers: {
        'Content-Type': response.headers.get('Content-Type') || 'video/mp4',
        'Cache-Control': 'public, max-age=3600',
        'Access-Control-Allow-Origin': '*', // Mengizinkan akses dari domain Vercel Anda
      },
    })
  } catch (error) {
    return new NextResponse('Error proxying video', { status: 500 })
  }
}