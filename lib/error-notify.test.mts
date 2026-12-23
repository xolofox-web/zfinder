import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { notifyOwner } from './error-notify.ts'

const originalEnv = {
  vercel: process.env.VERCEL_ENV,
  token: process.env.TELEGRAM_BOT_TOKEN,
  chat: process.env.OWNER_CHAT_ID,
}
const originalFetch = globalThis.fetch

function setEnv(values: { vercel?: string; token?: string; chat?: string }) {
  if (values.vercel === undefined) delete process.env.VERCEL_ENV
  else process.env.VERCEL_ENV = values.vercel
  if (values.token === undefined) delete process.env.TELEGRAM_BOT_TOKEN
  else process.env.TELEGRAM_BOT_TOKEN = values.token
  if (values.chat === undefined) delete process.env.OWNER_CHAT_ID
  else process.env.OWNER_CHAT_ID = values.chat
}

function restoreEnv() {
  if (originalEnv.vercel === undefined) delete process.env.VERCEL_ENV
  else process.env.VERCEL_ENV = originalEnv.vercel
  if (originalEnv.token === undefined) delete process.env.TELEGRAM_BOT_TOKEN
  else process.env.TELEGRAM_BOT_TOKEN = originalEnv.token
  if (originalEnv.chat === undefined) delete process.env.OWNER_CHAT_ID
  else process.env.OWNER_CHAT_ID = originalEnv.chat
  globalThis.fetch = originalFetch
}

afterEach(restoreEnv)

test('tidak mengirim di luar production', async () => {
  setEnv({ vercel: 'development', token: 'token', chat: '123' })
  let calls = 0
  globalThis.fetch = (async () => {
    calls++
    return new Response('ok', { status: 200 })
  }) as typeof fetch

  await notifyOwner({ source: 'test', functionName: 'non-prod', message: 'x' })
  assert.equal(calls, 0)
})

test('tidak mengirim tanpa token atau chat', async () => {
  setEnv({ vercel: 'production', token: '', chat: '123' })
  let calls = 0
  globalThis.fetch = (async () => {
    calls++
    return new Response('ok', { status: 200 })
  }) as typeof fetch

  await notifyOwner({ source: 'test', functionName: 'no-token', message: 'x' })
  assert.equal(calls, 0)

  setEnv({ vercel: 'production', token: 'token', chat: '' })
  await notifyOwner({ source: 'test', functionName: 'no-chat', message: 'x' })
  assert.equal(calls, 0)
})

test('mengirim pesan dan membatasi cooldown', async () => {
  setEnv({ vercel: 'production', token: '123:ABC', chat: '456' })
  const calls: Array<{ url: string; body: any }> = []
  globalThis.fetch = (async (input: any, init?: any) => {
    calls.push({ url: String(input), body: JSON.parse(init.body) })
    return new Response('ok', { status: 200 })
  }) as typeof fetch

  await notifyOwner({ source: 'test', functionName: 'cooldown', message: 'pesan [redacted]' })
  await notifyOwner({ source: 'test', functionName: 'cooldown', message: 'lagi' })

  assert.equal(calls.length, 1)
  assert.match(calls[0].url, /bot123:ABC\/sendMessage$/)
  assert.equal(calls[0].body.chat_id, '456')
  assert.match(calls[0].body.text, /Pesan: pesan \[redacted\]/)
})

test('gagal network atau non-OK tidak throw', async () => {
  setEnv({ vercel: 'production', token: 'token', chat: '123' })

  globalThis.fetch = (async () => {
    throw new Error('network down')
  }) as typeof fetch
  await assert.doesNotReject(() =>
    notifyOwner({ source: 'test', functionName: 'network', message: 'x' })
  )

  globalThis.fetch = (async () => new Response('nope', { status: 500 })) as typeof fetch
  await assert.doesNotReject(() =>
    notifyOwner({ source: 'test', functionName: 'http', message: 'x' })
  )
})