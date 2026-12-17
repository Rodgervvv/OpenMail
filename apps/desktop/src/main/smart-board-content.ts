import type { Message } from '../shared/settings'
import type { SmartBoardItem } from '../shared/smart-boards'

const CUTOFF =
  /之前|前[回提完发确交定付]|前(?:[。，！,.\s]|$)|最晚|截止|(?:\bby\b|\bbefore\b|\bdue\b|\bdeadline\b)/i
const ACTION = /请|麻烦|需要你|能否|方便.*[吗？]|could you|can you|please|let me know|would you/i
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
const CHINESE_DIGITS = '零一二三四五六七八九'

function chineseHour(value: string): number {
  if (/^\d+$/.test(value)) return Number(value)
  if (!value.includes('十')) return CHINESE_DIGITS.indexOf(value)
  const [tens, units] = value.split('十')
  return (
    (tens ? CHINESE_DIGITS.indexOf(tens) : 1) * 10 + (units ? CHINESE_DIGITS.indexOf(units) : 0)
  )
}

function deadlineOnLine(line: string, received: Date): SmartBoardItem['deadline'] {
  if (!CUTOFF.test(line)) return null

  const date = new Date(received)
  const explicit = line.match(/(?:(\d{4})[-/年])?(\d{1,2})[-/月](\d{1,2})(?:日|号|\b)/)
  const relative = line.match(/今天|今日|明天|明日|后天|\btoday\b|\btomorrow\b/i)?.[0].toLowerCase()
  const chineseWeekday = line.match(/(?:周|星期)([一二三四五六日天])/)?.[1]
  const englishWeekday = line.match(
    /\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i
  )?.[1]

  if (explicit) {
    const year = explicit[1] ? Number(explicit[1]) : received.getFullYear()
    const month = Number(explicit[2]) - 1
    const day = Number(explicit[3])
    date.setFullYear(year, month, day)
    if (date.getMonth() !== month || date.getDate() !== day) return null
  } else if (relative) {
    const offset = relative === '后天' ? 2 : /明|tomorrow/.test(relative) ? 1 : 0
    date.setDate(date.getDate() + offset)
  } else if (chineseWeekday || englishWeekday) {
    const day = chineseWeekday
      ? '日一二三四五六'.indexOf(chineseWeekday === '天' ? '日' : chineseWeekday)
      : WEEKDAYS.indexOf(englishWeekday?.toLowerCase() ?? '')
    date.setDate(date.getDate() + ((day - date.getDay() + 7) % 7))
  } else {
    return null
  }

  const clock = line.match(/\b(\d{1,2}):(\d{2})(?:\s*(am|pm))?/i)
  const chineseClock = line.match(
    /(凌晨|早上|上午|中午|下午|傍晚|晚上)?\s*(\d{1,2}|[一二三四五六七八九十]{1,3})(?:点|時|时)(?:([0-5]?\d)分|(半))?/
  )
  const hours = clock ? Number(clock[1]) : chineseClock ? chineseHour(chineseClock[2]) : 23
  const minutes = clock
    ? Number(clock[2])
    : chineseClock
      ? chineseClock[4]
        ? 30
        : Number(chineseClock[3] ?? 0)
      : 59
  const meridiem = clock?.[3]?.toLowerCase() ?? chineseClock?.[1]
  const isPm = meridiem !== undefined && /pm|中午|下午|傍晚|晚上/.test(meridiem)
  const isAm = meridiem !== undefined && /am|凌晨|早上|上午/.test(meridiem)
  const fullHours = isPm && hours < 12 ? hours + 12 : isAm && hours === 12 ? 0 : hours
  if (fullHours < 0 || fullHours > 23 || minutes > 59) return null
  date.setHours(fullHours, minutes, 0, 0)
  return { at: date.getTime(), dateOnly: !clock && !chineseClock }
}

/** Use explicit dates and a source quote, without inventing deadlines from an AI summary. */
export function actionDetails(
  message: Message,
  body: string
): Pick<SmartBoardItem, 'deadline' | 'evidence'> {
  const received = new Date(message.date)
  const lines = [message.subject ?? '', ...body.split(/\r?\n|(?<=[。！？])\s*/)]
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('>'))
  let evidence: string | null = null
  for (const line of lines) {
    const deadline = deadlineOnLine(line, received)
    if (deadline) return { deadline, evidence: line.slice(0, 320) }
    if (evidence === null && ACTION.test(line)) evidence = line.slice(0, 320)
  }
  return { deadline: null, evidence }
}

const TIME_UNIT = /^(秒|s)/i
const HOUR_UNIT = /^(小时|小時|h)/i

export function verificationDetails(
  message: Message,
  body: string
): NonNullable<SmartBoardItem['verification']> {
  const name = message.from?.name?.trim()
  const domain = message.from?.address.split('@').pop()
  const platform =
    name && !/^(?:no[ -]?reply|support|verification|安全中心|验证码)$/i.test(name)
      ? name
      : (domain ?? null)
  const source = [message.subject, body].join('\n')
  const duration =
    source.match(
      /(?:有效期(?:为|為|是)?|(?:expires?|valid)\s+(?:in|for)|validity[:：]?)\s*(\d{1,3})\s*(秒|分钟|分鐘|分|小时|小時|seconds?|minutes?|hours?)/i
    ) ??
    source.match(
      /(\d{1,3})\s*(秒|分钟|分鐘|分|小时|小時)\s*(?:内|內|后|後)\s*(?:有效|过期|過期|失效)/
    )
  if (!duration) return { platform, expiresAt: null }
  const unit = duration[2]
  const seconds = TIME_UNIT.test(unit) ? 1 : HOUR_UNIT.test(unit) ? 3600 : 60
  return { platform, expiresAt: message.date + Number(duration[1]) * seconds * 1000 }
}

export function pendingGroup(
  message: Message,
  category: string,
  account: string
): 'work' | 'personal' | 'other' {
  const labels = [category, account].join(' ')
  const work = /工作|公司|客户|商务|项目|\bwork\b|\bbusiness\b|\bclients?\b/i
  const personal = /个人|私人|家庭|家长|学校|\bpersonal\b|\bfamily\b|\bschool\b/i
  if (work.test(labels)) return 'work'
  if (personal.test(labels)) return 'personal'
  const preview = [message.subject, message.aiSummary, message.snippet].join(' ')
  if (
    work.test(preview) ||
    /报价|交付|合同|评审|会议|\bquote\b|\bproposal\b|\breview\b/i.test(preview)
  )
    return 'work'
  if (personal.test(preview) || /回执|亲子|周末活动|\brsvp\b/i.test(preview)) return 'personal'
  return 'other'
}
