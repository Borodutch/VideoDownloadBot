import { InlineKeyboard } from 'grammy'
import { lang } from './i18n'
import { MORE } from './promo'

// /more: the maker's other products, for whoever asks. The lines and buttons
// are copied from Prime Radiant's projects/telegram-bots/promo-targets.json
// (honest, each says it's from the same maker; Voicy is paid, so it's never
// called free): change them there first. A language without a text gets English.
type Texts = { en: [line: string, button: string] } & Record<string, [line: string, button: string]>

const PLAINTEXT: Texts = {
  en: [
    "🔐 From the makers of this bot: Plaintext, an open-source password manager whose server can't read your passwords",
    '🔐 Plaintext: password manager',
  ],
  ru: [
    '🔐 От создателей этого бота: Plaintext, менеджер паролей с открытым кодом, сервер которого не может прочитать ваши пароли',
    '🔐 Plaintext: менеджер паролей',
  ],
  es: [
    '🔐 De los creadores de este bot: Plaintext, un gestor de contraseñas de código abierto cuyo servidor no puede leerlas',
    '🔐 Plaintext: gestor de contraseñas',
  ],
  pt: [
    '🔐 Dos criadores deste bot: Plaintext, um gerenciador de senhas de código aberto cujo servidor não consegue lê-las',
    '🔐 Plaintext: gerenciador de senhas',
  ],
}

const BOTS: Record<string, Texts> = {
  voicybot: {
    en: ['🎙 From the makers of this bot: Voicy turns voice messages into text', '🎙 Our Voicy bot: voice to text'],
    ru: ['🎙 От создателей этого бота: Voicy превращает голосовые сообщения в текст', '🎙 Наш бот Voicy: голосовые в текст'],
    es: ['🎙 De los creadores de este bot: Voicy convierte los mensajes de voz en texto', '🎙 Nuestro bot Voicy: voz a texto'],
    pt: ['🎙 Dos criadores deste bot: o Voicy transforma mensagens de voz em texto', '🎙 Nosso bot Voicy: voz para texto'],
  },
  randymbot: {
    en: ['🎁 From the makers of this bot: Randy runs fair raffles in Telegram groups and channels', '🎁 Randy: raffles in Telegram'],
    ru: ['🎁 От создателей этого бота: Randy честно проводит розыгрыши в группах и каналах Telegram', '🎁 Randy: розыгрыши в Telegram'],
    es: ['🎁 De los creadores de este bot: Randy hace sorteos justos en grupos y canales de Telegram', '🎁 Randy: sorteos en Telegram'],
    pt: ['🎁 Dos criadores deste bot: o Randy faz sorteios justos em grupos e canais do Telegram', '🎁 Randy: sorteios no Telegram'],
  },
  jev_antispam_bot: {
    en: ['🛡 From the makers of this bot: Jev Antispam quietly deletes spam in your groups', '🛡 Jev: antispam for groups'],
    ru: ['🛡 От создателей этого бота: Jev Antispam тихо удаляет спам в ваших группах', '🛡 Jev: антиспам для групп'],
  },
  banofbot: {
    en: ['⚖️ From the makers of this bot: Banofbot lets your group vote to ban a troll', '⚖️ Banofbot: vote bans'],
    ru: ['⚖️ От создателей этого бота: Banofbot даёт группе проголосовать за бан тролля', '⚖️ Banofbot: бан голосованием'],
    pt: ['⚖️ Dos criadores deste bot: o Banofbot deixa o grupo votar para banir um troll', '⚖️ Banofbot: banir por votação'],
  },
  todorant_bot: {
    en: ['✅ From the makers of this bot: Todorant bot turns your Telegram messages into todos and frogs', '✅ Todorant: todos in Telegram'],
    ru: ['✅ От создателей этого бота: бот Todorant превращает ваши сообщения в Telegram в задачи и лягушки', '✅ Todorant: задачи в Telegram'],
    pt: ['✅ Dos criadores deste bot: o bot Todorant transforma suas mensagens no Telegram em tarefas e sapos', '✅ Todorant: tarefas no Telegram'],
  },
  temply_bot: {
    en: ['📋 From the makers of this bot: Temply keeps message templates you can paste into any chat', '📋 Temply: message templates'],
    ru: ['📋 От создателей этого бота: Temply хранит шаблоны сообщений, которые можно вставить в любой чат', '📋 Temply: шаблоны сообщений'],
  },
  check_my_text_bot: {
    en: ['✍️ From the makers of this bot: Check my text checks spelling in your Telegram channel posts', '✍️ Check my text: channel spellcheck'],
    ru: ['✍️ От создателей этого бота: Check my text проверяет орфографию в постах вашего Telegram-канала', '✍️ Check my text: орфография канала'],
  },
}

// The answer to /more: a line and a button each, Plaintext (at url, promo.ts's
// more()) first, then the bots, whose /start reports the payload
export function more(code: string | undefined, url: string) {
  const l = lang(code).split('-')[0]!
  const all: [Texts, string][] = [
    [PLAINTEXT, url],
    ...Object.entries(BOTS).map(([bot, texts]): [Texts, string] => [texts, `https://t.me/${bot}?start=${MORE}-a-vdb`]),
  ]
  const rows = all.map(([texts, link]) => [...(texts[l] ?? texts.en), link] as const)
  return {
    text: rows.map(([line]) => line).join('\n\n'),
    keyboard: InlineKeyboard.from(rows.map(([, button, link]) => [InlineKeyboard.url(button, link)])),
  }
}
