import { Database } from 'bun:sqlite'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'bun:test'
import { arm, bucket, type Config, decide, MORE, promos } from './promo'

const cfg = (over: Partial<Config['campaigns'][0]> = {}, enabled = true): Config => ({
  base: 'https://lumen.borodutch.com/go',
  bots: { videodownloadbot: { enabled, code: 'vdb' } },
  campaigns: [
    {
      id: 'xp1',
      bot: 'videodownloadbot',
      status: 'running',
      target: 'https://t.me/voicybot',
      chats: ['private'],
      cap_days: 7,
      langs: ['en', 'ru', 'pt'],
      text: { en: 'Voice to text', ru: 'Голос в текст', pt: 'Voz em texto' },
      variants: [
        { id: 'a', share: 0.1, format: 'caption' },
        { id: 'b', share: 0.1, format: 'button', text: { en: 'Btn', ru: 'Кн', pt: 'Bt' } },
      ],
      ...over,
    },
  ],
})
const never = () => undefined
// users in each arm of xp1
const users = Array.from({ length: 20_000 }, (_, i) => 1000 + i)
const inArm = (id: string | undefined) => users.find((u) => arm(cfg().campaigns[0]!, u)?.id === id)!

test('arms: fixed per user, shares hold, the rest is holdout', () => {
  expect(bucket('c', 42)).toBe(bucket('c', 42))
  expect(bucket('c', 42)).not.toBe(bucket('d', 42))
  const c = cfg().campaigns[0]!
  const n = { a: 0, b: 0, holdout: 0 }
  for (const u of users) n[(arm(c, u)?.id ?? 'holdout') as keyof typeof n]++
  expect(n.a / users.length).toBeCloseTo(0.1, 1)
  expect(n.b / users.length).toBeCloseTo(0.1, 1)
  expect(n.holdout / users.length).toBeCloseTo(0.8, 1)
})

test('decide: arms, texts, links, caps', () => {
  const a = decide(cfg(), 's', inArm('a'), 'private', 'en', never)!
  expect(a.arm).toBe('a')
  expect(a.unit).toMatch(/^[0-9a-f]{16}$/)
  expect(a.promo).toEqual({
    text: 'Voice to text',
    // a native deep link, not a redirect: Telegram opens the bot in the app
    url: 'https://t.me/voicybot?start=xp1-a-vdb',
    format: 'caption',
  })
  // pt-br reads the pt text; a button variant has its own wording
  expect(decide(cfg(), 's', inArm('b'), 'private', 'pt-br', never)!.promo).toMatchObject({
    text: 'Bt',
    format: 'button',
    url: 'https://t.me/voicybot?start=xp1-b-vdb',
  })
  // a channel invite link per variant goes as it is; a web page through /go
  const variants = [
    { id: 'a', share: 0.1, format: 'caption' as const, target: 'https://t.me/+AAA' },
    { id: 'b', share: 0.1, format: 'button' as const, target: 'https://t.me/+BBB' },
  ]
  expect(decide(cfg({ variants }), 's', inArm('b'), 'private', 'en', never)!.promo!.url).toBe('https://t.me/+BBB')
  const web = decide(cfg({ target: 'https://todorant.com' }), 's', inArm('a'), 'private', 'en', never)!
  expect(web.promo!.url).toBe(`https://lumen.borodutch.com/go/xp1/a?u=${web.unit}`)
  const h = decide(cfg(), 's', inArm(undefined), 'private', 'ru', never)!
  expect(h).toMatchObject({ arm: 'holdout' })
  expect(h.promo).toBeUndefined()
  // shown 6 days ago: capped but still in the experiment; 8 days ago: shown again
  const now = Date.now()
  const capped = decide(cfg(), 's', inArm('a'), 'private', 'en', () => now - 6 * 86400_000, now)!
  expect(capped.arm).toBe('a')
  expect(capped.promo).toBeUndefined()
  expect(decide(cfg(), 's', inArm('a'), 'private', 'en', () => now - 8 * 86400_000, now)!.promo).toBeDefined()
})

test('decide: out of every experiment when switched off or not covered', () => {
  const u = inArm('a')
  expect(decide(undefined, 's', u, 'private', 'en', never)).toBeNull()
  expect(decide(cfg(), '', u, 'private', 'en', never)).toBeNull()
  expect(decide(cfg({}, false), 's', u, 'private', 'en', never)).toBeNull()
  expect(decide(cfg({ status: 'paused' }), 's', u, 'private', 'en', never)).toBeNull()
  expect(decide(cfg({ bot: 'voicy' }), 's', u, 'private', 'en', never)).toBeNull()
  // an id that can't be a deep-link payload (the first campaign's) is skipped
  expect(decide(cfg({ id: 'vdb-voicy-1' }), 's', u, 'private', 'en', never)).toBeNull()
  expect(decide(cfg(), 's', u, 'group', 'en', never)).toBeNull()
  expect(decide(cfg(), 's', u, 'private', 'ja', never)).toBeNull()
  // no holdout left: refused
  const all = [{ id: 'a', share: 0.5, format: 'caption' as const }, { id: 'b', share: 0.5, format: 'caption' as const }]
  expect(decide(cfg({ variants: all }), 's', u, 'private', 'en', never)).toBeNull()
})

test('promos: one promo per cap even for several links, seen once a day, events reach the server', async () => {
  const got: any[] = []
  // on 127.0.0.1 and called there, as every fake in this file, so that no
  // other process's listener can take its calls (#459)
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname
      if (path === '/go/campaigns.json') return Response.json({ ...cfg(), base: 'https://elsewhere.example/go' })
      if (path === '/go/events' && req.headers.get('authorization') === 'Bearer tok') {
        got.push(...(await req.json()).events)
        return Response.json({ stored: 1 })
      }
      return new Response('no', { status: 401 })
    },
  })
  try {
    const p = promos(new Database(':memory:'), {
      PROMO_TOKEN: 'tok',
      PROMO_URL: `http://127.0.0.1:${server.port}/go/campaigns.json`,
    })
    expect(p.decide(inArm('a'), 'private', 'en')).toBeNull() // not fetched yet
    await p.refresh()
    const first = p.decide(inArm('a'), 'private', 'en')!
    const second = p.decide(inArm('a'), 'private', 'en')!
    expect(first.promo).toBeDefined()
    expect(second.promo).toBeUndefined()
    p.record(first)
    p.record(second)
    p.record(p.decide(inArm(undefined), 'private', 'en'))
    await p.flush()
    // the token goes next to PROMO_URL, not to the config's base
    expect(got.map((e) => `${e.v}:${e.k}`)).toEqual(['a:seen', 'a:shown', 'holdout:seen'])
    // blocks: one event in the user's arm per campaign that isn't stopped
    got.length = 0
    p.blocked(inArm('b'))
    p.blocked(inArm(undefined))
    await p.flush()
    expect(got.map((e) => `${e.c}:${e.v}:${e.k}`)).toEqual(['xp1:b:blocked', 'xp1:holdout:blocked'])
    expect(got[0].u).toBe(createHash('sha256').update(`tok:xp1:${inArm('b')}`).digest('hex').slice(0, 16))
    expect(promos(new Database(':memory:'), { PROMO: 'off', PROMO_TOKEN: 'tok' }).decide(inArm('a'), 'private', 'en')).toBeNull()
  } finally {
    server.stop(true)
  }
})

test('arrivals: /start from another bot\'s campaign reports start, new and use once a day for 7 days', async () => {
  const got: any[] = []
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      if (new URL(req.url).pathname === '/go/events') got.push(...(await req.json()).events)
      return Response.json({})
    },
  })
  try {
    const db = new Database(':memory:')
    const p = promos(db, { PROMO_TOKEN: 'tok', PROMO_URL: `http://127.0.0.1:${server.port}/go/campaigns.json` })
    p.arrived(42, 'bc1-a-voicy', () => true)
    p.arrived(42, 'bc1-a-voicy', () => false) // an existing chat sends it again: start only
    p.arrived(42, 'hello', () => true) // not a campaign
    p.used(42)
    p.used(42) // once a day
    p.used(7) // never arrived
    await p.flush()
    const unit = createHash('sha256').update('tok:bc1:42').digest('hex').slice(0, 16)
    expect(got.map((e) => `${e.c}:${e.v}:${e.k}`)).toEqual(['bc1:a:start', 'bc1:a:new', 'bc1:a:start', 'bc1:a:use'])
    expect(got.every((e) => e.u === unit)).toBe(true)
    db.run('UPDATE arrival SET at = 0, used = NULL')
    p.used(42) // more than 7 days later
    await p.flush()
    expect(got.length).toBe(4)
  } finally {
    server.stop(true)
  }
})

test("locks: another process's lock on the database costs a reply its promo, never a throw, and the stats go all the same", async () => {
  const got: any[] = []
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname
      if (path === '/go/campaigns.json') return Response.json(cfg())
      if (path === '/go/events') got.push(...(await req.json()).events)
      return Response.json({})
    },
  })
  const dir = mkdtempSync(join(tmpdir(), 'promo-'))
  const file = join(dir, 'bot.sqlite')
  const other = new Database(file)
  try {
    const db = new Database(file)
    const p = promos(db, { PROMO_TOKEN: 'tok', PROMO_URL: `http://127.0.0.1:${server.port}/go/campaigns.json` })
    await p.refresh()
    // bot.ts's fresh(): whether the census has the chat (a read)
    const fresh = () => !!db.query('SELECT 1 FROM arrival LIMIT 1').get()
    p.arrived(42, 'bc1-a-voicy', () => true)
    // its writes fail: the promo isn't shown (its cap would go unrecorded),
    // and the events go without their marks
    other.run('BEGIN IMMEDIATE')
    const d = p.decide(inArm('a'), 'private', 'en')!
    expect(d.promo).toBeUndefined()
    p.record(d)
    p.used(42)
    p.arrived(43, 'bc1-a-voicy', fresh)
    other.run('ROLLBACK')
    // so the next reply gets it
    expect(p.decide(inArm('a'), 'private', 'en')!.promo).toBeDefined()
    // its reads fail too: a cap that can't be read counts as just shown (the
    // reply is seen, as in the holdout), the arrival can't be read (no use)
    // and fresh() counts as not new
    other.run('BEGIN EXCLUSIVE')
    const b = p.decide(inArm('b'), 'private', 'en')!
    expect(b).toMatchObject({ arm: 'b', promo: undefined })
    p.record(b)
    p.record(p.decide(inArm(undefined), 'private', 'en'))
    p.used(42)
    p.arrived(44, 'bc1-a-voicy', fresh)
    other.run('ROLLBACK')
    // an arrival whose fresh() failed is still recorded
    p.arrived(45, 'bc1-a-voicy', () => {
      throw new Error('database is locked')
    })
    p.used(45)
    await p.flush()
    expect(got.map((e) => `${e.c}:${e.v}:${e.k}`)).toEqual([
      'bc1:a:start',
      'bc1:a:new',
      'xp1:a:seen',
      'bc1:a:use',
      'bc1:a:start',
      'bc1:a:new',
      'xp1:b:seen',
      'xp1:holdout:seen',
      'bc1:a:start',
      'bc1:a:start',
      'bc1:a:use',
    ])
  } finally {
    other.close()
    server.stop(true)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('promos: a campaigns.json decide() can\'t read means no promo, never a throw', async () => {
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => Response.json({ ...cfg(), campaigns: {} }) })
  try {
    const p = promos(new Database(':memory:'), { PROMO_TOKEN: 'tok', PROMO_URL: `http://127.0.0.1:${server.port}/go/campaigns.json` })
    await p.refresh()
    expect(p.decide(inArm('a'), 'private', 'en')).toBeNull()
  } finally {
    server.stop(true)
  }
})

test('decide: several running private campaigns split users, nobody is in two', () => {
  const base = cfg()
  const two: Config = { ...base, campaigns: [{ ...base.campaigns[0]!, id: 'xp2', target: 'https://t.me/randymbot' }, base.campaigns[0]!] }
  const seen: Record<string, number> = { xp1: 0, xp2: 0 }
  for (const u of users) {
    const d = decide(two, 's', u, 'private', 'en', never)!
    // the same person always lands in the same campaign
    expect(decide(two, 's', u, 'private', 'en', never)!.campaign).toBe(d.campaign)
    // and in the same one whatever order campaigns.json lists them in
    expect(decide({ ...two, campaigns: [...two.campaigns].reverse() }, 's', u, 'private', 'en', never)!.campaign).toBe(d.campaign)
    seen[d.campaign]!++
  }
  expect(seen.xp1! / users.length).toBeCloseTo(0.5, 1)
  expect(seen.xp2! / users.length).toBeCloseTo(0.5, 1)
  // a campaign that isn't running leaves everyone to the other
  const stopped: Config = { ...two, campaigns: [{ ...two.campaigns[0]!, status: 'stopped' }, base.campaigns[0]!] }
  expect(users.slice(0, 50).every((u) => decide(stopped, 's', u, 'private', 'en', never)!.campaign === 'xp1')).toBe(true)
})

test('more: /more reports seen and shown without a cap, links through /go once it knows the campaign, and is never a reply promo', async () => {
  const got: any[] = []
  let config = cfg()
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      if (new URL(req.url).pathname === '/go/campaigns.json') return Response.json(config)
      got.push(...(await req.json()).events)
      return Response.json({})
    },
  })
  const site = 'https://getplaintext.org/?utm_source=videodownloadbot&utm_medium=telegram&utm_campaign=more1-a&utm_content=a'
  try {
    const p = promos(new Database(':memory:'), { PROMO_TOKEN: 'tok', PROMO_URL: `http://127.0.0.1:${server.port}/go/campaigns.json` })
    await p.refresh()
    expect(p.more(42).url).toBe(site)
    // the campaign is live, and running as a reply promo would be
    const variants = [{ id: 'a', share: 0.9, format: 'button' as const }]
    config = cfg({ id: MORE, target: 'https://getplaintext.org/', variants })
    await p.refresh()
    const unit = createHash('sha256').update(`tok:${MORE}:42`).digest('hex').slice(0, 16)
    for (let i = 0; i < 2; i++) {
      const { url, decision } = p.more(42)
      expect(url).toBe(`https://lumen.borodutch.com/go/more1/a?u=${unit}`)
      p.record(decision)
    }
    for (const u of users.slice(0, 50)) {
      expect(p.decide(u, 'private', 'en')).toBeNull()
      p.blocked(u)
    }
    await p.flush()
    expect(got.map((e) => `${e.c}:${e.v}:${e.k}:${e.u}`)).toEqual(['seen', 'shown', 'shown'].map((k) => `more1:a:${k}:${unit}`))
    // a campaigns.json it can't read, no token or promos off: it still answers
    config = { ...cfg(), campaigns: {} } as any
    await p.refresh()
    expect(p.more(42).url).toBe(site)
    for (const env of [{}, { PROMO: 'off', PROMO_TOKEN: 'tok' }] as Record<string, string>[])
      expect(promos(new Database(':memory:'), env).more(42)).toEqual({ url: site, decision: null })
  } finally {
    server.stop(true)
  }
})
