import { expect, test } from 'bun:test'
import { t } from './i18n'
import { more } from './more'

const URL_ = 'https://lumen.borodutch.com/go/more1/a?u=0'
const buttons = (code?: string) => more(code, URL_).keyboard.inline_keyboard.map((row) => row[0] as { text: string; url: string })

test('/more: Plaintext first, then the bots as deep links, a line and a button each', () => {
  for (const [code, maker] of [
    ['en', 'From the makers of this bot'],
    ['ru', 'От создателей этого бота'],
    ['es', 'De los creadores de este bot'],
    ['pt-br', 'Dos criadores deste bot'],
  ] as const) {
    const lines = more(code, URL_).text.split('\n\n')
    const all = buttons(code)
    expect(lines.length).toBe(all.length)
    expect(lines[0]).toContain('Plaintext')
    expect(lines[0]).toContain(maker)
    expect(lines[1]).toContain('Voicy')
    expect(lines[1]).toContain(maker)
    // every line says it's from the same maker, in the language or in English
    for (const line of lines) expect(line.includes(maker) || line.includes('From the makers of this bot')).toBe(true)
    expect(all.map((b) => b.url)).toEqual([
      URL_,
      ...['voicybot', 'randymbot', 'jev_antispam_bot', 'banofbot', 'todorant_bot', 'temply_bot', 'check_my_text_bot'].map(
        (bot) => `https://t.me/${bot}?start=more1-a-vdb`,
      ),
    ])
    for (const b of all) expect(b.text.length).toBeLessThanOrEqual(40)
    // Voicy is paid
    expect(`${lines.join()}${all.map((b) => b.text).join()}`).not.toMatch(/free|бесплатн|gratis|grátis/i)
    expect(t(code, 'more')).toContain('/more')
  }
})

test('/more: English for a language without texts, and for a bot without the language', () => {
  expect(more('ja', URL_)).toEqual(more('en', URL_))
  expect(more(undefined, URL_)).toEqual(more('en', URL_))
  expect(buttons('es').find((b) => b.url.includes('temply_bot'))!.text).toBe('📋 Temply: message templates')
})
