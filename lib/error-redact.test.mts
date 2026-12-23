import { test } from 'node:test'
import assert from 'node:assert/strict'
import { errorMessage, redactText } from './error-redact.ts'

test('menjaga pesan normal', () => {
  assert.equal(redactText('Upstream timeout setelah 5 detik'), 'Upstream timeout setelah 5 detik')
})

test('men-redact token Telegram', () => {
  assert.equal(redactText(`token 123456789:${'A'.repeat(40)}`), 'token [telegram-token]')
})

test('men-redact JWT', () => {
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.abcdefghijklmnop'
  assert.equal(redactText(`jwt ${jwt}`), 'jwt [jwt]')
})

test('men-redact URL beserta query', () => {
  assert.equal(
    redactText('kunjungi https://example.com/hook?token=SECRET123'),
    'kunjungi [url]'
  )
})

test('men-redact email dan nomor telepon', () => {
  assert.equal(
    redactText('kontak a@b.com / +628****7890'),
    'kontak [email] / [phone]'
  )
})

test('men-redact LID', () => {
  assert.equal(redactText('sender 1234567890@lid'), 'sender [lid]')
})

test('men-redact key=value', () => {
  assert.equal(redactText('password=supersecret'), 'password=[redacted]')
})

test('men-redact Authorization Bearer', () => {
  const out = redactText('Authorization: Bearer supersecret123')
  assert.equal(out.includes('supersecret123'), false)
  assert.equal(out.includes('[redacted]'), true)
})

test('men-redact Supabase key', () => {
  assert.equal(redactText('key sb_secret_abc123'), 'key [supabase-key]')
})

test('memotong pesan panjang', () => {
  assert.equal(redactText('a'.repeat(2000), 1000).length, 1000)
})

test('membaca message dari Error/object/string', () => {
  assert.equal(errorMessage(new Error('boom')), 'boom')
  assert.equal(errorMessage({ message: 'object' }), 'object')
  assert.equal(errorMessage('string'), 'string')
})