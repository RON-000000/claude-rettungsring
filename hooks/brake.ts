import { baseName } from './shell'
import type { Cmd, Place, Read, Word } from './shell'

/** What a command would destroy, as its words alone tell it. The disk is asked later, in probe.ts. */
type Base = { at: Place; isRemote: boolean; /** Commands earlier in the same line that may change files. */ hasWriter: boolean; /** One of them moves things. */ hasMove: boolean }
export type Finding = Base & (
  | { kind: 'rm'; targets: Word[] }
  | { kind: 'find'; args: string[] | undefined; label: string; /** The paths go through a pipe that parts them at blanks. */ isSplit?: boolean }
  | { kind: 'piped'; label: string }
  | { kind: 'push'; how: 'force' | 'lease' | 'mirror' | 'delete'; where: string }
  | { kind: 'reset'; target: Word | undefined }
  | { kind: 'clean'; args: string[] | undefined }
  | { kind: 'discard'; paths: Word[] | 'all'; how: string }
  | { kind: 'branch'; names: Word[] }
  | { kind: 'worktree'; path: Word }
  | { kind: 'rsync'; args: Word[]; to: Word | undefined; isAway: boolean }
  | { kind: 'stash'; how: 'drop' | 'clear' }
  | { kind: 'db'; what: string; isLinked: boolean }
  | { kind: 'sqlfile'; file: Word; label: string }
  | { kind: 'unread' }
)

const text = (w: Word | undefined) => w?.text ?? ''
const RUNNERS = new Set(['npx', 'bunx', 'pnpx'])
const SHOWN = 60
export const short = (s: string, max = SHOWN) => { const one = s.replace(/\s+/g, ' ').trim(); return one.length > max ? `${one.slice(0, max - 1)}…` : one }

/** Commands that change no file, so nothing has to be kept before them. */
const READS = new Set(['ls', 'cat', 'head', 'tail', 'grep', 'egrep', 'fgrep', 'rg', 'pwd', 'echo', 'printf', 'wc', 'which', 'type', 'whereis', 'cut', 'tr', 'uniq', 'diff', 'cmp', 'stat', 'file', 'du', 'df', 'date', 'whoami', 'id', 'uname', 'ps', 'env', 'printenv', 'cd', 'pushd', 'popd', 'test', '[', '[[', 'true', 'false', ':', 'sleep', 'jq', 'tree', 'basename', 'dirname', 'realpath', 'readlink', 'column', 'nl', 'md5', 'shasum', 'sha256sum', 'lsof', 'pgrep', 'exit', 'set', 'export', 'wait', 'command', 'hash', 'seq', 'ping', 'dig', 'less', 'more', 'strings', 'xxd', 'od', 'comm', 'fd', 'kill', 'pkill'])
const GIT_READS = new Set(['status', 'log', 'diff', 'show', 'rev-parse', 'ls-files', 'ls-tree', 'ls-remote', 'blame', 'describe', 'fetch', 'rev-list', 'cat-file', 'grep', 'shortlog', 'merge-base', 'for-each-ref', 'show-ref', 'name-rev', 'count-objects', 'version', 'help'])

type Git = { sub: string; args: Word[]; at: Place; isOdd: boolean }
/** `git -C x -c a=b sub args`, with the folder `-C` names. */
export function gitOf(cmd: Cmd, join: (at: Place, to: Word) => Place): Git {
  let at = cmd.at
  let isOdd = false
  let i = 1
  for (; i < cmd.words.length; i += 1) {
    const w = cmd.words[i] as Word
    if (w.text === '-C') { at = join(at, cmd.words[i + 1] ?? w); i += 1 } else if (w.text === '-c' || w.text === '--config-env') i += 1
    else if (/^--(git-dir|work-tree|namespace)/.test(w.text)) { isOdd = true; if (!w.text.includes('=')) i += 1 } else if (!w.text.startsWith('-')) break
  }
  return { sub: text(cmd.words[i]), args: cmd.words.slice(i + 1), at: isOdd ? { path: undefined, needs: [] } : at, isOdd }
}

const hasFlag = (args: readonly Word[], letter: string, ...long: string[]): boolean => {
  for (const { text: t } of args) {
    if (t === '--') return false
    if (long.some(l => t === l || t.startsWith(`${l}=`))) return true
    if (letter && /^-[A-Za-z]+$/.test(t) && t.slice(1).includes(letter)) return true
  }
  return false
}
const positional = (args: readonly Word[]): Word[] => {
  const cut = args.findIndex(w => w.text === '--')
  return cut < 0 ? args.filter(w => !w.text.startsWith('-')) : [...args.slice(0, cut).filter(w => !w.text.startsWith('-')), ...args.slice(cut + 1)]
}
const after = (args: readonly Word[]): Word[] | undefined => { const cut = args.findIndex(w => w.text === '--'); return cut < 0 ? undefined : args.slice(cut + 1) }

export function isReading(cmd: Cmd): boolean {
  if (cmd.writes.length) return false
  const name = baseName(text(cmd.words[0]))
  if (name === '') return true
  if (name === 'git') {
    const g = gitOf(cmd, at => at)
    if (g.args.some(w => w.text.startsWith('--output'))) return false
    if (g.sub === 'branch' || g.sub === 'remote' || g.sub === 'tag') return g.args.every(w => ['-a', '-r', '-v', '-vv', '--list', '--show-current', '--all'].includes(w.text))
    if (g.sub === 'stash' || g.sub === 'worktree') return ['list', 'show'].includes(text(g.args[0]))
    if (g.sub === 'config') return g.args.some(w => /^(--get|--list|-l)/.test(w.text))
    return GIT_READS.has(g.sub)
  }
  if (name === 'find') return !cmd.words.some(w => /^-(delete|exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls)$/.test(w.text))
  if (name === 'sed') return cmd.words.some(w => w.text === '-n') && !cmd.words.some(w => /^-\w*i|^--in-place/.test(w.text) || /\bw\s/.test(w.text))
  if (name === 'sort') return !hasFlag(cmd.words, 'o', '--output')
  if (name === 'fd') return !cmd.words.some(w => /^(-x|-X|--exec)/.test(w.text))
  if (name === 'xargs') return isReading({ ...cmd, words: xargsOf(cmd) })
  if (name === 'env' || name === 'printenv') return cmd.words.length === 1
  return READS.has(name)
}
/** Whether a whole line can be told to change no file. */
export const isReadOnly = (read: Read): boolean => !read.isBroken && read.cmds.every(isReading)

/** What xargs runs, without its own flags. */
function xargsOf(cmd: Cmd): Word[] {
  let i = 1
  while (i < cmd.words.length && text(cmd.words[i]).startsWith('-')) i += /^-[IJLnPsERSda]$/.test(text(cmd.words[i])) ? 2 : 1
  return cmd.words.slice(i)
}

/** The words of a command that may name something it changes: of a copy only where it goes, not what is merely read. */
export function writtenOf(cmd: Cmd): Word[] {
  const args = cmd.words.slice(1)
  switch (baseName(text(cmd.words[0]))) {
    case 'open': return []
    case 'awk': case 'gawk': return args.some(w => /^(-i|--include|-i?inplace)/.test(w.text)) ? args : []
    case 'cp': case 'ditto': return args.some(w => /^(-t|--target-directory)/.test(w.text)) ? args : positional(args).slice(-1)
    case 'sips': { const at = args.findIndex(w => w.text === '--out' || w.text === '-o'); return at < 0 ? args : args.slice(at + 1, at + 2) }
    case 'ffmpeg': return args.filter((_, i) => text(args[i - 1]) !== '-i')
    default: return args
  }
}

const isFindOption = (t: string) => /^-[HLPEXdsx]+$/.test(t)
/** What a command deletes or moves away whole, projects of their own in it included: words, or the folder it runs in. */
export function goingOf(cmd: Cmd): (Word | Place)[] {
  const name = baseName(text(cmd.words[0]))
  const args = cmd.words.slice(1)
  if (name === 'rm') return hasFlag(args, 'r', '--recursive') || hasFlag(args, 'R') ? positional(args) : []
  if (name === 'mv') return positional(args).slice(0, -1)
  if (name === 'find') {
    if (!args.some((w, i) => w.text === '-delete' || (/^-(exec|execdir|ok|okdir)$/.test(w.text) && baseName(text(args[i + 1])) === 'rm'))) return []
    if (args.some((w, i) => text(args[i - 1]) === '-maxdepth' && Number(w.text) < 2)) return []
    const from = args.findIndex(w => !isFindOption(w.text))
    const to = args.findIndex((w, i) => i >= from && /^[-(!]/.test(w.text))
    const tops = from < 0 ? [] : args.slice(from, to < 0 ? undefined : to)
    return tops.length ? tops : [cmd.at]
  }
  // Only with the flag given twice does git go into other repositories.
  if (name === 'git' && gitOf(cmd, at => at).sub === 'clean' && (args.map(w => (/^-[a-zA-Z]+$/.test(w.text) ? w.text : w.text === '--force' ? 'f' : '')).join('').match(/f/g) ?? []).length > 1) {
    const at = args.findIndex(w => w.text === '-C')
    return at < 0 ? [cmd.at] : args.slice(at + 1, at + 2)
  }
  return []
}

/** `find … | xargs rm`, as the find that would do the deleting itself. */
export function pipedFind(cmd: Cmd): Cmd | undefined {
  if (baseName(text(cmd.words[0])) !== 'xargs' || !cmd.from || baseName(text(cmd.from.words[0])) !== 'find') return undefined
  const inner = xargsOf(cmd)
  if (baseName(text(inner[0])) !== 'rm' || !inner.slice(1).every(w => w.text.startsWith('-') || w.text === '{}')) return undefined
  const words = cmd.from.words.filter(w => !/^-print0?$/.test(w.text))
  return { ...cmd.from, words: [...words, { text: '-delete', isUnknown: false }] }
}

const LOSSES: [RegExp, string][] = [
  [/\bdrop\s+(?:table|schema|database|materialized\s+view|column|owned)\b(?:\s+if\s+exists)?(?:\s+by)?\s*([\w."`]*)/gi, 'DROP'],
  [/\btruncate\b(?:\s+table)?(?:\s+only)?\s*([\w."`]*)/gi, 'TRUNCATE'],
]
/** What a piece of SQL throws away; words in strings and comments do not count. */
export function sqlLosses(sql: string): string[] {
  const clean = sql.replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/'(?:[^']|'')*'/g, "''")
  const out: string[] = []
  for (const [re, name] of LOSSES) for (const m of clean.matchAll(re)) out.push(short(m[0].trim() || name))
  for (const part of clean.split(';')) {
    const m = /\bdelete\s+from\s+(?:only\s+)?([\w."`]+)/i.exec(part)
    if (m && !/\bwhere\b/i.test(part)) out.push(`DELETE FROM ${m[1]} ohne WHERE`)
  }
  return [...new Set(out)]
}

const SQL_TOOLS = new Set(['psql', 'pgcli', 'mysql', 'mariadb', 'sqlite3', 'duckdb', 'turso', 'wrangler'])

function databaseOf(words: readonly Word[], cmd: Cmd, base: Base): Finding[] {
  const line = words.map(w => baseName(w.text)).join(' ')
  const db = (what: string, isLinked = false): Finding[] => [{ ...base, kind: 'db', what, isLinked }]
  const tool = baseName(text(words[0])).replace(/@.*$/, '')
  const args = words.slice(1)
  const has = (...names: string[]) => { const at = args.findIndex(w => w.text === names[0]); return at >= 0 && names.every((n, i) => args[at + i]?.text === n) }
  if (args.some(w => w.text === '--help' || w.text === '-h') && !SQL_TOOLS.has(tool)) return []
  if (tool === 'supabase' && has('db', 'reset')) return db('supabase db reset setzt die Datenbank zurück und löscht alle Daten darin', args.some(w => /^--(linked|db-url)/.test(w.text)))
  if (tool === 'prisma' && has('migrate', 'reset')) return db('prisma migrate reset löscht die Datenbank und legt sie neu an')
  if (tool === 'prisma' && has('db', 'push') && args.some(w => w.text === '--force-reset')) return db('prisma db push --force-reset leert die Datenbank zuerst')
  if (tool === 'prisma' && has('db', 'push') && args.some(w => w.text === '--accept-data-loss')) return db('prisma db push --accept-data-loss nimmt den Verlust von Daten hin')
  if (tool === 'drizzle-kit' && /^push/.test(text(positional(args)[0]))) return db('drizzle-kit push ändert die Datenbank direkt und kann Spalten oder Tabellen löschen')
  if (tool === 'dropdb') return db(`dropdb löscht die Datenbank ${short(text(positional(args).at(-1)))}`.trim())
  if (/\b(db:drop|db:reset|db:migrate:reset|db:purge|db:schema:load)\b/.test(line) && ['rails', 'rake', 'bin', 'bundle', 'sequelize', 'sequelize-cli'].includes(tool)) return db(`${short(line)} löscht oder leert die Datenbank`)
  if ((tool === 'php' || tool === 'artisan') && /\b(migrate:(fresh|refresh|reset)|db:wipe)\b/.test(line)) return db(`${short(line)} löscht alle Tabellen`)
  if (/manage\.py (flush|reset_db)\b/.test(line)) return db(`${short(line)} leert die Datenbank`)
  if (tool === 'redis-cli' && /\bflush(all|db)\b/i.test(line)) return db('redis-cli leert den Speicher von Redis')
  if (!SQL_TOOLS.has(tool)) return []
  const out: Finding[] = []
  const sql: string[] = []
  args.forEach((w, i) => {
    const inline = /^--(?:command|execute|cmd|file)=(.*)$/s.exec(w.text)
    if (/^(-f|--file)$/.test(w.text) && args[i + 1]) out.push({ ...base, kind: 'sqlfile', file: args[i + 1] as Word, label: tool })
    else if (w.text.startsWith('--file=')) out.push({ ...base, kind: 'sqlfile', file: { ...w, text: inline?.[1] ?? '' }, label: tool })
    else if (/^-c./s.test(w.text)) sql.push(w.text.slice(2))
    else sql.push(inline?.[1] ?? w.text)
  })
  if (cmd.stdin) sql.push(cmd.stdin)
  if (cmd.reads) out.push({ ...base, kind: 'sqlfile', file: cmd.reads, label: tool })
  const from = cmd.from
  if (from && ['echo', 'printf'].includes(baseName(text(from.words[0])))) sql.push(from.words.slice(1).map(w => w.text).join(' '))
  if (from && baseName(text(from.words[0])) === 'cat') { if (from.stdin) sql.push(from.stdin); for (const w of from.words.slice(1)) if (!w.text.startsWith('-')) out.push({ ...base, kind: 'sqlfile', file: w, label: tool }) }
  const lost = [...new Set(sql.flatMap(sqlLosses))]
  if (lost.length) out.push({ ...base, kind: 'db', what: `${tool} führt aus: ${lost.slice(0, 5).join(', ')}${lost.length > 5 ? ' und mehr' : ''}`, isLinked: false })
  return out
}

/** Past `npx`, `pnpm exec` and the like, to the tool they start. */
function pastRunner(words: readonly Word[]): Word[] {
  let out = [...words]
  const drop = () => { out = out.slice(1); while (text(out[0]).startsWith('-')) out = out.slice(/^(-p|--package)$/.test(text(out[0])) ? 2 : 1) }
  const name = baseName(text(out[0]))
  if (RUNNERS.has(name)) drop()
  else if (['npm', 'pnpm', 'yarn', 'bun', 'deno'].includes(name)) {
    drop()
    if (['exec', 'dlx', 'x', 'run'].includes(text(out[0]))) drop()
  } else if (['bundle', 'poetry', 'uv', 'pipenv'].includes(name)) { drop(); if (['exec', 'run'].includes(text(out[0]))) drop() }
  return out
}

/** Where a find clause that runs or deletes stands, taken out, so that find only lists. Before a pipe it is what find prints. */
function listingOf(args: readonly Word[], isPiped = false): string[] | undefined {
  if (args.some(w => w.isUnknown || w.isFresh || w.pattern !== undefined)) return undefined
  const out: string[] = []
  let hasDepth = false
  for (let i = 0; i < args.length; i += 1) {
    const t = text(args[i])
    if (t === '-delete') { out.push('-print0'); hasDepth = true } else if (t === '-exec' || t === '-execdir') {
      const end = args.findIndex((w, k) => k > i && (w.text === ';' || (w.text === '+' && args[k - 1]?.text === '{}')))
      if (end < 0 || baseName(text(args[i + 1])) !== 'rm') return undefined
      out.push('-print0')
      i = end
    } else if (/^-(ok|okdir|fprint|fprint0|fprintf|fls|print|print0|printf|ls|files0-from)$/.test(t)) {
      if (!/^-print0?$/.test(t)) return undefined
      if (isPiped) out.push('-print0')
    } else out.push(t)
  }
  if (isPiped && !out.includes('-print0')) {
    const at = out.findIndex(t => (t.startsWith('-') && !isFindOption(t)) || t === '(' || t === '!')
    // Without a print of its own find prints what the whole expression holds true for.
    if (at < 0) out.push('-print0')
    else out.splice(at, out.length, '(', ...out.slice(at), ')', '-print0')
  }
  if (hasDepth) {
    // -delete means -depth, and with it -prune has no say.
    const at = out.findIndex((t, i) => (t.startsWith('-') && !isFindOption(t)) || t === '(' || t === '!' || (i > 0 && t === ','))
    out.splice(at < 0 ? out.length : at, 0, '-depth')
  }
  return out
}

export type Joiner = (at: Place, to: Word) => Place

export function findingsOf(read: Read, src: string, join: Joiner): Finding[] {
  const out: Finding[] = []
  let hasWriter = false
  let hasMove = false
  for (const cmd of read.cmds) {
    const name = baseName(text(cmd.words[0]))
    const base: Base = { at: cmd.at, isRemote: cmd.isRemote, hasWriter, hasMove }
    if (name === 'rm') out.push(...rmOf(cmd.words, base))
    else if (name === 'find') {
      const isRun = cmd.words.some((w, i) => /^-(exec|execdir|ok|okdir)$/.test(w.text) && (baseName(text(cmd.words[i + 1])) === 'rm' || (/^(ba|z)?sh$/.test(baseName(text(cmd.words[i + 1]))) && /\brm\b/.test(cmd.words.slice(i).map(w => w.text).join(' ')))))
      if (isRun || cmd.words.some(w => w.text === '-delete')) out.push({ ...base, kind: 'find', args: listingOf(cmd.words.slice(1)), label: short(cmd.words.map(w => w.text).join(' ')) })
    } else if (name === 'xargs' || name === 'parallel') {
      const inner = name === 'xargs' ? xargsOf(cmd) : cmd.words.slice(1)
      const label = short(`${(cmd.from?.words ?? []).map(w => w.text).join(' ')} | xargs ${inner.map(w => w.text).join(' ')}`)
      const from = pipedFind(cmd) && cmd.from
      const args = from && listingOf(from.words.slice(1), true)
      if (from && args) out.push({ ...base, at: from.at, kind: 'find', args, label, isSplit: !cmd.words.some(w => /^(-0|--null|-\w*0)$/.test(w.text)) })
      else if (baseName(text(inner[0])) === 'rm') out.push({ ...base, kind: 'piped', label })
    } else if (name === 'rsync') out.push(...rsyncOf(cmd.words.slice(1), base))
    else if (name === 'git') out.push(...gitFindings(gitOf(cmd, join), base))
    else out.push(...databaseOf(pastRunner(cmd.words), cmd, base))
    if (!isReading(cmd) && !['mkdir', 'touch', 'rm', 'git', 'xargs'].includes(name)) hasWriter = true
    if (name === 'git' && ['commit', 'checkout', 'switch', 'merge', 'pull', 'rebase', 'reset', 'restore', 'stash', 'apply', 'am', 'cherry-pick', 'mv'].includes(gitOf(cmd, at => at).sub)) hasWriter = true
    if (name === 'mv') hasMove = true
  }
  // A line that could not be read to its end is not let through on the strength of what was read.
  if (read.isBroken && /\brm\s+-\w*[rR]|--force\b|--hard\b|\bclean\s+-\w*f|-delete\b|\b(drop|truncate)\s|\bbranch\s+-D|db\s+reset|migrate\s+reset|drizzle-kit\s+push/i.test(src)) out.push({ at: { path: undefined, needs: [] }, isRemote: false, hasWriter: false, hasMove: false, kind: 'unread' })
  return out
}

function rmOf(words: readonly Word[], base: Base): Finding[] {
  const args = words.slice(1)
  if (!hasFlag(args, 'r', '--recursive') && !hasFlag(args, 'R')) return []
  const targets = positional(args).filter(w => !w.isFresh)
  return targets.length ? [{ ...base, kind: 'rm', targets }] : []
}

const isElsewhere = (w: Word) => /^rsync:\/\/|^[^/:]+:/.test(w.text)
function rsyncOf(args: readonly Word[], base: Base): Finding[] {
  if (!args.some(w => /^--del(ete(-\w+)*)?$/.test(w.text)) || args.some(w => w.text === '--no-delete') || hasFlag(args, 'n', '--dry-run')) return []
  const to = positional(args).at(-1)
  return [{ ...base, kind: 'rsync', args: [...args], to, isAway: to !== undefined && isElsewhere(to) }]
}
/** Words for a dry run that says what it finds, or undefined where one could reach another machine, start a program, write a file or print in a way of its own. */
export function dryRsync(args: readonly Word[]): string[] | undefined {
  if (args.some(w => w.isUnknown || w.isFresh || w.pattern !== undefined) || positional(args).some(isElsewhere)) return undefined
  if (args.some(w => /^-[a-zA-Z]*[eM]|^--(rsh|rsync-path|log-file|write-batch|only-write-batch|read-batch|remote-option|daemon|config|password-file|out-format|log-format|info)/.test(w.text))) return undefined
  const loud = args.map(w => w.text).filter(t => t !== '--quiet').map(t => (/^-[a-zA-Z]+$/.test(t) ? t.replace(/q/g, '') : t)).filter(t => t !== '-')
  return ['--dry-run', '--itemize-changes', ...loud]
}

function gitFindings({ sub, args, at }: Git, from: Base): Finding[] {
  const base = { ...from, at }
  const rest = positional(args)
  if (sub === 'push') {
    if (hasFlag(args, 'n', '--dry-run')) return []
    const where = short(rest.map(w => w.text).join(' '))
    const how = hasFlag(args, 'f', '--force') || rest.slice(1).some(w => w.text.startsWith('+')) ? 'force' : hasFlag(args, '', '--mirror') ? 'mirror' : hasFlag(args, 'd', '--delete') || rest.slice(1).some(w => w.text.startsWith(':')) ? 'delete' : hasFlag(args, '', '--force-with-lease') ? 'lease' : undefined
    return how ? [{ ...base, kind: 'push', how, where }] : []
  }
  if (sub === 'reset') return hasFlag(args, '', '--hard') ? [{ ...base, kind: 'reset', target: rest[0] }] : []
  if (sub === 'clean') {
    if (!hasFlag(args, 'f', '--force') || hasFlag(args, 'n', '--dry-run')) return []
    const isSure = !args.some(w => w.isUnknown || w.isFresh || w.pattern !== undefined)
    const kept = args.map(w => w.text).filter(t => t !== '--force' && t !== '--quiet' && t !== '--interactive').map(t => (/^-[a-zA-Z]+$/.test(t) && !t.startsWith('-e') ? t.replace(/[fqi]/g, '') : t)).filter(t => t !== '-')
    return [{ ...base, kind: 'clean', args: isSure ? kept : undefined }]
  }
  if (sub === 'checkout') {
    const paths = after(args)
    if (paths?.length) return [{ ...base, kind: 'discard', paths, how: 'git checkout' }]
    if (hasFlag(args, 'f', '--force')) return [{ ...base, kind: 'discard', paths: 'all', how: 'git checkout --force' }]
    if (hasFlag(args, 'bB', '--orphan') || args.some(w => /^-[bBt]/.test(w.text) || w.text === '--track' || w.text === '--detach')) return []
    return rest.length && paths === undefined ? [{ ...base, kind: 'discard', paths: rest, how: 'git checkout' }] : []
  }
  if (sub === 'restore') {
    if (hasFlag(args, 'S', '--staged') && !hasFlag(args, 'W', '--worktree')) return []
    if (args.some(w => w.text.startsWith('--pathspec-from-file'))) return [{ ...base, kind: 'discard', paths: 'all', how: 'git restore' }]
    const cut = args.filter((_, i) => !/^(-s|--source)$/.test(text(args[i - 1])))
    return [{ ...base, kind: 'discard', paths: positional(cut), how: 'git restore' }]
  }
  if (sub === 'rm') return hasFlag(args, 'f', '--force') && !hasFlag(args, 'n', '--dry-run', '--cached') ? [{ ...base, kind: 'discard', paths: rest, how: 'git rm' }] : []
  if (sub === 'worktree') {
    const path = positional(args.slice(1))[0]
    return text(args[0]) === 'remove' && hasFlag(args, 'f', '--force') && path ? [{ ...base, kind: 'worktree', path }] : []
  }
  if (sub === 'switch') return hasFlag(args, 'f', '--force', '--discard-changes') ? [{ ...base, kind: 'discard', paths: 'all', how: 'git switch' }] : []
  if (sub === 'branch') return !hasFlag(args, 'r', '--remotes') && (hasFlag(args, 'D') || (hasFlag(args, 'd', '--delete') && hasFlag(args, 'f', '--force'))) ? [{ ...base, kind: 'branch', names: rest }] : []
  if (sub === 'stash' && (text(args[0]) === 'drop' || text(args[0]) === 'clear')) return [{ ...base, kind: 'stash', how: text(args[0]) as 'drop' | 'clear' }]
  return []
}
