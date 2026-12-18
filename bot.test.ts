import { expect, test } from 'bun:test'
import { Api, HttpError, InputFile, type Transformer } from 'grammy'
import type { Message } from 'grammy/types'
import { Database } from 'bun:sqlite'
import { createReadStream, mkdtempSync, type ReadStream, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type AddressInfo, createServer, type Socket } from 'node:net'
import type { Readable } from 'node:stream'
import {
  ALBUM,
  albumSender,
  apiFetch,
  census,
  Dead,
  answer,
  biggest,
  claims,
  deadline,
  downloadMinutes,
  drop,
  Fail,
  floodWait,
  fresh,
  isLong,
  KEEPALIVE,
  limit,
  links,
  notVideo,
  onDisk,
  outcome,
  pastTweet,
  picked,
  picks,
  posted,
  probe,
  progress,
  PROGRESS,
  requested,
  reread,
  samePick,
  saved,
  selfUpdate,
  sender,
  shown,
  sitesWord,
  sizes,
  stale,
  tellQueued,
  THUMB,
  Timeout,
  unasked,
  unfit,
  unready,
  unsend,
  unstarted,
  updateOnce,
  urls,
  videos,
  wal,
  YTDLP,
} from './bot'
import { lang, t } from './i18n'

test('urls: entities, text links, bare domains, dedupe, non-http dropped', () => {
  const text = 'look youtu.be/x and https://x.com/a/status/1 youtu.be/x ftp://a.b'
  const at = (s: string) => ({ offset: text.indexOf(s), length: s.length })
  const msg = {
    text,
    entities: [
      { type: 'url', ...at('youtu.be/x') },
      { type: 'url', ...at('https://x.com/a/status/1') },
      { type: 'url', offset: text.lastIndexOf('youtu.be/x'), length: 10 },
      { type: 'url', ...at('ftp://a.b') },
      { type: 'text_link', offset: 0, length: 4, url: 'https://vimeo.com/1' },
    ],
  } as Message
  expect(urls(msg)).toEqual([
    'https://youtu.be/x',
    'https://x.com/a/status/1',
    'https://vimeo.com/1',
  ])
})

test('urls: internal hosts dropped, numeric IPs caught after normalizing', () => {
  const links = [
    'http://127.0.0.1:8081/x.mp4',
    'http://2130706433/x.mp4',
    'http://0x7f.1/x.mp4',
    'http://[::1]/x.mp4',
    'http://videodownloadbot-api:8081/x',
    'http://videodownloadbot-api.:8081/x',
    'localhost.:3000',
    'http://127.0.0.1./x',
    'https://nas.local./x',
    'localhost:3000',
    'https://nas.local/x.mp4',
    'http://metadata.google.internal/x',
    'https://youtube.com/watch?v=1',
  ]
  const msg = {
    text: links.join(' '),
    entities: links.map((u) => ({
      type: 'text_link',
      offset: 0,
      length: 1,
      url: u,
    })),
  } as Message
  expect(urls(msg)).toEqual(['https://youtube.com/watch?v=1'])
})

test('lang: telegram codes map to the right locale', () => {
  expect(lang('pt-br')).toBe('pt-br')
  expect(lang('pt')).toBe('pt')
  expect(lang('PT-PT')).toBe('pt')
  expect(lang('zh-hans')).toBe('zh')
  expect(lang('fa')).toBe('fa')
  expect(lang('de')).toBe('en')
  expect(lang(undefined)).toBe('en')
})

// the bot, as getMe has it, with no file of its own yet
const me = { id: 7, username: 'vidbot', mine: (_: string) => false }

test('links: replied-to links only when summoned', () => {
  const reply_to_message = {
    text: 'youtu.be/a here',
    entities: [{ type: 'url', offset: 0, length: 10 }],
  } as Message
  const ask = (text: string) => ({ text, reply_to_message }) as Message
  expect(links(ask('@VidBot please'), me)).toEqual(['https://youtu.be/a'])
  expect(links(ask('nice video'), me)).toEqual([])
  expect(links(ask('@vidbotx'), me)).toEqual([])
})

const said = (text: string) => {
  const found = [...text.matchAll(/\S+\.\S+/g)].filter((m) => !m[0].startsWith('@'))
  return {
    text,
    entities: found.map((m) => ({ type: 'url', offset: m.index, length: m[0].length })),
  } as Message
}
const youtube = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
const tiktok = 'https://www.tiktok.com/@scout2015/video/6718335390845095173'
const article = 'https://github.com/yt-dlp/yt-dlp/blob/master/README.md'

test('requested: unless summoned, groups only check links with yt-dlp', async () => {
  const checked: string[][] = []
  const video = async (u: string[]) => (checked.push(u), u.slice(1))
  const msg = said('tugport.com and youtu.be/x')
  expect(await requested(msg, me, 'group', video)).toEqual(['https://youtu.be/x'])
  expect(checked).toEqual([['https://tugport.com/', 'https://youtu.be/x']])
  for (const [m, chat] of [
    [msg, 'private'],
    [said('tugport.com @VidBot'), 'supergroup'],
    [said('no links here'), 'group'],
  ] as const)
    expect(await requested(m, me, chat, video)).toEqual(links(m, me))
  expect(checked.length).toBe(1)
})

test('requested: a guest message is checked as in a group, unless it mentions the bot', async () => {
  const checked: string[][] = []
  const video = async (u: string[]) => (checked.push(u), u.slice(1))
  // Telegram calls the bot on a plain reply to one of its messages, mention
  // or not; the bot's message asks for nothing
  const reply_to_message = { ...said('youtu.be/v'), from: { id: me.id, is_bot: true, first_name: 'Vid' } } as Message
  const reply = (text: string) => ({ ...said(text), reply_to_message }) as Message
  expect(await requested(reply('source: tugport.com and youtu.be/x'), me, 'guest', video)).toEqual(['https://youtu.be/x'])
  expect(checked).toEqual([['https://tugport.com/', 'https://youtu.be/x']])
  // a mention takes any link; no link, nothing to check
  expect(await requested(reply('@VidBot tugport.com'), me, 'guest', video)).toEqual(['https://tugport.com/'])
  expect(await requested(reply('lol'), me, 'guest', video)).toEqual([])
  expect(checked.length).toBe(1)
  // without a mention, someone else's message replied to asks for nothing
  // either, as in a group
  const theirs = { ...said('look youtu.be/a'), reply_to_message: said('youtu.be/b') } as Message
  expect(await requested(theirs, me, 'guest', async (u) => u)).toEqual(['https://youtu.be/a'])
})

test("links: the bot's own messages ask for nothing, forwarded or replied to", async () => {
  // one of its videos as it went out: the title linked to the source, then
  // the mention (options() in main)
  const title = 'Never Gonna Give You Up'
  const video = (m: object) =>
    ({
      caption: `${title}\n@VidBot`,
      caption_entities: [{ type: 'text_link', offset: 0, length: title.length, url: youtube }],
      video: { file_id: 'v', file_unique_id: 'u', width: 320, height: 240, duration: 1 },
      ...m,
    }) as Message
  const bot = { ...me, is_bot: true, first_name: 'Vid' }
  const other = { id: 8, is_bot: true, first_name: 'Other', username: 'otherbot' }
  const user = { id: 5, is_bot: false, first_name: 'u' }
  const from = (sender_user: object) => ({ forward_origin: { type: 'user', date: 0, sender_user } })
  const forwarded = video(from(bot))
  const through = video({ via_bot: bot })
  // a group has its links checked with yt-dlp unless the bot is summoned:
  // its own caption's mention mustn't get them past that either
  const checked: string[][] = []
  const all = async (u: string[]) => (checked.push(u), u)
  for (const m of [forwarded, through]) {
    expect(links(m, me)).toEqual([])
    for (const chat of ['private', 'group', 'supergroup', 'guest'])
      expect(await requested(m, me, chat, all)).toEqual([])
  }
  expect(checked).toEqual([])
  // mentioning it in reply to its video, sent or forwarded, doesn't ask for
  // the video again; a link in the reply itself still counts
  const ask = (reply_to_message: Message, text = '@VidBot thanks') =>
    ({ ...said(text), reply_to_message }) as Message
  for (const r of [video({ from: bot }), forwarded, through]) {
    expect(links(ask(r), me)).toEqual([])
    expect(await requested(ask(r), me, 'guest', all)).toEqual([])
    expect(links(ask(r, '@VidBot youtu.be/a'), me)).toEqual(['https://youtu.be/a'])
  }
  // the same video forwarded from anyone else, or sent through another bot,
  // is a link like any other, replied to as well
  for (const m of [video(from(user)), video(from(other)), video({ via_bot: other })]) {
    expect(links(m, me)).toEqual([youtube])
    expect(links(ask(m), me)).toEqual([youtube])
  }
  expect(links(ask(video({ from: user })), me)).toEqual([youtube])
})

test('links: a copy of a file the bot has sent asks for nothing, as the message or the one replied to', async () => {
  // its video copied (forwarded with the sender hidden, or by a client or
  // another bot): the caption it went out with, and nothing else of the
  // bot's but the file, as a video, an animation, an audio or a document
  const title = 'Never Gonna Give You Up'
  const file = (file_unique_id: string) => ({ file_id: 'f', file_unique_id, width: 320, height: 240, duration: 1 })
  const copy = (media: object) =>
    ({
      from: { id: 5, is_bot: false, first_name: 'u' },
      caption: `${title}\n@VidBot`,
      caption_entities: [{ type: 'text_link', offset: 0, length: title.length, url: youtube }],
      ...media,
    }) as Message
  // the bot, having sent the file "sent"
  const bot = { ...me, mine: (f: string) => f === 'sent' }
  // a copy forwarded on keeps the file whatever its origin: a channel's post
  // that hid the sender, forwarded or sent on into the channel's discussion
  // group, a copy forwarded by another user (shown or hidden), or a group's
  // post made as an anonymous admin
  const channel = { type: 'channel', date: 0, chat: { id: -1001, type: 'channel', title: 'c' }, message_id: 3 }
  const origins = [
    { forward_origin: channel },
    { forward_origin: channel, is_automatic_forward: true },
    { forward_origin: { type: 'user', date: 0, sender_user: { id: 6, is_bot: false, first_name: 'w' } } },
    { forward_origin: { type: 'hidden_user', date: 0, sender_user_name: 'w' } },
    { forward_origin: { type: 'chat', date: 0, sender_chat: { id: -100, type: 'supergroup', title: 'g' } } },
  ]
  const copies = [
    ...['video', 'animation', 'audio', 'document'].map((kind) => copy({ [kind]: file('sent') })),
    ...origins.map((origin) => copy({ video: file('sent'), ...origin })),
  ]
  const checked: string[][] = []
  const all = async (u: string[]) => (checked.push(u), u)
  for (const m of copies) {
    expect(links(m, bot)).toEqual([])
    for (const chat of ['private', 'group', 'supergroup', 'guest'])
      expect(await requested(m, bot, chat, all)).toEqual([])
  }
  expect(checked).toEqual([])
  // mentioning it in reply to a copy doesn't ask for the video again; a link
  // in the reply itself still counts
  const ask = (reply_to_message: Message, text = '@VidBot thanks') =>
    ({ ...said(text), reply_to_message }) as Message
  for (const r of copies) {
    expect(links(ask(r), bot)).toEqual([])
    expect(await requested(ask(r), bot, 'guest', all)).toEqual([])
    expect(links(ask(r, '@VidBot youtu.be/a'), bot)).toEqual(['https://youtu.be/a'])
  }
  // the same message with a file the bot hasn't sent is a request like any
  // other, forwarded from anywhere and replied to as well, and so is a
  // user's own upload with a link in its caption, checked with yt-dlp in a
  // group as before
  for (const theirs of [copy({ video: file('theirs') }), ...origins.map((o) => copy({ video: file('theirs'), ...o }))]) {
    expect(links(theirs, bot)).toEqual([youtube])
    expect(links(ask(theirs), bot)).toEqual([youtube])
  }
  expect(links(copies[0]!, me)).toEqual([youtube])
  const { text, entities } = said('look youtu.be/x')
  const upload = { caption: text, caption_entities: entities, video: file('theirs') } as Message
  expect(await requested(upload, bot, 'private', all)).toEqual(['https://youtu.be/x'])
  expect(await requested(upload, bot, 'group', all)).toEqual(['https://youtu.be/x'])
  expect(checked).toEqual([['https://youtu.be/x']])
})

// yt-dlp's last stderr line (and the link's extractors, which only matter
// for untagged errors) for pages that have no video, mostly seen live...
const crash = "ERROR: a: An extractor error has occurred. (caused by KeyError('initialData')); please report this issue"
// (what yt-dlp adds to an error when a site wants a login)
const login =
  '. Use --cookies-from-browser or --cookies for the authentication. See  https://github.com/yt-dlp/yt-dlp/wiki/FAQ#how-do-i-pass-cookies-to-yt-dlp  for how to manually pass cookies'
const empty: [string, string[]?][] = [
  // Reddit walls off every post without a logged-in account (as live, #860),
  // a quarantined or private subreddit's from an account that may not see
  // it, all of them from an address it blocks, and others its API refuses
  // with a 403's reason
  ['ERROR: [Reddit] 1y3jzys: Account authentication is required' + login],
  ['ERROR: [Reddit] 1y3jzys: Quarantined subreddit; an account that has opted in is required' + login],
  ['ERROR: [Reddit] 1y3jzys: Private subreddit; an account that has been approved is required' + login],
  ['ERROR: [Reddit] 1y3jzys: Your IP address is unable to access the Reddit API'],
  [
    'ERROR: [Reddit] 1y3jzys: HTTP Error 403 Forbidden; reason given: banned; please report this issue on  https://github.com/yt-dlp/yt-dlp/issues?q= , filling out the appropriate issue template. Confirm you are on the latest version using  yt-dlp -U',
  ],
  ['ERROR: [generic] Unable to download webpage: <urlopen error [Errno -2] Name or service not known>'],
  ['ERROR: Unsupported URL: https://tugport.com/'],
  ['ERROR: [NYTimesArticle] a: Unable to extract any media blocks from webpage'],
  [crash, ['NYTimesArticle']],
  ['ERROR: [NYTimesArticle] a: Unable to download webpage: HTTP Error 403: Forbidden'],
  ['ERROR: [CNN] 2023/04/14/a: Unable to download webpage: HTTP Error 403: Forbidden'],
  ['ERROR: [Spiegel] 042c: Unable to extract media id; please report this issue'],
  ['ERROR: [VoxMedia] foo: Unable to find provider video id'],
  ['ERROR: [cbsnews] a: No video content was found'],
  ['ERROR: [washingtonpost:article] a: Unable to download webpage: HTTP Error 404: Not Found'],
]
// ...and for videos that failed
const broken: [string, string[]?][] = [
  ['ERROR: [youtube] dQw4w9WgXcQ: Video unavailable. This video is private'],
  ["ERROR: [youtube] dQw4w9WgXcQ: Sign in to confirm you're not a bot"],
  ['ERROR: [TikTok] 671: Requested format is not available'],
  ['ERROR: [TikTok] 671: Unable to extract universal data for rehydration'],
  ['ERROR: [TikTok] 671: Unable to download webpage: HTTP Error 403: Forbidden'],
  ['ERROR: [Instagram] C1: Unable to download webpage: HTTP Error 429: Too Many Requests'],
  // a video site's login wall (as live), and a Reddit video not ready yet
  ['ERROR: [TikTok] 671: This post may not be comfortable for some audiences. Log in for access' + login],
  [
    'ERROR: [Instagram] C1: The webpage request was redirected to the login page. You have exceeded the rate-limit for accessing posts anonymously' +
      login,
  ],
  ['ERROR: [facebook] 1: This video is age-restricted and requires authentication' + login],
  ['ERROR: [Reddit] 1y3jzys: This video is processing'],
  ['ERROR: [cbsnews:livevideo] a: Unable to download webpage: HTTP Error 403: Forbidden'],
  [crash, ['youtube']],
  [crash, ['FoxNewsVideo']],
  [crash, ['NYTimesArticle', 'youtube']],
  [crash],
]

test('notVideo: no-media pages vs failed videos', () => {
  for (const [why, ies] of empty) expect(notVideo(why, ies)).toBe(true)
  for (const [why, ies] of broken) expect(notVideo(why, ies)).toBe(false)
})

// yt-dlp's last line for a -J that failed, as yt-dlp 2026.08 prints it (from
// runs and from its extractors' code): the site's own word that its page has
// nothing for the link now...
const nothing: [string, string[]?][] = [
  ['ERROR: [Instagram] C1: Unable to download webpage: HTTP Error 404: Not Found (caused by <HTTPError 404: Not Found>)'],
  ['ERROR: [Instagram] C1: Unable to download webpage: HTTP Error 429: Too Many Requests (caused by <HTTPError 429: Too Many Requests>)'],
  [
    'ERROR: [Instagram] C1: The webpage request was redirected to the login page. You have exceeded the rate-limit for accessing posts anonymously. Use --cookies-from-browser or --cookies for the authentication. See  https://github.com/yt-dlp/yt-dlp/wiki/FAQ#how-do-i-pass-cookies-to-yt-dlp  for how to manually pass cookies',
  ],
  ['ERROR: [youtube] dQw4w9WgXcQ: Video unavailable'],
  [
    "ERROR: [youtube] dQw4w9WgXcQ: Sign in to confirm you're not a bot. Use --cookies-from-browser or --cookies for the authentication. See  https://github.com/yt-dlp/yt-dlp/wiki/FAQ#how-do-i-pass-cookies-to-yt-dlp  for how to manually pass cookies. Also see  https://github.com/yt-dlp/yt-dlp/wiki/Extractors#exporting-youtube-cookies  for tips on effectively exporting YouTube cookies",
  ],
  ['ERROR: Unsupported URL: https://tugport.com/'],
  ['ERROR: [generic] clip: Unable to download webpage: HTTP Error 404: Not Found (caused by <HTTPError 404: Not Found>)'],
]
// ...and one that says nothing about the page. yt-dlp asks to have every
// transport error reported but a plain TransportError (it counts only that
// one and HTTPError expected): the proxy's, TLS's and a page cut short's
// lines are here as it prints them, and without that ask, as an extractor
// that raises them expected would print them, so each is caught by its own
// clause of sitesWord()
const report =
  '; please report this issue on  https://github.com/yt-dlp/yt-dlp/issues?q= , filling out the appropriate issue template. Confirm you are on the latest version using  yt-dlp -U'
const transport = [
  `ERROR: [youtube] dQw4w9WgXcQ: Unable to download API page: ('Unable to connect to proxy', OSError('Tunnel connection failed: 403 Forbidden')) (caused by ProxyError("('Unable to connect to proxy', OSError('Tunnel connection failed: 403 Forbidden'))"))`,
  "ERROR: [Instagram] C1: Unable to download webpage: [SSL: UNEXPECTED_EOF_WHILE_READING] EOF occurred in violation of protocol (_ssl.c:1010) (caused by SSLError('[SSL: UNEXPECTED_EOF_WHILE_READING] EOF occurred in violation of protocol (_ssl.c:1010)'))",
  "ERROR: [generic] clip: Unable to download webpage: [SSL: CERTIFICATE_VERIFY_FAILED] certificate verify failed: self-signed certificate (_ssl.c:1082) (caused by CertificateVerifyError('[SSL: CERTIFICATE_VERIFY_FAILED] certificate verify failed: self-signed certificate (_ssl.c:1082)'))",
  'ERROR: [Instagram] C1: C1: Error reading response: 1024 bytes read, 2048 more expected (caused by <IncompleteRead: 1024 bytes read, 2048 more expected>)',
]
const unclear: [string, string[]?][] = [
  [
    `ERROR: [generic] clip: Unable to download webpage: (<HTTPConnection(host='10.255.255.1', port=80) at 0x10a249fd0>, 'Connection to 10.255.255.1 timed out. (connect timeout=1.0)') (caused by TransportError("(<HTTPConnection(host='10.255.255.1', port=80) at 0x10a249fd0>, 'Connection to 10.255.255.1 timed out. (connect timeout=1.0)')"))`,
  ],
  ['ERROR: [youtube] dQw4w9WgXcQ: Unable to download webpage: HTTP Error 503: Service Unavailable (caused by <HTTPError 503: Service Unavailable>)'],
  ['ERROR: [generic] clip: Unable to download webpage: HTTP Error 502: Bad Gateway (caused by <HTTPError 502: Bad Gateway>)'],
  ...transport.flatMap((why): [string][] => [[why + report], [why]]),
  // a bug in yt-dlp
  ['ERROR: [youtube] dQw4w9WgXcQ: Unable to extract yt initial data' + report],
  [crash, ['NYTimesArticle']],
  // the disk, a geo block's tip, the time limit
  ['ERROR: [Errno 28] No space left on device'],
  ['You might want to use a VPN or a proxy server (with --proxy) to workaround.'],
  ['yt-dlp timed out after 5 min'],
]

test("sitesWord: the site's own word that the page has nothing vs a failure that says nothing about it", () => {
  for (const [why, ies] of nothing) expect([why, sitesWord(why, ies)]).toEqual([why, true])
  for (const [why, ies] of unclear) expect([why, sitesWord(why, ies)]).toEqual([why, false])
})

const key = (f: () => unknown) => {
  try {
    f()
  } catch (e) {
    return e instanceof Fail ? e.key : e
  }
  return 'no throw'
}

test('picked: nothing, empty and YouTube playlists are not a video', () => {
  expect(key(() => picked(null))).toBeNull()
  expect(key(() => picked({ _type: 'playlist', extractor_key: 'BBC', entries: [] }))).toBeNull()
  expect(key(() => picked({ _type: 'playlist', extractor_key: 'CNN' }))).toBeNull()
  expect(key(() => picked({ _type: 'playlist', extractor_key: 'YoutubeTab', entries: [{ id: 'a' }] }))).toBeNull()
  expect(picked({ _type: 'playlist', extractor_key: 'BBC', entries: [{ id: 'a' }] })).toEqual({ id: 'a' })
  expect(picked({ id: 'v', extractor_key: 'Youtube' })).toEqual({ id: 'v', extractor_key: 'Youtube' })
})

test("picks: a video alone, a post's videos each once and ALBUM at most, a Pinterest board's first one, null for a playlist of links; nothing, an empty or YouTube playlist is no video", () => {
  const video = { id: 'v', extractor_key: 'Youtube' }
  expect(picks(video)).toEqual([video])
  expect(key(() => picks(null))).toBeNull()
  expect(key(() => picks({ _type: 'playlist', extractor_key: 'BBC', entries: [] }))).toBeNull()
  expect(key(() => picks({ _type: 'playlist', extractor_key: 'YoutubeTab', entries: [video] }))).toBeNull()
  // a picture in a post is null in it: yt-dlp can't read it as a video
  const item = (id: string) => ({ id, extractor_key: 'Instagram' })
  expect(key(() => picks({ _type: 'playlist', extractor_key: 'Instagram', entries: [null, null] }))).toBeNull()
  expect(picks({ _type: 'playlist', extractor_key: 'Instagram', entries: [item('a'), null, item('b'), item('a')] })).toEqual([
    item('a'),
    item('b'),
  ])
  const many = Array.from({ length: ALBUM + 2 }, (_, i) => item(`i${i}`))
  expect(picks({ _type: 'playlist', extractor_key: 'Generic', entries: many })).toEqual(many.slice(0, ALBUM))
  // links, which --flat-playlist leaves unread, or a playlist in it
  const link = { _type: 'url', ie_key: 'TikTok', url: 'https://www.tiktok.com/@a/video/1' }
  expect(picks({ _type: 'playlist', extractor_key: 'TikTokUser', entries: [link] })).toBeNull()
  expect(picks({ _type: 'playlist', extractor_key: 'Generic', entries: [item('a'), link] })).toBeNull()
  expect(picks({ _type: 'playlist', extractor_key: 'Generic', entries: [{ _type: 'playlist', id: 'p', entries: [] }] })).toBeNull()
  // a board, whose pins yt-dlp reads whole: a list, not a post, whose first
  // video goes alone (a picture yt-dlp couldn't read isn't one)
  const pin = (id: string) => ({ id, extractor_key: 'Pinterest' })
  expect(picks({ _type: 'playlist', extractor_key: 'PinterestCollection', entries: [pin('a'), pin('b')] })).toEqual([pin('a')])
  expect(picks({ _type: 'playlist', extractor_key: 'PinterestCollection', entries: [null, pin('b')] })).toEqual([pin('b')])
  // a multi_video (one video in parts) sends its first part, as before, and
  // one whose parts --flat-playlist left links is read as before
  const part = (id: string) => ({ id, extractor_key: 'BiliBili' })
  expect(picks({ _type: 'multi_video', extractor_key: 'BiliBili', entries: [part('p1'), part('p2')] })).toEqual([part('p1')])
  expect(picks({ _type: 'multi_video', extractor_key: 'Generic', entries: [link] })).toBeNull()
})

test('posted: what a failed -J printed is a post with a video in it, not one without, a video or nothing', () => {
  const post = (entries: unknown[]) => JSON.stringify({ _type: 'playlist', extractor_key: 'Instagram', entries })
  expect(posted(post([null, { id: 'a' }]))).toBe(true)
  expect(posted(post([null, null]))).toBe(false)
  // a multi_video (one video in parts) whose later part failed: main read
  // only its first
  expect(posted(JSON.stringify({ _type: 'multi_video', extractor_key: 'AfreecaTV', entries: [{ id: 'm1' }, null] }))).toBe(true)
  expect(posted(post([{ _type: 'url', url: 'https://x.example/1' }]))).toBe(false)
  expect(posted(JSON.stringify({ id: 'v' }))).toBe(false)
  for (const out of ['null', '', undefined, '{"_type": "playlist", "entries": ['])
    expect(posted(out)).toBe(false)
})

test("unfit: a stream that can't be downloaded yet, or a video yt-dlp says is too big, can't be sent", () => {
  expect(unfit({ live_status: 'is_live' })?.key).toBe('live')
  expect(unfit({ live_status: 'is_upcoming' })?.key).toBe('upcoming')
  expect(unfit({ filesize: 3000 * 2 ** 20 })?.key).toBe('tooBig')
  expect(unfit({ requested_formats: [{ filesize: 1500 * 2 ** 20 }, { filesize_approx: 1500 * 2 ** 20 }] })?.key).toBe('tooBig')
  expect(unfit({ filesize: 1000, live_status: 'was_live' })).toBeUndefined()
  expect(unfit({})).toBeUndefined()
})

test('unstarted: streams that have not begun vs other failures', () => {
  for (const why of [
    'ERROR: [youtube] dQw4w9WgXcQ: This live event will begin in 5 hours.',
    'ERROR: [youtube] dQw4w9WgXcQ: This live event will begin in a few moments.',
    'ERROR: [youtube] dQw4w9WgXcQ: Premieres in 3 hours',
    'ERROR: [youtube] dQw4w9WgXcQ: Premiere will begin shortly',
    'ERROR: [youtube] dQw4w9WgXcQ: Premieres 11/3/26, 7:00 PM',
    'ERROR: [rokfin] a: Stream is offline; scheduled for 2026-11-03T19:00:00',
    'ERROR: [youtube] dQw4w9WgXcQ: This live event will begin on November 3, 2026',
    'ERROR: [Rumble] a: This livestream has not yet started',
    'ERROR: [VK] a: Livestream has not yet started',
    'ERROR: [NRKTV] a: Live event has not yet started',
    'ERROR: [twitter:broadcast] a: This live broadcast has not yet started',
    'ERROR: [twitter:spaces] a: Twitter Space not started yet',
    'ERROR: [Bilibili] a: This event will start at 1700000000',
    'ERROR: [NFHSNetwork] a: This live event is scheduled for 2026-11-03',
  ])
    expect(unstarted(why)).toBe('upcoming')
  for (const [why] of [...empty, ...broken]) expect(unstarted(why)).toBeNull()
  expect(unstarted('ERROR: [twitch:stream] foo: The channel is not currently live')).toBeNull()
})

test('unready: live and upcoming streams, not ended ones or videos', () => {
  expect(unready({ is_live: true })).toBe('live')
  expect(unready({ is_live: false, live_status: 'is_live' })).toBe('live')
  expect(unready({ is_live: false, live_status: 'is_upcoming' })).toBe('upcoming')
  expect(unready({ is_live: false, live_status: 'post_live' })).toBeNull()
  expect(unready({ is_live: false, live_status: 'was_live' })).toBeNull()
  expect(unready({ live_status: 'not_live' })).toBeNull()
  expect(unready({ id: 'v' })).toBeNull()
})

test('answer: groups only hear about real failures unless they asked', () => {
  // what job() throws for a no-video page in a group stays unanswered...
  for (const [why, ies] of empty)
    expect(answer(notVideo(why, ies) ? null : 'failed', 'group', false)).toBeNull()
  expect(answer(key(() => picked(null)) as null, 'supergroup', false)).toBeNull()
  // ...but private chats and summons hear it
  expect(answer(null, 'private', false)).toBe('failed')
  expect(answer(null, 'group', true)).toBe('failed')
  // a recognized video that failed is reported everywhere
  for (const [why, ies] of broken)
    expect(answer(notVideo(why, ies) ? null : 'failed', 'group', false)).toBe('failed')
  expect(answer('tooBig', 'supergroup', false)).toBe('tooBig')
  // and so is a stream that can't be downloaded yet
  expect(answer(unready({ is_live: true }), 'group', false)).toBe('live')
  expect(answer(unstarted('ERROR: [youtube] a: Premieres in 3 hours'), 'group', false)).toBe('upcoming')
  // a tweet without a video gets no answer, not even when asked
  const tweet = 'ERROR: [twitter] 2115252259521233154: No video could be found in this tweet'
  expect(answer(notVideo(tweet) ? null : 'failed', 'private', true, tweet)).toBeNull()
})

test("unasked: a guest message that doesn't mention the bot, not answered yet, hears what a group would", () => {
  // nothing about a page without a video (in any chat, a private one too:
  // the guest message's own) or a tweet without one
  for (const [why, ies] of empty) expect(unasked(notVideo(why, ies) ? null : 'failed', why)).toBeNull()
  expect(unasked(key(() => picked(null)) as null)).toBeNull()
  const tweet = 'ERROR: [twitter] 2115252259521233154: No video could be found in this tweet'
  expect(unasked(notVideo(tweet) ? null : 'failed', tweet)).toBeNull()
  // nor that a restart dropped its link, which may not be a video's
  expect(unasked('restarting')).toBeNull()
  // a video that failed, or one that can't go out, it hears about
  for (const [why, ies] of broken) expect(unasked(notVideo(why, ies) ? null : 'failed', why)).toBe('failed')
  expect(unasked('tooBig')).toBe('tooBig')
  expect(unasked(unready({ is_live: true }))).toBe('live')
})

test("pastTweet: a tweet's -J that failed in the extractor of the link the tweet handed yt-dlp on to isn't a video's failure", async () => {
  // #1666: a text tweet's first link, a Google Drive folder, crashed in
  // Drive's extractor, with no tag; the -v run names that extractor
  const crash = "ERROR: expected string or bytes-like object, got 'bool'"
  const drive = [
    '[twitter] Extracting URL: https://x.com/a/status/1',
    '[twitter] 1: Downloading GraphQL JSON',
    '[GoogleDrive:Folder] Extracting URL: https://drive.google.com/drive/folders/f',
    crash,
  ].join('\n')
  const runs: string[] = []
  const verbose = (err: string) => async () => (runs.push(err), err)
  expect(await pastTweet(crash, ['twitter'], verbose(drive))).toBe(true)
  // and so did another extractor's own error, which needs no -v run
  expect(await pastTweet('ERROR: [twitch:stream] someone: The channel is not currently live', ['twitter'], verbose(''))).toBe(true)
  expect(runs).toEqual([drive])
  // the tweet itself crashing, or X's own extractors failing, stays a failure
  const tweetCrash = ['[twitter] Extracting URL: https://x.com/a/status/1', crash].join('\n')
  expect(await pastTweet(crash, ['twitter'], verbose(tweetCrash))).toBe(false)
  const broadcast = '[twitter:broadcast] Extracting URL: https://x.com/i/broadcasts/1'
  expect(await pastTweet(crash, ['twitter'], verbose(`${tweetCrash}\n${broadcast}\n${crash}`))).toBe(false)
  expect(await pastTweet('ERROR: [twitter] 1: Unable to download JSON metadata', ['twitter'], verbose(drive))).toBe(false)
  expect(await pastTweet('ERROR: [twitter:broadcast] 1: This broadcast is no longer available', ['twitter:broadcast'], verbose(drive))).toBe(false)
  // a disk error has no extractor's tag either, and needs no -v run
  runs.length = 0
  expect(await pastTweet('ERROR: [Errno 28] No space left on device', ['twitter'], verbose(drive))).toBe(false)
  expect(runs).toEqual([])
  // nor is another site's link a tweet, whatever the run went through
  runs.length = 0
  expect(await pastTweet(crash, ['youtube'], verbose(drive))).toBe(false)
  expect(await pastTweet('ERROR: [GoogleDrive] 1: unable to extract', [], verbose(drive))).toBe(false)
  expect(runs).toEqual([])
  // a t.co link only forwards to another site: its failure is that site's
  expect(await pastTweet('ERROR: [youtube] x: Video unavailable', ['twitter:shortener'], verbose(drive))).toBe(false)
  expect(runs).toEqual([])
  // it isn't a video, so a group hears nothing unless it asks the bot, while
  // the crash alone is a failure every chat hears about
  const key = async (why: string) => ((await pastTweet(why, ['twitter'], verbose(drive))) ? null : 'failed')
  expect(answer(await key(crash), 'group', false, crash)).toBeNull()
  expect(unasked(await key(crash), crash)).toBeNull()
  expect(answer(await key(crash), 'private', false, crash)).toBe('failed')
  expect(answer(await key(crash), 'group', true, crash)).toBe('failed')
  expect(answer(notVideo(crash, ['twitter']) ? null : 'failed', 'group', false, crash)).toBe('failed')
})

test("deadline: without GUEST_GATES it's a timer, at once when the time is up already, and never fires once called off", async () => {
  // (bot.e2e.test.ts sets GUEST_GATES, so this is where the timer is tested)
  const fired: string[] = []
  const at = Date.now()
  let soon = 0
  deadline('q1', -1000, () => fired.push('up'))
  deadline('q2', 50, () => {
    soon = Date.now() - at
    fired.push('soon')
  })
  // called off: a guest reply whose job ended before its time was up
  const off = deadline('q3', 50, () => fired.push('off'))
  off()
  for (let i = 0; i < 300 && fired.length < 2; i++) await Bun.sleep(10)
  // well past the time of the one called off
  await Bun.sleep(150)
  expect(fired).toEqual(['up', 'soon'])
  expect(soon).toBeGreaterThanOrEqual(45)
})

test('urls: a t.me/s/ channel preview link becomes the post itself', () => {
  const list = ['https://t.me/s/telegram/459', 't.me/s/telegram', 'https://telegram.me/s/durov/1?single']
  const msg = {
    text: list.join(' '),
    entities: list.map((u) => ({ type: 'text_link', offset: 0, length: 1, url: u })),
  } as Message
  expect(urls(msg)).toEqual([
    'https://t.me/telegram/459',
    'https://t.me/s/telegram',
    'https://telegram.me/durov/1?single',
  ])
})

test('i18n: every language has every key', () => {
  for (const code of ['en', 'ru', 'es', 'pt-br', 'pt', 'ja', 'zh', 'ar', 'fa'] as const) {
    expect(lang(code)).toBe(code)
    for (const k of ['failed', 'live', 'upcoming', 'queued', 'restarting'] as const) expect(t(code, k)).toBeTruthy()
  }
  expect(t('de', 'live')).toBe(t('en', 'live'))
  expect(t('ru', 'upcoming')).not.toBe(t('en', 'upcoming'))
})

// CI installs yt-dlp; elsewhere this only runs where it is
test.skipIf(!Bun.which('yt-dlp') && !process.env.CI)(
  'requested: plain sites stay quiet in groups, video sites and summons do not',
  async () => {
    const group = (text: string) => requested(said(text), me, 'group')
    expect(await group('tugport.com запущу скоро')).toEqual([])
    expect(await group(`read ${article}`)).toEqual([])
    expect(await group(`${youtube} lol ${tiktok} tugport.com`)).toEqual([youtube, tiktok])
    // news extractors claim articles: these get a yt-dlp run, and picked(),
    // notVideo() and answer() keep a page without media quiet
    const bbc = 'https://www.bbc.com/news/articles/c123'
    expect(await group(`see ${bbc}`)).toEqual([bbc])
    // what an untagged crash is judged by, and the name that tags Reddit's
    // errors, a post it walls off among them: one in a group gets a yt-dlp
    // run, and notVideo() keeps that wall quiet
    const nyt = 'https://www.nytimes.com/2024/01/01/world/a.html'
    const reddit = 'https://www.reddit.com/r/FitGirlRepack/comments/1y3jzys/the_executable_is_out_early/'
    const by = await claims([nyt, youtube, 'https://tugport.com/', reddit])
    expect([...by]).toEqual([[nyt, ['NYTimesArticle']], [reddit, ['Reddit']], [youtube, ['youtube']]])
    expect(notVideo(crash, by.get(nyt))).toBe(true)
    expect(notVideo(crash, by.get(youtube))).toBe(false)
    const spotify = 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC'
    expect(await videos([tiktok, 'https://tugport.com/', spotify, youtube])).toEqual([tiktok, youtube])
    // the Instagram app's share links redirect to the post (#1466)
    const shares = [
      'https://www.instagram.com/share/BAabc123',
      'https://instagram.com/share/reel/BAx-1_y/?igsh=a',
      'https://www.instagram.com/share/p/BAz9',
    ]
    expect(await group(`${shares[0]} tugport.com ${shares[1]} ${shares[2]}`)).toEqual(shares)
    expect((await claims(shares)).get(shares[1])).toEqual(['Instagram'])
    expect(await group('@VidBot tugport.com')).toEqual(['https://tugport.com/'])
    expect(
      await requested(said(`tugport.com ${article}`), me, 'private'),
    ).toEqual(['https://tugport.com/', article])
  },
  30_000,
)

test('census: chats and users counted once, by first-seen day', () => {
  const c = census(new Database(':memory:'))
  c.seen(-100, 1)
  c.seen(-100, 2)
  c.seen(1, 1)
  c.seen(undefined, 3)
  const s = c.stats()
  const today = new Date().toISOString().slice(0, 10)
  expect([s.chatCount, s.userCount]).toEqual([2, 3])
  expect(s.chatDaily).toEqual([{ date: today, count: 2 }])
  expect(s.userDaily).toEqual([{ date: today, count: 3 }])
})

test('census: audience by chat type and recency, blocked private chats unreachable', () => {
  const db = new Database(':memory:')
  // a database from before the audience columns
  db.run('CREATE TABLE chats (id INTEGER PRIMARY KEY, created INTEGER NOT NULL)')
  db.run('INSERT INTO chats VALUES (5, unixepoch() - 100 * 86400), (-1001234567890, unixepoch() - 400 * 86400)')
  const c = census(db)
  c.seen(1, 1, 'private')
  c.seen(2, 2, 'private')
  c.member(2, 'kicked')
  c.seen(-42, 3, 'group')
  const a = c.stats().audience
  expect(a.private).toEqual({ ever: 3, unreachable: 1, d7: 1, d30: 1, d90: 1, d180: 2 })
  expect(a.group).toEqual({ ever: 1, unreachable: 0, d7: 1, d30: 1, d90: 1, d180: 1 })
  expect(a.supergroup_or_channel).toEqual({ ever: 1, unreachable: 0, d7: 0, d30: 0, d90: 0, d180: 0 })
  c.member(2, 'member') // unblocked
  c.seen(2, 2, 'private')
  expect(c.stats().audience.private.unreachable).toBe(0)
})

test("wal: bot.sqlite goes into WAL with synchronous NORMAL, at once or not at all: while another connection's lock keeps it in rollback mode it stays as it was, synchronous and busy_timeout too", () => {
  const dir = mkdtempSync(join(tmpdir(), 'wal-'))
  const file = join(dir, 'bot.sqlite')
  const db = new Database(file)
  // a deploy's old container, in rollback mode
  const old = new Database(file)
  try {
    db.run('CREATE TABLE t (x)')
    // FULL, as on Linux in either mode (macOS's SQLite has WAL default to
    // NORMAL): a WAL without NORMAL shows
    db.run('PRAGMA synchronous = FULL')
    // a wait for the lock would show (the bot's start waits up to 10 s)
    db.run('PRAGMA busy_timeout = 10000')
    const mode = () => [
      db.query('PRAGMA journal_mode').get(),
      db.query('PRAGMA synchronous').get(),
      db.query('PRAGMA busy_timeout').get(),
    ]
    const before = [{ journal_mode: 'delete' }, { synchronous: 2 }, { timeout: 10000 }]
    // its write lock, then its read lock: the switch fails at once on either,
    // and NORMAL isn't set in rollback mode (a wait would show on the read
    // lock: the commit that switches waits for readers, while SQLite fails
    // the write lock at once anyway)
    for (const lock of ['BEGIN IMMEDIATE', 'BEGIN']) {
      old.run(lock)
      old.query('SELECT count(*) FROM t').get()
      const at = performance.now()
      expect(wal(db)).toBeUndefined()
      expect(performance.now() - at).toBeLessThan(2000)
      expect(mode()).toEqual(before)
      old.run('ROLLBACK')
    }
    expect(wal(db)).toBe('wal')
    expect(mode()).toEqual([{ journal_mode: 'wal' }, { synchronous: 1 }, { timeout: 10000 }])
    // the old one follows, its writes go in, and it reads the bot's
    old.run('INSERT INTO t VALUES (1)')
    db.run('INSERT INTO t VALUES (2)')
    expect(old.query('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' })
    expect(old.query('SELECT x FROM t ORDER BY x').values()).toEqual([[1], [2]])
    // and again, it's in already
    expect(wal(db)).toBe('wal')
    // a mode the switch answers with instead, without a throw, is the
    // file's last word (not retried), and keeps its synchronous
    const memory = new Database(':memory:')
    memory.run('PRAGMA synchronous = FULL')
    expect(wal(memory)).toBe('memory')
    expect(memory.query('PRAGMA synchronous').get()).toEqual({ synchronous: 2 })
    memory.close()
    // and a failure that isn't another process's lock isn't retried either
    const other = join(dir, 'other.sqlite')
    new Database(other).close()
    const readonly = new Database(other, { readonly: true })
    expect(wal(readonly)).toBe('error')
    readonly.close()
  } finally {
    old.close()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
}, 30_000)

// Jobs that run until the test ends them: started = the order they got a turn
function jobs() {
  const started: string[] = []
  const end = new Map<string, () => void>()
  const job = (name: string) => () =>
    new Promise<void>((done) => {
      started.push(name)
      end.set(name, done)
    })
  // ends a job and lets the next ones start
  const finish = async (name: string) => {
    end.get(name)!()
    await Bun.sleep(0)
  }
  return { started, job, finish }
}

test("limit: at most max at once, one user's at most max - 1, and of two users with as many running, the one with fewer in line goes first", async () => {
  const run = limit(3)
  const { started, job, finish } = jobs()
  const all = [
    run.run(job('a1'), 'a'),
    run.run(job('a2'), 'a'),
    run.run(job('a3'), 'a'),
    run.run(job('a4'), 'a'),
    run.run(job('b1'), 'b'),
    run.run(job('b2'), 'b'),
  ]
  await Bun.sleep(0)
  // a's burst came first (plain FIFO would run all of it before b), but it
  // leaves b a turn
  expect(started).toEqual(['a1', 'a2', 'b1'])
  expect([run.busy(), run.waiting()]).toEqual([true, 3])
  // a and b have one running each: b's goes, as b has fewer in line...
  await finish('a1')
  expect(started).toEqual(['a1', 'a2', 'b1', 'b2'])
  // ...and then a's, the only ones left
  await finish('b1')
  expect(started).toEqual(['a1', 'a2', 'b1', 'b2', 'a3'])
  await finish('b2')
  expect(started).toEqual(['a1', 'a2', 'b1', 'b2', 'a3'])
  // a turn is free, but not for a, which has its two
  expect([run.busy(), run.busy(false, 'a'), run.busy(false, 'c'), run.waiting()]).toEqual([false, true, false, 1])
  await finish('a2')
  expect(started).toEqual(['a1', 'a2', 'b1', 'b2', 'a3', 'a4'])
  await finish('a3')
  await finish('a4')
  expect(run.busy()).toBe(false)
  await Promise.all(all)
  // a turn ended twice frees one slot, not two
  const done = await run.take()
  await run.take()
  done()
  done()
  expect(run.busy()).toBe(false)
  await run.take()
  await run.take()
  expect(run.busy()).toBe(true)
})

test('limit: a turn handed over counts for its user', async () => {
  const run = limit(3)
  const { started, job, finish } = jobs()
  // b and c have as many in line
  for (const [name, who] of [['x1', 'x'], ['x2', 'x'], ['y1', 'y'], ['b1', 'b'], ['b2', 'b'], ['c1', 'c'], ['c2', 'c']])
    void run.run(job(name!), who)
  await Bun.sleep(0)
  await finish('x1')
  expect(started).toEqual(['x1', 'x2', 'y1', 'b1'])
  // b now has one running, c none
  await finish('x2')
  expect(started).toEqual(['x1', 'x2', 'y1', 'b1', 'c1'])
})

test("limit: spare takes a turn only when one is free for the fn, within its user's share and the long lane, never once closed, and its end hands it on", async () => {
  const run = limit(3, 1)
  const { started, job, finish } = jobs()
  // a's fn and a spare turn of a's: a's share of three is two
  const a1 = run.run(job('a1'), 'a')
  const spare = run.spare('a')!
  expect(spare).toBeFunction()
  expect(run.spare('a')).toBeUndefined()
  // b's long fn has the last turn: none is spare, and c's fn waits
  const long = await run.take('b', true)
  expect(run.spare('c')).toBeUndefined()
  const c1 = run.run(job('c1'), 'c')
  await Bun.sleep(0)
  expect(started).toEqual(['a1'])
  // the spare turn's end hands it on, once
  spare()
  spare()
  await Bun.sleep(0)
  expect(started).toEqual(['a1', 'c1'])
  expect(run.spare('d')).toBeUndefined()
  // a turn is free once a1 is done, but not for a long fn: b's has the long lane
  await finish('a1')
  await a1
  expect(run.spare('d', true)).toBeUndefined()
  const short = run.spare('d')!
  expect(short).toBeFunction()
  short()
  long()
  // nothing spare starts in a restart, though a turn is free
  run.close(new Error('restarting'))
  expect(run.spare('e')).toBeUndefined()
  await finish('c1')
  await c1
})

test('limit: a failed fn frees its turn', async () => {
  const run = limit(1)
  await expect(run.run(() => Promise.reject(new Error('boom')))).rejects.toThrow('boom')
  expect(await run.run(async () => 'next')).toBe('next')
})

test('limit: close fails the waiting fns and later ones that would wait or are long, running ones go on', async () => {
  const run = limit(2, 1)
  const { started, job, finish } = jobs()
  const first = run.run(job('a'))
  const second = run.run(job('b'))
  const third = run.run(job('c'))
  await Bun.sleep(0)
  run.close(new Error('restarting'))
  await expect(third).rejects.toThrow('restarting')
  await expect(run.take()).rejects.toThrow('restarting')
  // nothing waits any more, it fails at once
  expect(run.busy()).toBe(false)
  await finish('a')
  await first
  // a short one that finds a free turn still runs, a long one never does
  await expect(run.take(undefined, true)).rejects.toThrow('restarting')
  const free = await run.take()
  await expect(run.take()).rejects.toThrow('restarting')
  free()
  await finish('b')
  await second
  expect(started).toEqual(['a', 'b'])
})

// Takes a turn for a job that runs until the test finishes it
const lane = (run: ReturnType<typeof limit>, { started, job }: ReturnType<typeof jobs>) =>
  (name: string, long: boolean, who = name) =>
    void run.take(who, long).then(async (free) => {
      await job(name)()
      free()
    })

test('limit: long fns leave a turn for short ones', async () => {
  const slots = limit(3, 2)
  const j = jobs()
  const { started, finish } = j
  const go = lane(slots, j)
  go('long1', true)
  go('long2', true)
  await Bun.sleep(0)
  expect(started).toEqual(['long1', 'long2'])
  // a third long one waits though a turn is free...
  expect([slots.busy(true), slots.busy(false)]).toEqual([true, false])
  go('long3', true)
  await Bun.sleep(0)
  expect(started).toEqual(['long1', 'long2'])
  expect([slots.waiting(true), slots.waiting(false)]).toEqual([1, 0])
  // ...which a short one takes at once
  go('short1', false)
  await Bun.sleep(0)
  expect(started).toEqual(['long1', 'long2', 'short1'])
  expect(slots.busy(false)).toBe(true)
  go('short2', false)
  await Bun.sleep(0)
  expect([slots.waiting(false), slots.waiting(true)]).toEqual([1, 2])
  // a long one ending lets the first in line go, a short one ending the short one
  await finish('long1')
  expect(started).toEqual(['long1', 'long2', 'short1', 'long3'])
  await finish('short1')
  expect(started).toEqual(['long1', 'long2', 'short1', 'long3', 'short2'])
  // one turn: long ones still run, one at a time
  const one = limit(1, 1)
  const free = await one.take(undefined, true)
  expect([one.busy(true), one.busy(false)]).toEqual([true, true])
  free()
  expect(one.busy(true)).toBe(false)
})

test("limit: a long fn in line holds nothing, so one user's long links don't hold up another's", async () => {
  // four turns, three for long ones
  const slots = limit(4, 3)
  const j = jobs()
  const go = lane(slots, j)
  // short ones from four users take every turn
  for (const u of ['u1', 'u2', 'u3', 'u4']) go(u, false)
  await Bun.sleep(0)
  // then a's three long links and b's three
  go('a1', true, 'a')
  go('a2', true, 'a')
  go('a3', true, 'a')
  for (let i = 1; i <= 3; i++) go(`b${i}`, true, 'b')
  await Bun.sleep(0)
  expect(slots.waiting(true)).toBe(6)
  await j.finish('u1')
  await j.finish('u2')
  await j.finish('u3')
  // b's first goes before a's second, as b has none running
  expect(j.started.slice(4)).toEqual(['a1', 'b1', 'a2'])
})

test("limit: one user's burst leaves the others a turn, long ones too", async () => {
  // four turns, three for long ones
  const slots = limit(4, 3)
  const j = jobs()
  const go = lane(slots, j)
  // a's burst on an idle pool, three long links and two short ones: two
  // long ones and a short one run, so a long turn and another one stay free
  go('a1', true, 'a')
  go('a2', true, 'a')
  go('a3', true, 'a')
  go('a4', false, 'a')
  go('a5', false, 'a')
  await Bun.sleep(0)
  expect(j.started).toEqual(['a1', 'a2', 'a4'])
  expect([slots.busy(true, 'a'), slots.busy(false, 'a'), slots.busy(true, 'b')]).toEqual([true, true, false])
  // b's long link doesn't wait for one of a's
  go('b1', true, 'b')
  await Bun.sleep(0)
  expect(j.started).toEqual(['a1', 'a2', 'a4', 'b1'])
  // a's long one ending lets a's next long one go
  await j.finish('a1')
  expect(j.started).toEqual(['a1', 'a2', 'a4', 'b1', 'a3'])
  // one ending can let two in: with one long turn and two in all, a's long
  // one ending lets in a's short one, which a's part held back, and b's long one
  const k = jobs()
  const two = lane(limit(2, 1), k)
  two('a1', true, 'a')
  two('a2', false, 'a')
  two('b1', true, 'b')
  await Bun.sleep(0)
  expect(k.started).toEqual(['a1'])
  await k.finish('a1')
  expect(k.started).toEqual(['a1', 'a2', 'b1'])
  // the same goes for -J turns
  const meta = limit(4)
  for (let i = 0; i < 3; i++) await meta.take('a')
  expect([meta.busy(false, 'a'), meta.busy(false, 'b')]).toEqual([true, false])
  // with one long turn, a user may take it; fns without a user share no part
  const small = limit(2, 1)
  await small.take('a', true)
  expect([small.busy(false, 'a'), small.busy(false, 'b')]).toEqual([true, false])
  const check = limit(2)
  await check.take()
  await check.take()
  expect(check.busy()).toBe(true)
})

test("limit: own counts a user's fns that have a turn or wait in line for one, long or short", async () => {
  // eight turns, seven for long ones, as by default: one user's long ones get
  // six of them, and all their fns seven
  const slots = limit(8, 7)
  const j = jobs()
  const go = lane(slots, j)
  for (let i = 1; i <= 7; i++) go(`a${i}`, true, 'a')
  go('a8', false, 'a')
  go('b1', true, 'b')
  await Bun.sleep(0)
  // a's seventh long one waits for one of its own, though a long turn is free
  // for b's
  expect(j.started).toEqual(['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a8', 'b1'])
  expect([slots.own('a'), slots.own('b'), slots.own('c')]).toEqual([8, 1, 0])
  expect(slots.waiting(true)).toBe(1)
  // every turn is taken: c's long one waits behind other users' fns
  go('c1', true, 'c')
  await Bun.sleep(0)
  expect([slots.own('c'), slots.waiting(true)]).toEqual([1, 2])
  // b's ending lets c's in, not a's, which has its part
  await j.finish('b1')
  expect(j.started.slice(8)).toEqual(['c1'])
  expect([slots.own('a'), slots.own('b'), slots.own('c')]).toEqual([8, 0, 1])
  // a's short one ending frees a turn for a short one only: long ones have
  // all seven of theirs
  await j.finish('a8')
  expect(j.started.slice(9)).toEqual([])
  // a's long one ending lets its seventh in
  await j.finish('a1')
  expect(j.started.slice(9)).toEqual(['a7'])
  expect([slots.own('a'), slots.waiting(true)]).toEqual([6, 0])
  // fns without a user share no part, and count none
  const anyone = limit(2)
  await anyone.take()
  void anyone.take()
  void anyone.take()
  expect([anyone.busy(), anyone.waiting(), anyone.own(undefined)]).toEqual([true, 1, 0])
})

test("limit: of those with the fewest running, the fewest in line go first, so a newcomer's long link doesn't wait behind two bulk users' backlogs (#871)", async () => {
  // eight turns, seven for long ones, as by default
  const slots = limit(8, 7)
  const j = jobs()
  const go = lane(slots, j)
  // a's backlog takes a's six long turns and b's the seventh; the rest wait
  for (let i = 1; i <= 10; i++) go(`a${i}`, true, 'a')
  for (let i = 1; i <= 10; i++) go(`b${i}`, true, 'b')
  await Bun.sleep(0)
  expect(j.started).toEqual(['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'b1'])
  // c's one long link waits behind their 13
  go('c1', true, 'c')
  await Bun.sleep(0)
  expect(slots.waiting(true)).toBe(14)
  // b's one running ends: b and c have none running, and c's link goes
  // before b's next, which has waited longer
  await j.finish('b1')
  expect(j.started.slice(7)).toEqual(['c1'])
  // b still gets the next one of a's: the fewest running go first
  await j.finish('a1')
  expect(j.started.slice(8)).toEqual(['b2'])
})

test('isLong: over 10 minutes; of unknown length too, unless from Instagram or X or 100 MB at most', () => {
  expect(isLong({ duration: 15 })).toBe(false)
  expect(isLong({ duration: 599.9 })).toBe(false)
  expect(isLong({ duration: 600 })).toBe(false)
  expect(isLong({ duration: 601 })).toBe(true)
  // the Eporner videos that held every slot for 20+ minutes (#296)
  expect(isLong({ duration: 2570 })).toBe(true)
  // no length and no weight: a stream or a file that can take as long
  expect(isLong({})).toBe(true)
  expect(isLong({ duration: null })).toBe(true)
  expect(isLong({ duration: 0 })).toBe(true)
  expect(isLong({ extractor_key: 'Generic' })).toBe(true)
  // Instagram's reels usually don't say how long they are, or what they weigh
  // (#303), nor do X's GIFs
  const reel = {
    extractor_key: 'Instagram',
    duration: null,
    requested_formats: [{ filesize: null }, { filesize: null }],
  }
  expect(isLong(reel)).toBe(false)
  expect(isLong({ extractor_key: 'InstagramStory' })).toBe(false)
  expect(isLong({ extractor_key: 'Twitter' })).toBe(false)
  // ...but a length they do give counts
  expect(isLong({ ...reel, duration: 1800 })).toBe(true)
  expect(isLong({ extractor_key: 'Twitter', duration: 3000 })).toBe(true)
  // X's broadcasts and Spaces are long HLS replays
  expect(isLong({ extractor_key: 'TwitterBroadcast' })).toBe(true)
  expect(isLong({ extractor_key: 'TwitterSpaces' })).toBe(true)
  expect(isLong({ extractor_key: 'NotInstagram' })).toBe(true)
  // a weight: 100 MB at most is short, video and audio together
  const MB = 2 ** 20
  expect(isLong({ filesize: 100 * MB })).toBe(false)
  expect(isLong({ filesize: 100 * MB + 1 })).toBe(true)
  expect(isLong({ filesize: null, filesize_approx: 2 * MB })).toBe(false)
  expect(isLong({ requested_formats: [{ filesize: 60 * MB }, { filesize_approx: 40 * MB }] })).toBe(false)
  expect(isLong({ requested_formats: [{ filesize: 60 * MB }, { filesize_approx: 41 * MB }] })).toBe(true)
  // ...only when it says what every part weighs
  expect(isLong({ requested_formats: [{ filesize: MB }, {}] })).toBe(true)
  expect(isLong({ filesize: 0 })).toBe(true)
  // the formats it picked, not the top-level guess
  expect(isLong({ filesize: MB, requested_formats: [{}, { filesize: MB }] })).toBe(true)
  // ...and a length goes first
  expect(isLong({ duration: 3000, filesize: MB })).toBe(true)
  expect(isLong({ duration: 30, filesize: 1500 * MB })).toBe(false)
})

test('sizes: what the picked formats weigh, undefined where yt-dlp does not say', () => {
  expect(sizes({ filesize: 5, filesize_approx: 7 })).toEqual([5])
  expect(sizes({ filesize: null, filesize_approx: 7 })).toEqual([7])
  expect(sizes({})).toEqual([undefined])
  expect(sizes({ filesize: 9, requested_formats: [{ filesize_approx: 3 }, { filesize: 0 }] })).toEqual([3, undefined])
})

test('tellQueued: private chats and summons hear a link is queued or dropped by a restart, groups otherwise not', () => {
  expect(tellQueued('private', false)).toBe(true)
  expect(tellQueued('group', true)).toBe(true)
  expect(tellQueued('supergroup', true)).toBe(true)
  expect(tellQueued('group', false)).toBe(false)
  expect(tellQueued('supergroup', false)).toBe(false)
})

test('reread: a failed download reads the page again only from info over a minute old, with over a minute of its time left', () => {
  // an expired link's 403, or yt-dlp's own network timeout ("Read timed
  // out", 20 s), fails early, with time left
  expect(reread(30_000, 40 * 60_000)).toBe(false)
  expect(reread(5 * 60_000, 40 * 60_000)).toBe(true)
  // a timeout leaves no time, a late failure too little for another try
  expect(reread(5 * 60_000, 0)).toBe(false)
  expect(reread(5 * 60_000, -2_000)).toBe(false)
  expect(reread(5 * 60_000, 50_000)).toBe(false)
  // the same age makes a download from saved info stop at a missing fragment
  expect([stale(30_000), stale(5 * 60_000)]).toEqual([false, true])
})

test('samePick: a page read again picks what the failed download got part of only for the same video, format ids, encodings, and sizes or else links', () => {
  // one format of a site yt-dlp has an extractor for, as its -J describes the
  // pick: its links are signed anew in the query on every read of the page,
  // the rest doesn't change
  const one = {
    extractor_key: 'Dailymotion',
    id: 'clip',
    format_id: 'hls-1080p',
    ext: 'mp4',
    protocol: 'm3u8_native',
    width: 1920,
    height: 1080,
    tbr: 4000,
    vcodec: 'avc1.640028',
    acodec: 'mp4a.40.2',
    filesize: null,
    url: 'https://cdn/1080.m3u8?token=1',
    title: 'Clip',
  }
  expect(samePick(one, { ...one, url: 'https://cdn/1080.m3u8?token=2', title: 'Clip (edited)' })).toBe(true)
  expect(samePick(one, { ...one, format_id: 'hls-720p' })).toBe(false)
  // where yt-dlp doesn't know the size, another link is another file, and
  // one from another host or signed in its path is taken for one too
  for (const url of ['https://cdn/720.m3u8?token=1', 'https://cdn2/1080.m3u8?token=1', 'https://cdn/exp=2~hmac=f00/1080.m3u8'])
    expect(samePick(one, { ...one, url })).toBe(false)
  // another video with the same formats: a multi-video post whose first one
  // changed
  expect(samePick(one, { ...one, id: 'other' })).toBe(false)
  expect(samePick(one, { ...one, extractor_key: 'Vimeo' })).toBe(false)
  // yt-dlp numbers formats without an id of their own by their order, so the
  // same id can be another file: another size in pixels, bitrate, codec,
  // protocol or container
  const numbered = { ...one, format_id: '0' }
  for (const [k, x] of [['height', 720], ['width', 1280], ['tbr', 2500], ['vcodec', 'vp9'], ['acodec', 'opus'], ['protocol', 'https'], ['ext', 'webm']] as const)
    expect(samePick(numbered, { ...numbered, [k]: x })).toBe(false)
  // the same id, but another file: a size yt-dlp knows differs, or only one
  // read of the page says it
  const sized = { ...numbered, filesize: 5_000_000 }
  expect(samePick(sized, { ...sized })).toBe(true)
  expect(samePick(sized, { ...sized, filesize: 7_000_000 })).toBe(false)
  expect(samePick(sized, { ...sized, filesize: null })).toBe(false)
  // an exact size tells the file, wherever its link points now
  expect(samePick(sized, { ...sized, url: 'https://cdn2/exp=2~hmac=f00/1080.m3u8' })).toBe(true)
  // a generic page's <video>, as yt-dlp 2026.08.19 told one: an id from the
  // page's address and a format with nothing but its index, ext and protocol,
  // so after the page swapped its clip only the link says it's another, and
  // the query may be all of the link that changed (Astra's real repros)
  const embed = (clip: string, extractor_key = 'HTML5MediaEmbed') => ({
    extractor_key,
    id: 'page-1',
    webpage_url: 'http://127.0.0.1:53791/clip/page.html',
    format_id: '0',
    ext: 'mp4',
    protocol: 'http',
    url: `http://127.0.0.1:53791/clip/${clip}`,
    width: null,
    height: null,
    tbr: null,
    vcodec: null,
    acodec: null,
    filesize: null,
    filesize_approx: null,
  })
  for (const [a, b] of [['a.mp4', 'b.mp4'], ['stream?clip=a', 'stream?clip=b'], ['clip.mp4?v=1', 'clip.mp4?v=2']])
    for (const key of ['HTML5MediaEmbed', 'Generic', 'QuotedHTML', 'ElementorEmbed', 'WordpressPlaylistEmbed', 'WordpressMiniAudioPlayerEmbed', 'CamtasiaEmbed']) {
      expect(samePick(embed(a, key), embed(b, key))).toBe(false)
      expect(samePick(embed(a, key), embed(`${a}#t=1`, key))).toBe(true)
    }
  // merged video and audio: both parts, in order
  const merged = {
    extractor_key: 'Youtube',
    id: 'dQw4w9WgXcQ',
    format_id: '137+140',
    requested_formats: [
      { format_id: '137', ext: 'mp4', vcodec: 'avc1.640028', acodec: 'none', height: 1080, filesize: 300 },
      { format_id: '140', ext: 'm4a', vcodec: 'none', acodec: 'mp4a.40.2', filesize: 20 },
    ],
  }
  expect(samePick(merged, structuredClone(merged))).toBe(true)
  expect(samePick(merged, { ...merged, requested_formats: [merged.requested_formats[0], { ...merged.requested_formats[1], format_id: '251' }] })).toBe(false)
  expect(samePick(merged, { ...merged, requested_formats: [...merged.requested_formats].reverse() })).toBe(false)
  expect(samePick(merged, { ...merged, requested_formats: undefined, ...merged.requested_formats[0] })).toBe(false)
  // a pick that's a playlist (a post's -J may have one as its first entry)
  // isn't what a download from saved info gets: yt-dlp reads its page again,
  // and picks what it picks then, so it's never the same, even as itself
  const inner = { _type: 'playlist', extractor_key: 'YoutubeTab', id: 'PL1', webpage_url: 'https://www.youtube.com/playlist?list=PL1', entries: [one] }
  expect(samePick(inner, structuredClone(inner))).toBe(false)
  expect(samePick(one, inner)).toBe(false)
  expect(samePick(one, { ...one, _type: 'video' })).toBe(true)
})

test('saved: a download from saved info gets the video picked alone, not the multi-video post it is the first of', () => {
  // a page with two <video>s, as yt-dlp 2026.08.19's -J --playlist-items 1
  // told it: a playlist of its first one, whose entries yt-dlp would drop from
  // saved info (Astra's real repro)
  const entry = {
    id: 'page-1',
    title: 'Page (1)',
    extractor_key: 'HTML5MediaEmbed',
    format_id: '0',
    ext: 'mp4',
    protocol: 'http',
    url: 'http://127.0.0.1:53977/clip/a.mp4',
    webpage_url: 'http://127.0.0.1:53977/page.html',
    playlist_index: 1,
  }
  const post = { _type: 'playlist', id: 'page', title: 'Page', extractor_key: 'Generic', webpage_url: 'http://127.0.0.1:53977/page.html', playlist_count: 2, entries: [entry] }
  expect(JSON.parse(saved(picked(post), JSON.stringify(post)))).toEqual(entry)
  // a video alone: what -J printed
  const video = { id: 'v', extractor_key: 'Youtube', format_id: '18', url: 'https://cdn/v.mp4?sig=1' }
  expect(JSON.parse(saved(picked(video), JSON.stringify(video)))).toEqual(video)
  // a playlist in the post's: its page is read again however it's saved, so
  // it goes as -J printed it
  const nested = { ...post, entries: [{ _type: 'playlist', id: 'inner', extractor_key: 'Generic', entries: [entry] }] }
  expect(saved(picked(nested), JSON.stringify(nested))).toBe(JSON.stringify(nested))
})

test('drop: deletes the media a failed download left in a job dir, nothing else', async () => {
  const { mkdtemp, readdir, rm, writeFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'job-'))
  try {
    for (const f of ['v.mp4.part', 'v.mp4.ytdl', 'v.mp4.part-Frag3.part', 'v.f137.mp4', 'v.temp.mp4', 'info.json', 'cookies.txt'])
      await writeFile(join(dir, f), 'x')
    await drop(dir)
    expect((await readdir(dir)).sort()).toEqual(['cookies.txt', 'info.json'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
  // a dir that's gone already
  await drop(dir)
})

test('downloadMinutes: a long video may download for 45 minutes, a short one for 30', () => {
  expect(downloadMinutes(false)).toBe(30)
  expect(downloadMinutes(true)).toBe(45)
  // the biggest file a local Bot API takes, at the slowest rate measured on
  // Eporner (0.97 MB/s, #298), fits in the long lane's time only
  const minutes = (2000 * 2 ** 20) / 0.97e6 / 60
  expect(minutes).toBeGreaterThan(downloadMinutes(false))
  expect(minutes).toBeLessThan(downloadMinutes(true))
  expect(downloadMinutes(isLong({ duration: 50 * 60 }))).toBe(45)
  expect(downloadMinutes(isLong({ duration: 5 * 60 }))).toBe(30)
})

test('outcome: what the job log calls a failed job', () => {
  expect(outcome(new Fail('tooBig'))).toBe('fail:tooBig')
  expect(outcome(new Fail(null))).toBe('fail:quiet')
  expect(outcome(new Timeout('yt-dlp timed out after 45 min'))).toBe('timeout')
  expect(outcome(new Error('ERROR: unable to download video data: HTTP Error 403: Forbidden'))).toBe('error')
})

test('onDisk: MB of the media files in a job dir, partial ones too', async () => {
  const { mkdtemp, rm, writeFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'job-'))
  try {
    expect(await onDisk(dir)).toBe(0)
    // a DASH download halfway: the video part, the audio done, and the
    // bot's info.json and cookie jar, which don't count
    await writeFile(join(dir, 'v.f137.mp4.part'), new Uint8Array(3 * 2 ** 20))
    await writeFile(join(dir, 'v.f140.m4a'), new Uint8Array(2 ** 20))
    await writeFile(join(dir, 'info.json'), new Uint8Array(2 ** 20))
    await writeFile(join(dir, 'cookies.txt'), new Uint8Array(2 ** 20))
    expect(await onDisk(dir)).toBe(4)
    // nor does the file a merge writes from the parts
    await writeFile(join(dir, 'v.temp.mp4'), new Uint8Array(2 * 2 ** 20))
    expect(await onDisk(dir)).toBe(4)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
  expect(await onDisk(dir)).toBe(0)
})

test("biggest: bytes of a job dir's biggest media file, a merge's too, not their sum", async () => {
  const { mkdtemp, rm, writeFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'job-'))
  try {
    expect(await biggest(dir)).toBe(0)
    // the bot's own files don't count
    await writeFile(join(dir, 'info.json'), new Uint8Array(5 * 2 ** 20))
    expect(await biggest(dir)).toBe(0)
    await writeFile(join(dir, 'v.f137.mp4.part'), new Uint8Array(3 * 2 ** 20))
    await writeFile(join(dir, 'v.f140.m4a'), new Uint8Array(2 ** 20))
    expect(await biggest(dir)).toBe(3 * 2 ** 20)
    // the merged copy, which the parts are on disk next to
    await writeFile(join(dir, 'v.temp.mp4'), new Uint8Array(4 * 2 ** 20))
    expect(await biggest(dir)).toBe(4 * 2 ** 20)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
  expect(await biggest(dir)).toBe(0)
})

test('only cached file_ids skip the document fallback', () => {
  expect(fresh('BAACAgIAAxkBAAIBY2')).toBe(false)
  expect(fresh('file:///scratch/bot-a/job-1/v.mp4')).toBe(true)
  expect(fresh(new InputFile(new Uint8Array(1)))).toBe(true)
})

// What the Bot API answers when the bot hits flood control
const flood = (after: number) => ({
  ok: false,
  error_code: 429,
  description: `Too Many Requests: retry after ${after}`,
  parameters: { retry_after: after },
})
const sentAs = (kind: 'video' | 'document') => ({
  ok: true,
  result: {
    message_id: 7,
    date: 0,
    chat: { id: -100, type: 'supergroup', title: 'g' },
    [kind]: { file_id: `${kind}-id`, file_unique_id: 'u', width: 1, height: 1, duration: 1 },
  },
})

// A fake Bot API server: answer(method, n) is its n-th answer to method. On
// 127.0.0.1 and called there, as bot.e2e.test.ts's fakes are: a listener on
// every address can share its port with another process's loopback one,
// which then takes the calls (#459)
function fakeApi(answer: (method: string, n: number) => object, wait: Transformer = floodWait()) {
  // payload = what the call sent: its fields, a file field as a Blob
  const calls: { method: string; at: number; payload: Record<string, any> }[] = []
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const type = req.headers.get('content-type') ?? ''
      let payload: Record<string, any> = {}
      if (type.includes('multipart')) payload = Object.fromEntries(await req.formData())
      else if (type.includes('json')) payload = await req.json()
      else await req.arrayBuffer()
      const method = new URL(req.url).pathname.split('/').pop()!
      calls.push({ method, at: Date.now(), payload })
      return Response.json(answer(method, calls.filter((c) => c.method === method).length))
    },
  })
  const api = new Api('1:test', { apiRoot: `http://127.0.0.1:${server.port}` })
  api.config.use(wait)
  return { api, calls, methods: () => calls.map((c) => c.method), stop: () => server.stop(true) }
}

// A finished download, sent by path as in job()
async function video<T>(fn: (path: string) => Promise<T>) {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'send-'))
  try {
    await Bun.write(join(dir, 'v.mp4'), 'video')
    return await fn(join(dir, 'v.mp4'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('send: a 429 waits retry_after and sends the video again, never as a document', async () => {
  const fake = fakeApi((method, n) => (method === 'sendVideo' && n === 1 ? flood(1) : sentAs('video')))
  try {
    const dest: { chat: number; sent?: number } = { chat: -100 }
    const [kind, id] = await video((path) =>
      sender(fake.api)(dest, 'video', () => new InputFile(path), { caption: 'x' }),
    )
    expect([kind, id, dest.sent]).toEqual(['video', 'video-id', 7])
    expect(fake.methods()).toEqual(['sendVideo', 'sendVideo'])
    expect(fake.calls[1]!.at - fake.calls[0]!.at).toBeGreaterThanOrEqual(990)
  } finally {
    fake.stop()
  }
})

test('send: a 429 that outlasts the retries fails without a document fallback', async () => {
  const fake = fakeApi(() => flood(0.01), floodWait(1))
  try {
    const kept: string[] = []
    const sent = video((path) =>
      sender(fake.api, (f) => kept.push(f))({ chat: -100 }, 'video', () => new InputFile(path), { caption: 'x' }),
    )
    await expect(sent).rejects.toMatchObject({ error_code: 429 })
    expect(fake.methods()).toEqual(['sendVideo', 'sendVideo'])
    expect(kept).toEqual([])
  } finally {
    fake.stop()
  }
})

test('send: a status 429 comes back at once, and the video waits out the flood it started', async () => {
  const fake = fakeApi((method) => (method === 'sendMessage' ? flood(1) : sentAs('video')))
  try {
    await expect(fake.api.sendMessage(-100, '⏫', undefined, PROGRESS)).rejects.toMatchObject({
      error_code: 429,
    })
    const [kind] = await video((path) =>
      sender(fake.api)({ chat: -100 }, 'video', () => new InputFile(path), { caption: 'x' }),
    )
    expect(kind).toBe('video')
    expect(fake.methods()).toEqual(['sendMessage', 'sendVideo'])
    expect(fake.calls[1]!.at - fake.calls[0]!.at).toBeGreaterThanOrEqual(990)
  } finally {
    fake.stop()
  }
})

test('send: a fresh file Telegram refuses as a video still goes as a document', async () => {
  const fake = fakeApi((method) =>
    method === 'sendVideo'
      ? { ok: false, error_code: 400, description: 'Bad Request: VIDEO_CONTENT_TYPE_INVALID' }
      : sentAs('document'),
  )
  try {
    // the file that went out is kept as the bot's own (own()), whatever it went as
    const kept: string[] = []
    const [kind] = await video((path) =>
      sender(fake.api, (f) => kept.push(f))({ chat: -100 }, 'video', () => new InputFile(path), { caption: 'x' }),
    )
    expect(kind).toBe('document')
    expect(fake.methods()).toEqual(['sendVideo', 'sendDocument'])
    expect(kept).toEqual(['u'])
  } finally {
    fake.stop()
  }
})

// What the Bot API answers an album of n files of kind with
const album = (kind: 'video' | 'audio', n: number) => ({
  ok: true,
  result: Array.from({ length: n }, (_, i) => ({
    message_id: 10 + i,
    date: 0,
    chat: { id: -100, type: 'supergroup', title: 'g' },
    [kind]: { file_id: `${kind}-${i}`, file_unique_id: `u${i}`, width: 1, height: 1, duration: 1 },
  })),
})
// A post's files: kinds[i] as the i-th, by file (a fresh one, or a file_id),
// each with its own caption
const items = (file: () => string | InputFile, ...kinds: ('video' | 'audio')[]) =>
  kinds.map((kind, i) => ({
    kind,
    file,
    opts: { caption: `c${i}`, parse_mode: 'HTML' as const, duration: 2, width: 4, height: 3, reply_parameters: { message_id: 5 }, disable_notification: false },
  }))

test("album: 2-10 videos go as one album, the first one's caption, reply and notification the album's, and each file is kept and heard", async () => {
  const fake = fakeApi(() => album('video', 3))
  try {
    const kept: string[] = []
    const heard: [number, string][] = []
    const dest: { chat: number; sent?: number; more?: number[] } = { chat: -100 }
    const sent = await video((path) =>
      albumSender(fake.api, sender(fake.api), (f) => kept.push(f))(
        dest,
        items(() => new InputFile(path), 'video', 'video', 'video'),
        (n, [, id]) => heard.push([n, id]),
      ),
    )
    expect(sent.map((s) => s && [s[0], s[1]])).toEqual([
      ['video', 'video-0'],
      ['video', 'video-1'],
      ['video', 'video-2'],
    ])
    expect([dest.sent, dest.more, kept]).toEqual([10, [11, 12], ['u0', 'u1', 'u2']])
    expect(heard).toEqual([
      [0, 'video-0'],
      [1, 'video-1'],
      [2, 'video-2'],
    ])
    expect(fake.methods()).toEqual(['sendMediaGroup'])
    const { payload } = fake.calls[0]!
    // each file uploaded, by the field the album names it by
    const media = JSON.parse(payload.media)
    expect(media.map((m: any) => [m.type, m.caption, m.parse_mode, m.width, m.duration])).toEqual([
      ['video', 'c0', 'HTML', 4, 2],
      ['video', undefined, undefined, 4, 2],
      ['video', undefined, undefined, 4, 2],
    ])
    for (const m of media) expect(payload[m.media.replace('attach://', '')]).toBeInstanceOf(Blob)
    expect([JSON.parse(payload.reply_parameters), payload.disable_notification]).toEqual([{ message_id: 5 }, 'false'])
  } finally {
    fake.stop()
  }
})

test('album: one Telegram refuses (a 400, a 413) goes file by file, each with its caption; a 429 or a 5xx fails it, and a cached file_id Telegram no longer has fails it with Dead', async () => {
  const refused = fakeApi((method) =>
    method === 'sendMediaGroup' ? { ok: false, error_code: 400, description: 'Bad Request: VIDEO_CONTENT_TYPE_INVALID' } : sentAs('video'),
  )
  try {
    const dest: { chat: number; sent?: number; more?: number[] } = { chat: -100 }
    const sent = await video((path) =>
      albumSender(refused.api, sender(refused.api))(dest, items(() => new InputFile(path), 'video', 'video')),
    )
    expect(sent.map((s) => s?.[0])).toEqual(['video', 'video'])
    expect(refused.methods()).toEqual(['sendMediaGroup', 'sendVideo', 'sendVideo'])
    expect(refused.calls.slice(1).map((c) => c.payload.caption)).toEqual(['c0', 'c1'])
    expect([dest.sent, dest.more]).toEqual([7, [7]])
  } finally {
    refused.stop()
  }
  // too big for one request (the cloud Bot API) goes file by file too, while
  // a 5xx fails it: the album may have gone out, and file by file it would
  // go twice
  for (const [code, methods] of [
    [413, ['sendMediaGroup', 'sendVideo', 'sendVideo']],
    [500, ['sendMediaGroup']],
  ] as const) {
    const fake = fakeApi((method) =>
      method === 'sendMediaGroup' ? { ok: false, error_code: code, description: `${code}` } : sentAs('video'),
    )
    try {
      const sent = video((path) => albumSender(fake.api, sender(fake.api))({ chat: -100 }, items(() => new InputFile(path), 'video', 'video')))
      if (code === 500) await expect(sent).rejects.toMatchObject({ error_code: 500 })
      else expect((await sent).map((s) => s?.[0])).toEqual(['video', 'video'])
      expect(fake.methods()).toEqual([...methods])
    } finally {
      fake.stop()
    }
  }
  // a 429 that outlasts floodWait's retries, as a file's would
  const flooded = fakeApi(() => flood(0.01), floodWait(1))
  try {
    const sent = video((path) => albumSender(flooded.api, sender(flooded.api))({ chat: -100 }, items(() => new InputFile(path), 'video', 'video')))
    await expect(sent).rejects.toMatchObject({ error_code: 429 })
    expect(flooded.methods()).toEqual(['sendMediaGroup', 'sendMediaGroup'])
  } finally {
    flooded.stop()
  }
  // cached file_ids, one of them gone, which Telegram doesn't say: the
  // caller forgets them
  const gone = fakeApi(() => ({ ok: false, error_code: 400, description: 'Bad Request: wrong file identifier/HTTP URL specified' }))
  try {
    const sent = albumSender(gone.api, sender(gone.api))({ chat: -100 }, items(() => 'BAACAgIAAxkBAAIBY2', 'video', 'video'))
    await expect(sent).rejects.toBeInstanceOf(Dead)
    expect(gone.methods()).toEqual(['sendMediaGroup'])
  } finally {
    gone.stop()
  }
})

test("album: file by file, a cached file_id Telegram no longer has is left out and the others go on; a fresh file's failure fails it, the files before it heard as they went", async () => {
  // of different kinds, so file by file: a cached video, a cached one
  // Telegram no longer has (its 2nd sendVideo) and a cached audio file
  const dead = { ok: false, error_code: 400, description: 'Bad Request: wrong file identifier/HTTP URL specified' }
  const audio = { ok: true, result: { message_id: 8, date: 0, chat: { id: -100, type: 'supergroup', title: 'g' }, audio: { file_id: 'a', file_unique_id: 'ua', duration: 1 } } }
  const fake = fakeApi((method, n) => (method === 'sendAudio' ? audio : n === 2 ? dead : sentAs('video')))
  try {
    const heard: [number, string][] = []
    const dest: { chat: number; sent?: number; more?: number[] } = { chat: -100 }
    const sent = await albumSender(fake.api, sender(fake.api))(dest, items(() => 'cached', 'video', 'video', 'audio'), (n, [, id]) =>
      heard.push([n, id]),
    )
    expect(sent.map((s) => s && [s[0], s[1]])).toEqual([['video', 'video-id'], undefined, ['audio', 'a']])
    expect(fake.methods()).toEqual(['sendVideo', 'sendVideo', 'sendAudio'])
    expect([dest.sent, dest.more]).toEqual([7, [8]])
    expect(heard).toEqual([
      [0, 'video-id'],
      [2, 'a'],
    ])
  } finally {
    fake.stop()
  }
  // a fresh file Telegram takes neither as a video nor as a document, after
  // an audio file that went out
  const refused = fakeApi((method) => (method === 'sendAudio' ? audio : dead))
  try {
    const heard: [number, string][] = []
    const sent = video((path) =>
      albumSender(refused.api, sender(refused.api))({ chat: -100 }, items(() => new InputFile(path), 'audio', 'video'), (n, [, id]) =>
        heard.push([n, id]),
      ),
    )
    await expect(sent).rejects.toMatchObject({ error_code: 400 })
    expect(refused.methods()).toEqual(['sendAudio', 'sendVideo', 'sendDocument'])
    expect(heard).toEqual([[0, 'a']])
  } finally {
    refused.stop()
  }
})

test('album: a single file, and files of different kinds, go file by file', async () => {
  const fake = fakeApi((method) =>
    method === 'sendAudio'
      ? { ok: true, result: { message_id: 8, date: 0, chat: { id: -100, type: 'supergroup', title: 'g' }, audio: { file_id: 'a', file_unique_id: 'ua', duration: 1 } } }
      : sentAs('video'),
  )
  try {
    const send = albumSender(fake.api, sender(fake.api))
    await video((path) => send({ chat: -100 }, items(() => new InputFile(path), 'video')))
    const dest: { chat: number; sent?: number; more?: number[] } = { chat: -100 }
    const sent = await video((path) => send(dest, items(() => new InputFile(path), 'video', 'audio')))
    expect(sent.map((s) => s && [s[0], s[1]])).toEqual([
      ['video', 'video-id'],
      ['audio', 'a'],
    ])
    expect(fake.methods()).toEqual(['sendVideo', 'sendVideo', 'sendAudio'])
    expect([dest.sent, dest.more]).toEqual([7, [8]])
  } finally {
    fake.stop()
  }
})

test("apiFetch: an album a web server refuses with an HTML 413 page as its upload begins (the cloud Bot API's, over its size) goes file by file; an HTML 5xx page still fails it", async () => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  // the page comes back as the request arrives, before any of its files is
  // read (10 MB ones, so their upload isn't over then)
  const dir = await mkdtemp(join(tmpdir(), 'api-fetch-'))
  const path = join(dir, 'v.mp4')
  await Bun.write(path, new Uint8Array(10 * 2 ** 20))
  // as nginx: an album gets the page without its upload read, a video goes
  let page = 413
  const methods: string[] = []
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const method = new URL(req.url).pathname.split('/').pop()!
      methods.push(method)
      if (method === 'sendMediaGroup') return new Response(`<html>${page}</html>`, { status: page, headers: { 'content-type': 'text/html' } })
      await req.arrayBuffer()
      return Response.json(sentAs('video'))
    },
  })
  try {
    const api = new Api('1:test', { apiRoot: `http://127.0.0.1:${server.port}`, fetch: apiFetch })
    // the files one by one a byte each: only the album's upload is under test
    const one = sender(api)
    const send = albumSender(api, (dest, kind, _, opts) => one(dest, kind, () => new InputFile(new Uint8Array(1)), opts))
    const sent = await send({ chat: -100 }, items(() => new InputFile(path), 'video', 'video'))
    expect(sent.map((s) => s?.[0])).toEqual(['video', 'video'])
    expect(methods).toEqual(['sendMediaGroup', 'sendVideo', 'sendVideo'])
    // a bad gateway's: the album may have gone out, so not file by file
    page = 502
    methods.length = 0
    await expect(send({ chat: -100 }, items(() => new InputFile(path), 'video', 'video'))).rejects.toBeInstanceOf(HttpError)
    expect(methods).toEqual(['sendMediaGroup'])
  } finally {
    server.stop(true)
    await rm(dir, { recursive: true, force: true })
  }
}, 30_000)

test("apiFetch: an album answered mid-upload, its first file half sent, goes file by file when refused with a web server's HTML 413 page (the cloud Bot API's, over its size), its upload closed at once whether or not the page itself comes, or with a JSON 413 whose body comes after its head; an HTML 5xx page, a reset and a timeout fail it; and every file it opened is closed after", async () => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'api-fetch-'))
  const path = join(dir, 'v.mp4')
  await Bun.write(path, new Uint8Array(10 * 2 ** 20))
  // the album's files: each stream one is read through
  const opened: ReadStream[] = []
  const file = () =>
    new InputFile(() => {
      const s = createReadStream(path)
      opened.push(s)
      return s
    })
  // an answer's head and body
  const reply = (code: number, body: string, type = 'text/html') =>
    [`HTTP/1.1 ${code} X\r\ncontent-type: ${type}\r\ncontent-length: ${body.length}\r\nconnection: close\r\n\r\n`, body] as const
  const html413 = reply(413, '<html>413</html>')
  const json413 = reply(413, JSON.stringify({ ok: false, error_code: 413, description: 'Request Entity Too Large' }), 'application/json')
  // what the server does once 1 MB of an album is in (paused, it reads no
  // more of the upload), and what becomes of the album: it goes file by file,
  // its upload closed as its answer reaches grammY (an HTML 413: refused, so
  // nothing more is read) or still on (the answer's body yet to come); or it
  // fails
  const cases: [string, (s: Socket) => unknown, 'closed' | 'on' | 'fails'][] = [
    // nginx's: the page whole, the connection closed
    ['an HTML 413 page', (s) => s.end(html413.join('')), 'closed'],
    ['an HTML 413 head, its page held back', (s) => s.pause().write(html413[0]), 'closed'],
    [
      'a JSON 413 head, its body once the head reached grammY',
      (s) => {
        s.pause().write(json413[0])
        answered = () => s.end(json413[1])
      },
      'on',
    ],
    ['an HTML 502 page', (s) => s.end(reply(502, '<html>502</html>').join('')), 'fails'],
    ['a reset', (s) => s.resetAndDestroy(), 'fails'],
    ['nothing: a timeout', (s) => s.pause(), 'fails'],
  ]
  let act = cases[0]![1]
  // what the server does once the album's answer has reached grammY
  let answered = () => {}
  const methods: string[] = []
  const sockets = new Set<Socket>()
  const server = createServer((s) => {
    sockets.add(s)
    let method = ''
    let n = 0
    let tail = ''
    s.on('error', () => {}).on('data', (d: Buffer) => {
      if (!method) methods.push((method = /\/(\w+) HTTP/.exec(d.toString('latin1'))![1]!))
      n += d.length
      // a video's (chunked) request is answered once it's all in
      if (method !== 'sendMediaGroup') {
        tail = (tail + d.subarray(-7).toString('latin1')).slice(-7)
        if (tail === '\r\n0\r\n\r\n') s.end(reply(200, JSON.stringify(sentAs('video')), 'application/json').join(''))
      } else if (n >= 2 ** 20 && n - d.length < 2 ** 20) act(s)
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  try {
    const apiRoot = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    // 2 s for the album (the timeout case), and whether grammY's upload
    // stream was closed once apiFetch had the album's answer. The files one by
    // one get grammY's default timeout and a byte each: only the album's
    // upload is under test, and big ones would slow the other tests running
    // at once
    let closed: boolean | undefined
    const api = new Api('1:test', {
      apiRoot,
      timeoutSeconds: 2,
      fetch: async (url: string, init: RequestInit) => {
        const res = await apiFetch(url, init)
        closed = (init.body as unknown as Readable).destroyed
        answered()
        answered = () => {}
        return res
      },
    })
    const one = sender(new Api('1:test', { apiRoot, fetch: apiFetch }))
    const send = albumSender(api, (dest, kind, _, opts) => one(dest, kind, () => new InputFile(new Uint8Array(1)), opts))
    for (const [what, how, then] of cases) {
      act = how
      methods.length = 0
      opened.length = 0
      closed = undefined
      const out = await send({ chat: -100 }, items(file, 'video', 'video')).then(
        (sent) => sent.map((s) => s?.[0]).join(),
        (e) => (e instanceof HttpError ? 'HttpError' : String(e)),
      )
      // the album's first file was open then
      const started = opened.length > 0
      for (let i = 0; i < 100 && opened.some((s) => !s.closed); i++) await Bun.sleep(10)
      const byFile = then !== 'fails'
      expect([what, out, methods, started, byFile && closed, opened.filter((s) => !s.closed).length]).toEqual([
        what,
        byFile ? 'video,video' : 'HttpError',
        byFile ? ['sendMediaGroup', 'sendVideo', 'sendVideo'] : ['sendMediaGroup'],
        true,
        then === 'closed',
        0,
      ])
    }
  } finally {
    for (const s of sockets) s.destroy()
    server.close()
    await rm(dir, { recursive: true, force: true })
  }
}, 30_000)

// floodWait around a fake API call: answer(method, n) is the n-th answer
// overall; calls has each call's method, chat and ms since the start
function flooding(
  answer: (method: string, n: number) => object | Promise<object>,
  retries?: number,
  max?: number,
  gap?: number,
) {
  const start = Date.now()
  const calls: [string, unknown, number][] = []
  const prev = async (method: string, payload?: { chat_id?: unknown }) => {
    calls.push([method, payload?.chat_id, Date.now() - start])
    return answer(method, calls.length)
  }
  const wait = floodWait(retries, max, gap)
  const call = (method: string, payload?: object, signal?: typeof PROGRESS) =>
    wait(prev as never, method as never, payload as never, signal) as Promise<{ ok: boolean }>
  return { call, calls, flooded: wait.flooded }
}

test('floodWait: retries a 429 after retry_after, a bounded number of times', async () => {
  const ok = { ok: true, result: true }
  const once = flooding((_, n) => (n === 1 ? flood(0.2) : ok))
  expect(await once.call('editMessageText', { chat_id: 1 })).toEqual(ok)
  expect(once.calls.length).toBe(2)
  expect(once.calls[1]![2]).toBeGreaterThanOrEqual(190)
  // still flooded after the retries: Telegram's answer goes back as it is
  const always = flooding(() => flood(0.01), 2)
  expect(await always.call('sendMessage', { chat_id: 1 })).toEqual(flood(0.01))
  expect(always.calls.length).toBe(3)
  // a wait longer than max fails at once
  const long = flooding(() => flood(121))
  expect(await long.call('sendVideo', { chat_id: 1 })).toEqual(flood(121))
  expect(long.calls.length).toBe(1)
  // and so does one that would take the waits past max in all: 0.1 + 0.1 s
  // fit in 0.25 s, a third 0.1 s doesn't
  const most = flooding(() => flood(0.1), 5, 0.25)
  expect(await most.call('sendVideo', { chat_id: 1 })).toEqual(flood(0.1))
  expect(most.calls.length).toBe(3)
  // other errors aren't retried
  const bad = { ok: false, error_code: 400, description: 'Bad Request: chat not found' }
  const other = flooding(() => bad)
  expect(await other.call('sendMessage', { chat_id: 1 })).toEqual(bad)
  expect(other.calls.length).toBe(1)
})

test('floodWait: not for getUpdates (grammY waits) or chat actions (stale by then)', async () => {
  for (const method of ['getUpdates', 'sendChatAction']) {
    const f = flooding(() => flood(0.01))
    expect(await f.call(method, { chat_id: 1 })).toEqual(flood(0.01))
    expect(f.calls.length).toBe(1)
  }
})

test("floodWait: a chat's other requests wait out its flood, other chats don't", async () => {
  const f = flooding((_, n) => (n === 1 ? flood(1) : { ok: true, result: true }))
  const sending = f.call('sendVideo', { chat_id: -100 })
  await Bun.sleep(50)
  expect([f.flooded(-100), f.flooded('-100'), f.flooded(-200)]).toEqual([true, true, false])
  const edit = f.call('editMessageText', { chat_id: '-100' }) // the same chat
  const elsewhere = f.call('sendMessage', { chat_id: -200 })
  const inline = f.call('editMessageTextInline', { inline_message_id: 'x' })
  await Promise.all([sending, edit, elsewhere, inline])
  const at = (method: string) => f.calls.filter((c) => c[0] === method).map((c) => c[2])
  expect(at('sendVideo').length).toBe(2)
  expect(at('sendVideo')[1]).toBeGreaterThanOrEqual(990)
  expect(at('editMessageText')[0]).toBeGreaterThanOrEqual(990)
  // at once, with slack for a loaded machine
  expect(at('sendMessage')[0]).toBeLessThan(900)
  expect(at('editMessageTextInline')[0]).toBeLessThan(900)
  // the line is gone with its last request
  expect(f.flooded(-100)).toBe(false)
})

test("floodWait: progress isn't waited out, but the chat's line waits for its flood", async () => {
  const ok = { ok: true, result: true }
  const f = flooding((_, n) => (n === 1 ? flood(0.5) : ok))
  // the status that trips the flood comes back at once
  expect(await f.call('sendMessage', { chat_id: -100 }, PROGRESS)).toEqual(flood(0.5))
  expect(f.flooded(-100)).toBe(true)
  // the video doesn't go into it
  expect(await f.call('sendVideo', { chat_id: -100 })).toEqual(ok)
  expect(f.calls.map((c) => c[0])).toEqual(['sendMessage', 'sendVideo'])
  expect(f.calls[1]![2]).toBeGreaterThanOrEqual(490)
  expect(f.flooded(-100)).toBe(false)
  // with nobody in its line, the flood ends on its own
  const g = flooding(() => flood(0.2))
  await g.call('editMessageText', { chat_id: 1 }, PROGRESS)
  expect(g.flooded(1)).toBe(true)
  await Bun.sleep(600) // slack for a loaded machine
  expect([g.flooded(1), g.calls.length]).toEqual([false, 1])
})

test('floodWait: a burst into a flooded chat goes one at a time, none runs out of retries', async () => {
  // a group's limit, scaled down: one message per 50 ms, and a 429 says how
  // long until the next one (rounded up, as Telegram's whole seconds are)
  let last = -Infinity
  const f = flooding(() => {
    const gap = Date.now() - last
    if (gap < 50) return flood(Math.ceil((50 - gap) / 10) / 100)
    last = Date.now()
    return { ok: true, result: true }
  }, 4)
  // let through together, the last of 8 would need 7 retries
  const sent = await Promise.all([...Array(8)].map(() => f.call('sendVideo', { chat_id: -100 })))
  expect(sent.map((r) => r.ok)).toEqual(Array(8).fill(true))
})

test("floodWait: a slow upload holds the chat's line gap seconds at most", async () => {
  // the video's retry takes 1 s to upload, the line's gap is 0.2 s
  const f = flooding(
    async (method, n) => {
      if (n === 1) return flood(0.1)
      if (method === 'sendVideo') await Bun.sleep(1000)
      return { ok: true, result: true }
    },
    5,
    120,
    0.2,
  )
  const sending = f.call('sendVideo', { chat_id: -100 })
  await Bun.sleep(50)
  expect(f.flooded(-100)).toBe(true)
  await f.call('deleteMessage', { chat_id: -100 })
  // the delete waits out the flood and the gap, not the upload
  const deleted = f.calls.find((c) => c[0] === 'deleteMessage')![2]
  expect(deleted).toBeGreaterThanOrEqual(290)
  expect(deleted).toBeLessThan(900)
  // the flood is over and nobody waits: the chat is back to normal while the
  // upload goes on
  expect(f.flooded(-100)).toBe(false)
  expect((await sending).ok).toBe(true)
})

test('floodWait: a 429 that ends the retries still holds the chat until the flood is over', async () => {
  const ok = { ok: true, result: true }
  const f = flooding((_, n) => (n === 1 ? flood(0.3) : ok), 0)
  expect(await f.call('sendVideo', { chat_id: -100 })).toEqual(flood(0.3))
  expect(f.flooded(-100)).toBe(true)
  // the next request doesn't walk into it
  expect(await f.call('sendMessage', { chat_id: -100 })).toEqual(ok)
  expect(f.calls[1]![2]).toBeGreaterThanOrEqual(290)
  expect(f.flooded(-100)).toBe(false)
})

test("progress: a 429 on it comes back at once and skips the chat's next ones, other errors fail", async () => {
  const wait = floodWait()
  const fake = fakeApi(
    (_, n) => (n === 1 ? flood(1) : { ok: false, error_code: 400, description: 'Bad Request: chat not found' }),
    wait,
  )
  try {
    const signals: unknown[] = []
    const show = (signal: typeof PROGRESS) => {
      signals.push(signal)
      return fake.api.sendMessage(-100, '⏬', undefined, signal)
    }
    await progress(wait.flooded(-100), show)
    // at once: back while the chat is still in the 1 s flood its 429 began,
    // which a wait would have sat out (a bound on the time taken would count
    // the fake server's answer as well, slow on a loaded machine)
    expect(wait.flooded(-100)).toBe(true)
    expect(signals).toHaveLength(1)
    expect(signals[0]).toBe(PROGRESS)
    // skipped while the chat is in that flood
    await progress(wait.flooded(-100), show)
    expect(fake.methods()).toEqual(['sendMessage'])
    // after it, any other error still comes back (the job logs it and goes
    // on: download())
    await Bun.sleep(1100)
    expect(wait.flooded(-100)).toBe(false)
    await expect(progress(wait.flooded(-100), show)).rejects.toMatchObject({ error_code: 400 })
    expect(fake.methods()).toEqual(['sendMessage', 'sendMessage'])
  } finally {
    fake.stop()
  }
})

test('shown: sample aspect ratio and rotation', () => {
  // Instagram's progressive mp4 for the reel in #281
  expect(shown({ width: 1280, height: 720, sample_aspect_ratio: '1:1' })).toEqual({ width: 1280, height: 720 })
  // anamorphic: coded 1080x1440, shown 16:9
  expect(shown({ width: 1080, height: 1440, sample_aspect_ratio: '64:27' })).toEqual({ width: 2560, height: 1440 })
  // unknown aspect = square pixels
  expect(shown({ width: 640, height: 480, sample_aspect_ratio: '0:1' })).toEqual({ width: 640, height: 480 })
  expect(shown({ width: 640, height: 480 })).toEqual({ width: 640, height: 480 })
  // rotation side data (any sign), or the old rotate tag
  expect(shown({ width: 1920, height: 1080, side_data_list: [{ rotation: -90 }] })).toEqual({ width: 1080, height: 1920 })
  expect(shown({ width: 1920, height: 1080, side_data_list: [{ rotation: 180 }] })).toEqual({ width: 1920, height: 1080 })
  expect(shown({ width: 1920, height: 1080, tags: { rotate: '270' } })).toEqual({ width: 1080, height: 1920 })
  expect(shown({ width: 1080, height: 1440, sample_aspect_ratio: '64:27', side_data_list: [{ rotation: 90 }] })).toEqual({ width: 1440, height: 2560 })
  expect(shown(undefined)).toBeUndefined()
  expect(shown({ width: 0, height: 0 })).toBeUndefined()
})

// What sendVideo and the thumbnail get from a real anamorphic, rotated file.
// This test makes nine ffmpeg and ffprobe runs, most one after another: they
// take 0.3 s alone but have run past Bun's default 5 s beside the whole suite
// on a busy runner
test.skipIf(!(Bun.which('ffmpeg') || process.env.CI))('probe and thumbnail: display size of the file', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'probe-'))
  const run = async (args: string[]) => {
    const p = Bun.spawn(['ffmpeg', '-v', 'error', '-y', ...args], { stderr: 'pipe' })
    if (await p.exited) throw new Error(await new Response(p.stderr).text())
  }
  try {
    const flat = join(dir, 'flat.mp4')
    const rot = join(dir, 'rot.mp4')
    // one frame: a probe needs no more
    await run(['-f', 'lavfi', '-i', 'testsrc=s=1080x1440:d=1', '-frames:v', '1', '-vf', 'setsar=64/27', '-c:v', 'mpeg4', flat])
    // -display_rotation came with ffmpeg 6 (Debian bookworm has 5.1): an
    // ffmpeg that doesn't know it makes no rotated file. (Not asked with a
    // spawnSync of `ffmpeg -h full`: that held up every test in this file.)
    const rotates = await run(['-display_rotation', '90', '-i', flat, '-c', 'copy', rot]).then(
      () => true,
      (e: Error) => {
        if (!/display_rotation/.test(e.message)) throw e
        return false
      },
    )
    expect(await probe(flat)).toEqual({ width: 2560, height: 1440 })
    if (rotates) expect(await probe(rot)).toEqual({ width: 1440, height: 2560 })
    expect(await probe(join(dir, 'missing.mp4'))).toBeUndefined()
    const cases = [[flat, { width: 320, height: 180 }], [rot, { width: 180, height: 320 }]] as const
    // both thumbnails at once
    await Promise.all(
      (rotates ? cases : cases.slice(0, 1)).map(async ([file, size], i) => {
        const thumb = join(dir, `thumb${i}.jpg`)
        await run(['-i', file, '-frames:v', '1', '-vf', THUMB, thumb])
        expect(await probe(thumb)).toEqual(size)
      }),
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}, 30_000)

test('unsend: a delete outlasts a long flood wait and server errors, gives up on other errors', async () => {
  const waits: number[] = []
  const pause = async (ms: number) => void waits.push(ms)
  // floodWait gave up on a 300 s wait, then a 502, then it goes through
  const fake = fakeApi((_, n) => (n === 1 ? flood(300) : n === 2 ? { ok: false, error_code: 502, description: 'Bad Gateway' } : { ok: true, result: true }))
  try {
    await unsend(() => fake.api.deleteMessage(1, 2), 6, pause)
    expect(fake.methods()).toEqual(['deleteMessage', 'deleteMessage', 'deleteMessage'])
    expect(waits).toEqual([300_000, 20_000])
  } finally {
    fake.stop()
  }
  // a message that's gone or can't be deleted isn't tried again, nor past tries
  const gone = fakeApi(() => ({ ok: false, error_code: 400, description: 'Bad Request: message to delete not found' }))
  const busy = fakeApi(() => flood(300))
  try {
    await unsend(() => gone.api.deleteMessage(1, 2), 6, pause)
    expect(gone.methods()).toEqual(['deleteMessage'])
    await unsend(() => busy.api.deleteMessage(1, 2), 3, pause)
    expect(busy.methods().length).toBe(3)
  } finally {
    gone.stop()
    busy.stop()
  }
})

test("YTDLP, KEEPALIVE: yt-dlp solves YouTube's JS challenges on Deno alone, not on the Bun it has deprecated (#1299)", () => {
  for (const args of [YTDLP, KEEPALIVE]) {
    expect(args.filter((a) => a === '--js-runtimes' || a === '--no-js-runtimes')).toEqual(['--js-runtimes'])
    expect(args[args.indexOf('--js-runtimes') + 1]).toBe('deno')
  }
})

test("Dockerfile: the image's yt-dlp is the newest nightly when it's built, which a run checks, not a pin that YouTube's player outgrows: a container whose first self-update fails polls on it (#1310)", async () => {
  // the bot's stage, the last one
  const file = (await Bun.file(`${import.meta.dir}/Dockerfile`).text()).split(/^FROM /m).at(-1)!
  const add = file.match(/^ADD .*\/usr\/local\/bin\/yt-dlp$/gm) ?? []
  expect(add).toHaveLength(1)
  expect(add[0]).toContain(' https://github.com/yt-dlp/yt-dlp-nightly-builds/releases/latest/download/yt-dlp_linux ')
  expect(add[0]).not.toContain('--checksum')
  expect(file).toContain(`${add[0]}\nRUN ["yt-dlp", "--version"]`)
})

// selfUpdate with tries resolving to codes in turn (yt-dlp's exit code, null
// when its time limit stopped it) and pauses that pass at once: the first
// try's code, how many tries ran, the pauses and the lines logged
async function updated(codes: (number | null)[], waits?: number[]) {
  let tries = 0
  const paused: number[] = []
  const lines: string[] = []
  const { first, retries } = selfUpdate(
    async () => codes[tries++]!,
    waits,
    async (ms) => void paused.push(ms),
    (line) => void lines.push(line),
  )
  await retries
  return { first: await first, tries, paused, lines }
}

test('selfUpdate: a failed try goes again after each wait in turn until one works, every failure logged', async () => {
  // GitHub's API limit fails the first two tries (yt-dlp exits 100), the third works
  expect(await updated([100, 100, 0], [60_000, 120_000, 240_000])).toEqual({
    first: 100,
    tries: 3,
    paused: [60_000, 120_000],
    lines: ['yt-dlp update failed (100), retry 1/3 in 1 min', 'yt-dlp update failed (100), retry 2/3 in 2 min'],
  })
  // one that works at once needs no retry
  expect(await updated([0])).toEqual({ first: 0, tries: 1, paused: [], lines: [] })
})

test('selfUpdate: by default a failing update is tried again 1, 2, 4, 8, 16 and 32 minutes apart, the last just over an hour after the first, then waits for the next day', async () => {
  const { tries, paused, lines } = await updated(Array(7).fill(100))
  expect(tries).toBe(7)
  expect(paused).toEqual([1, 2, 4, 8, 16, 32].map((m) => m * 60_000))
  expect(paused.reduce((a, b) => a + b)).toBeGreaterThan(60 * 60_000)
  expect(lines).toHaveLength(7)
  expect(lines[0]).toBe('yt-dlp update failed (100), retry 1/6 in 1 min')
  expect(lines[5]).toBe('yt-dlp update failed (100), retry 6/6 in 32 min')
  expect(lines[6]).toBe('yt-dlp update failed (100), next try tomorrow')
})

test('selfUpdate: after a try its time limit stopped, only the last wait and its try are left, and the log says so', async () => {
  // by default the first one that times out gets one more try, 32 minutes later
  expect(await updated([null, 0])).toEqual({
    first: null,
    tries: 2,
    paused: [32 * 60_000],
    lines: ['yt-dlp update timed out, retry 6/6 in 32 min'],
  })
  // the try after it is the last, whatever it ends in
  for (const last of [null, 100])
    expect(await updated([null, last], [60_000, 120_000])).toEqual({
      first: null,
      tries: 2,
      paused: [120_000],
      lines: ['yt-dlp update timed out, retry 2/2 in 2 min', `yt-dlp update ${last ? 'failed (100)' : 'timed out'}, next try tomorrow`],
    })
  // a time-out after a failure skips to the last wait too, and one at the last try ends the update
  expect(await updated([100, null, 100], [60_000, 120_000, 240_000])).toEqual({
    first: 100,
    tries: 3,
    paused: [60_000, 240_000],
    lines: [
      'yt-dlp update failed (100), retry 1/3 in 1 min',
      'yt-dlp update timed out, retry 3/3 in 4 min',
      'yt-dlp update failed (100), next try tomorrow',
    ],
  })
  expect(await updated([100, 100, null], [60_000, 120_000])).toEqual({
    first: 100,
    tries: 3,
    paused: [60_000, 120_000],
    lines: [
      'yt-dlp update failed (100), retry 1/2 in 1 min',
      'yt-dlp update failed (100), retry 2/2 in 2 min',
      'yt-dlp update timed out, next try tomorrow',
    ],
  })
})

test("updateOnce: a try's exit code, or null when its time limit's SIGTERM stopped it; another signal is an exit code", async () => {
  expect(await updateOnce(['sh', '-c', 'exit 100'])).toBe(100)
  expect(await updateOnce(['sh', '-c', 'exit 0'])).toBe(0)
  expect(await updateOnce(['sleep', '5'], 100)).toBeNull()
  // an OOM kill or a crash is a failure to try again soon, not a time-out
  expect(await updateOnce(['sh', '-c', 'kill -KILL $$'])).toBe(137)
})

test('selfUpdate: the first try is over before its retries, which go on meanwhile', async () => {
  let tries = 0
  const resume = Promise.withResolvers<void>()
  const { first, retries } = selfUpdate(async () => (tries++ ? 0 : 100), [60_000], () => resume.promise, () => {})
  // the bot starts polling here, while the retry waits out its minute
  expect(await first).toBe(100)
  await Bun.sleep(10)
  expect(tries).toBe(1)
  resume.resolve()
  await retries
  expect(tries).toBe(2)
})
