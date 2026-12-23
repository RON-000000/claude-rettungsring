import type { EngineInterface } from 'claude-code'

import type { Change, Plan } from '../types'
import { dirOf, fold, foreignOf, inside, isHeavy, isPrivate, isPruned, join, MARKERS, nameOf, PRUNED, relative, resolve, under } from './paths'
import type { Places, Unit } from './units'

/**
 * The states of one unit, in a git directory of our own beside Claude's settings. The person's repository is
 * never written to: every git call here names our directory, our index and no configuration but its own.
 */
export type Vault = { dir: string; root: string; kind: Unit['kind'] }
export const LIMITS = { files: 8000, raw: 60_000, one: 5 * 1024 * 1024, extra: 25 * 1024 * 1024, all: 200 * 1024 * 1024, vaultKb: 1024 * 1024, totalKb: 2 * 1024 * 1024, stands: 50 }
const HOUR = 3_600_000
/** How the files were listed: all of them, without those git ignores, or only the ones at hand. */
export type Mode = 'ganz' | 'git' | 'einzeln'
const RULES = 1
/** What is noted with the state before a turn. `absent` are paths known not to have been there, `tight` files that nobody else may read. */
export type Before = { v: number; at: number; prompt: string; kind: 'zug' | 'rettung'; session: string; mode: Mode; hasHoles: boolean; absent: string[]; tight: string[]; notes: string[] }
export type After = { at: number; files: number; tooBig: string[]; notes: string[] }
export type Kept = { id: string; before: Before; after?: After }
type Listing = { files: string[]; blind: string[]; big: string[]; tight: string[]; shut: string[]; /** Projects of their own below; the outermost of each. */ projects: string[]; hasHoles: boolean; secrets: number; nested: number; heavy: number; over: string }

const UNSET = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE', 'GIT_CONFIG', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_SYSTEM', 'GIT_CEILING_DIRECTORIES', 'GIT_PREFIX', 'GIT_ATTR_SOURCE', 'GIT_LITERAL_PATHSPECS', 'GIT_GLOB_PATHSPECS', 'GIT_NOGLOB_PATHSPECS', 'GIT_ICASE_PATHSPECS', 'GIT_EXTERNAL_DIFF', 'GIT_DIFF_OPTS', 'GIT_TRACE', 'GIT_DEFAULT_HASH'].flatMap(name => ['-u', name])
const ENV = { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C', GIT_AUTHOR_NAME: 'Rettungsring', GIT_AUTHOR_EMAIL: 'rettungsring@localhost', GIT_COMMITTER_NAME: 'Rettungsring', GIT_COMMITTER_EMAIL: 'rettungsring@localhost' }
const OWN = ['core.bare=false', 'core.hooksPath=/dev/null', 'core.fsmonitor=false', 'core.untrackedCache=false', 'core.autocrlf=false', 'core.safecrlf=false', 'core.excludesFile=/dev/null', 'core.attributesFile=/dev/null', 'core.fileMode=true', 'core.symlinks=true', 'core.ignoreCase=false', 'core.precomposeUnicode=false', 'core.quotePath=false', 'core.fsync=none', 'core.compression=1', 'core.logAllRefUpdates=false', 'core.splitIndex=false', 'commit.gpgSign=false', 'gc.auto=0', 'maintenance.auto=false'].flatMap(c => ['-c', c])
// Above any .gitattributes in the project, so that no line end, filter or encoding changes a byte.
const ATTRIBUTES = '* !text -text !eol !crlf -ident -filter -working-tree-encoding !diff !merge\n'

export class GitError extends Error {}
type Opts = { index?: string; stdin?: string; timeoutMs?: number; cwd?: string; isTight?: boolean }

async function tryGit($: EngineInterface, v: Vault, args: string[], o: Opts = {}) {
  const lead = o.isTight ? ['sh', '-c', 'umask 077; exec "$@"', 'sh'] : []
  // What only concerns the store is not to fail where the folder above the project is gone as well.
  return $.process.run([...lead, 'env', ...UNSET, 'git', ...OWN, '--git-dir', v.dir, '--work-tree', o.cwd ?? v.root, ...args], { cwd: o.cwd ?? v.root, timeoutMs: o.timeoutMs ?? 20_000, env: { ...ENV, GIT_INDEX_FILE: o.index ?? `${v.dir}/index-none` }, ...(o.stdin !== undefined ? { stdin: o.stdin } : {}) })
}
async function git($: EngineInterface, v: Vault, args: string[], o: Opts = {}): Promise<string> {
  const out = await tryGit($, v, args, o)
  if (out.exitCode !== 0) throw new GitError(`git ${args[0]}: ${out.stderr.trim().slice(0, 300)}`)
  if (out.isStdoutTruncated) throw new GitError(`git ${args[0]}: too much output`)
  return out.stdout
}
const lines0 = (text: string) => text.split('\0').filter(Boolean)
const list0 = (paths: readonly string[]) => (paths.length ? `${paths.join('\0')}\0` : '')

export async function hashOf(text: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
  return [...bytes.slice(0, 8)].map(b => b.toString(16).padStart(2, '0')).join('')
}
export async function vaultOf(base: string, unit: Unit): Promise<Vault> {
  return { dir: `${base}/${await hashOf(unit.root)}`, root: unit.root, kind: unit.kind }
}
/** Which folders get a vault: 2 leaves out throwaway folders and those of the system. */
const PLACES = 2
/** Only ever a folder of ours: the one kind of path this mod removes whole. */
const isOurs = (dir: string) => /\/krabben\/rettungsring\/[0-9a-f]{16}$/.test(dir)

/** Makes the git directory, readable to nobody else. Doing it twice, or in two sessions at once, does no harm. */
export async function openVault($: EngineInterface, v: Vault): Promise<void> {
  const note = `${JSON.stringify({ root: v.root, kind: v.kind, v: PLACES })}\n`
  const known = await $.fs.read(`${v.dir}/ort.json`).catch(() => undefined)
  if (known !== undefined) {
    // One from before is in use again, so the clean-up of the old ones is not to take it.
    if (!String(known).includes(`"v":${PLACES}`)) await $.fs.write(`${v.dir}/ort.json`, note)
    return
  }
  const script = 'umask 077; mkdir -p "$1/info" && shift && exec "$@"'
  const make = ['env', ...UNSET, 'git', 'init', '-q', '--bare', '--template=', v.dir]
  // Two sessions may make it in the same moment; the one that finds it locked asks again.
  let out = await $.process.run(['sh', '-c', script, 'sh', v.dir, ...make], { env: ENV, timeoutMs: 10_000 })
  for (let tries = 0; out.exitCode !== 0 && tries < 4; tries += 1) out = await $.process.run(['sh', '-c', `sleep 0.2; ${script}`, 'sh', v.dir, ...make], { env: ENV, timeoutMs: 10_000 })
  if (out.exitCode !== 0) throw new GitError(`git init: ${out.stderr.trim().slice(0, 300)}`)
  await $.fs.write(`${v.dir}/info/attributes`, ATTRIBUTES)
  await $.fs.write(`${v.dir}/ort.json`, note)
}

/** `isOld`: made when folders of the system and throwaway ones were still kept whole. */
export async function allVaults($: EngineInterface, base: string): Promise<(Vault & { isOld: boolean })[]> {
  const dirs = (await $.fs.list(base).catch(() => [])).filter(e => e.kind === 'dir' && isOurs(join(base, e.name)))
  const all = await Promise.all(dirs.map(async e => {
    try {
      const { root, kind, v } = JSON.parse(await $.fs.read(join(base, `${e.name}/ort.json`))) as Vault & { v?: number }
      return typeof root === 'string' && root.startsWith('/') ? { dir: join(base, e.name), root, kind, isOld: v !== PLACES } : undefined
    } catch {
      return undefined
    }
  }))
  return all.filter(v => v !== undefined)
}

const find = (paths: string[], skip: string[], isTight = false): string[] => [
  'find', ...paths.map(p => (p === '' ? '.' : `./${p}`)), '-xdev',
  '-name', '.git', ...(isTight ? [] : ['-print0']), '-prune', '-o',
  '-type', 'd', '(', ...PRUNED.flatMap((name, i) => [...(i ? ['-o'] : []), '-name', name]), ')', '-prune', '-o',
  ...skip.flatMap(p => ['-path', `./${p.replace(/[\\*?[\]]/g, '\\$&')}`, '-prune', '-o']),
  // A file over the limit comes twice in a row: that is how it is told apart in one pass.
  ...(isTight ? ['-type', 'f', '!', '-perm', '-044', '-print0'] : ['(', '-type', 'f', '-o', '-type', 'l', ')', '-print0', '-type', 'f', '-size', `+${LIMITS.one}c`, '-print0']),
]

/** Takes what find printed apart: files to keep, and the blind spots nothing may be concluded about. */
export function sortOut(out: string, opts: { isPlain: boolean; skipped: string[] }): Listing {
  const raw = out.split('\0').filter(Boolean).map(p => p.replace(/^\.\//, '')).filter(p => p !== '.')
  const l: Listing = { files: [], blind: [...opts.skipped], big: [], tight: [], shut: [], projects: [], hasHoles: false, secrets: 0, nested: opts.skipped.length, heavy: 0, over: '' }
  const big = new Set<string>()
  const nested: string[] = []
  const names: string[] = []
  raw.forEach((path, i) => {
    if (path === raw[i - 1]) big.add(path)
    else if (nameOf(`/${path}`) === '.git') { if (path !== '.git') nested.push(path.slice(0, -5)) } else {
      if (opts.isPlain && path.includes('/') && MARKERS.has(nameOf(path).toLowerCase())) nested.push(path.slice(0, path.lastIndexOf('/')))
      names.push(path)
    }
  })
  const isNested = under(nested)
  l.nested += new Set(nested).size
  l.blind.push(...nested)
  l.projects = [...new Set([...opts.skipped, ...nested])].filter((p, _, all) => !all.some(q => q !== p && inside(q, p)))
  for (const path of names) {
    if (isNested(path)) continue
    // A name that is no UTF-8 came through damaged and could not be found again.
    if (path.includes('\uFFFD')) l.hasHoles = true
    else if (isPrivate(path)) l.secrets += 1
    else if (isHeavy(path)) l.heavy += 1
    else if (big.has(path)) { l.big.push(path); l.blind.push(path) } else l.files.push(path)
  }
  return l
}

/** Lists the files below some paths of the unit. `over` says why the list is not to be used. */
async function listing($: EngineInterface, v: Vault, tops: string[], base: string): Promise<Listing> {
  const isWholeUnit = tops.length === 1 && tops[0] === ''
  const isPlain = isWholeUnit && v.kind === 'ordner'
  const skipped: string[] = []
  if (inside(v.root, base)) skipped.push(relative(v.root, base))
  if (isPlain) {
    // In a folder of many projects the projects are left out before find walks into them.
    const children = (await $.fs.list(v.root).catch(() => [])).filter(e => e.kind === 'dir').slice(0, 400)
    await Promise.all(children.map(async e => {
      const inner = await $.fs.list(join(v.root, e.name)).catch(() => [])
      if (inner.some(x => x.name === '.git' || MARKERS.has(x.name.toLowerCase()))) skipped.push(e.name)
    }))
  }
  const empty = (over: string): Listing => ({ files: [], blind: [], big: [], tight: [], shut: [], projects: [], hasHoles: true, secrets: 0, nested: 0, heavy: 0, over })
  const [out, tight] = await Promise.all([
    $.process.run(find(tops, skipped), { cwd: v.root, timeoutMs: 6000, env: { LC_ALL: 'C' } }).catch(() => undefined),
    $.process.run(find(tops, skipped, true), { cwd: v.root, timeoutMs: 6000, env: { LC_ALL: 'C' } }).catch(() => undefined),
  ])
  if (!out) return empty('Der Ordner ist zu gross zum Durchsehen')
  if (out.isStdoutTruncated) return empty('Der Ordner hat zu viele Dateien')
  const l = sortOut(out.stdout, { isPlain, skipped })
  l.projects = l.projects.filter(p => !inside(base, join(v.root, p)) && !inside(join(v.root, p), base))
  l.tight = lines0(tight?.stdout ?? '').map(p => p.replace(/^\.\//, '')).slice(0, 20_000)
  if (l.files.length > LIMITS.raw) return empty('Der Ordner hat zu viele Dateien')
  for (const line of out.stderr.split('\n').filter(Boolean)) {
    const path = /^find: [‘'"]?\.\/(.*?)['’"]?: (Permission denied|Operation not permitted)$/.exec(line)?.[1]
    if (path) { l.blind.push(path); l.shut.push(path) }
    else l.hasHoles = true
  }
  if (l.files.length > LIMITS.files) l.over = `Mehr als ${LIMITS.files} Dateien`
  else if (l.files.length > LIMITS.all / LIMITS.one && (await bytesOf($, v, l.files)) > LIMITS.all) l.over = `Mehr als ${LIMITS.all / 1024 / 1024} MB`
  return l
}

async function bytesOf($: EngineInterface, v: Vault, files: string[]): Promise<number> {
  const out = await $.process.run(['sh', '-c', 'case "$(uname)" in Linux) exec xargs -0 stat -c %s --;; *) exec xargs -0 stat -f %z --;; esac'], { cwd: v.root, stdin: list0(files.map(f => `./${f}`)), timeoutMs: 6000, env: { LC_ALL: 'C' } }).catch(() => undefined)
  return out ? out.stdout.split('\n').reduce((sum, line) => sum + (Number(line) || 0), 0) : Number.POSITIVE_INFINITY
}

/** The person's own git says which files it ignores; it only reads. */
async function withoutIgnored($: EngineInterface, v: Vault, l: Listing): Promise<Listing | undefined> {
  if (v.kind !== 'git' || l.hasHoles) return undefined
  const out = await $.process.run(['git', '--no-optional-locks', '-c', 'core.fsmonitor=false', '-C', v.root, 'ls-files', '-o', '-i', '--exclude-standard', '--directory', '-z'], { timeoutMs: 6000, env: { GIT_OPTIONAL_LOCKS: '0' } }).catch(() => undefined)
  if (out?.exitCode !== 0 || out.isStdoutTruncated) return undefined
  const ignored = lines0(out.stdout).map(p => p.replace(/\/$/, ''))
  if (ignored.length > 20_000) return undefined
  const isIgnored = under(ignored)
  const files = l.files.filter(p => !isIgnored(p))
  if (files.length > LIMITS.files || (await bytesOf($, v, files)) > LIMITS.all) return undefined
  return { ...l, files, blind: [...l.blind, ...ignored], over: '' }
}

type Entry = { mode: string; sha: string }
/** The files of an index or a tree, by path. */
function entriesOf(out: string, isTree: boolean): Map<string, Entry> {
  const all = new Map<string, Entry>()
  for (const line of lines0(out)) {
    const m = isTree ? /^(\d+) \w+ ([0-9a-f]+)\t(.*)$/s.exec(line) : /^(\d+) ([0-9a-f]+) \d\t(.*)$/s.exec(line)
    if (m) all.set(m[3] as string, { mode: m[1] as string, sha: m[2] as string })
  }
  return all
}
async function ofIndex($: EngineInterface, v: Vault, index: string) { return entriesOf(await git($, v, ['ls-files', '-s', '-z'], { index, cwd: v.dir }), false) }
async function ofTree($: EngineInterface, v: Vault, tree: string) { return entriesOf(await git($, v, ['ls-tree', '-r', '-z', '--full-tree', tree], { cwd: v.dir }), true) }
async function hasRoot($: EngineInterface, v: Vault) { return (await $.fs.stat(v.root).catch(() => undefined))?.kind === 'dir' }

async function drop($: EngineInterface, v: Vault, index: string, paths: string[]): Promise<void> {
  if (paths.length) await git($, v, ['update-index', '--force-remove', '-z', '--stdin'], { index, stdin: list0(paths) })
}

/**
 * Brings the index to exactly these files as they are on the disk; one that is gone or cannot be read is left out.
 * Unchanged ones are known by their time and size and are not read again.
 */
async function stage($: EngineInterface, v: Vault, index: string, paths: readonly string[], timeoutMs = 10_000): Promise<{ entries: Map<string, Entry>; failed: string[] }> {
  if (!(await hasRoot($, v))) {
    await git($, v, ['read-tree', '--empty'], { index, cwd: v.dir })
    return { entries: new Map(), failed: [] }
  }
  const failed: string[] = []
  let left = [...new Set(paths)]
  const wanted = new Set(left)
  const known = await ofIndex($, v, index).catch(async () => {
    await $.process.run(['rm', '-f', '--', index, `${index}.lock`])
    return new Map<string, Entry>()
  })
  await drop($, v, index, [...known.keys()].filter(p => !wanted.has(p)))
  for (let tries = 0; left.length; tries += 1) {
    const out = await tryGit($, v, ['update-index', '--add', '--remove', '--replace', '-z', '--stdin'], { index, stdin: list0(left), timeoutMs })
    if (out.exitCode === 0) break
    const bad = /Unable to process path ([\s\S]*?)\n?$/.exec(out.stderr)?.[1]
    if (bad === undefined || !wanted.has(bad) || tries >= 25) throw new GitError(`git update-index: ${out.stderr.trim().slice(0, 300)}`)
    failed.push(bad)
    wanted.delete(bad)
    left = left.filter(p => p !== bad)
  }
  await drop($, v, index, failed.filter(p => known.has(p)))
  const entries = await ofIndex($, v, index)
  // A folder that became a repository would go in as a mere reference to it.
  const links = [...entries].filter(([, e]) => e.mode === '160000').map(([p]) => p)
  await drop($, v, index, links)
  for (const p of links) entries.delete(p)
  // Git passes over a name it does not like with a mere remark; such a file is not kept, and that has to show.
  const missing = [...wanted].filter(p => !entries.has(p))
  const there = await Promise.all(missing.map(p => $.fs.stat(join(v.root, p)).catch(() => undefined)))
  return { entries, failed: [...new Set([...failed, ...links, ...missing.filter((_, i) => there[i] !== undefined)])] }
}

async function writeTree($: EngineInterface, v: Vault, index: string) { return (await git($, v, ['write-tree'], { index, cwd: v.dir })).trim() }
async function commit($: EngineInterface, v: Vault, tree: string, note: Before | After) { return (await git($, v, ['commit-tree', tree], { stdin: JSON.stringify(note), cwd: v.dir })).trim() }
async function setRef($: EngineInterface, v: Vault, name: string, sha: string) { return git($, v, ['update-ref', name, sha], { cwd: v.dir }) }
const refOf = (id: string, what: 'vor' | 'nach' | 'blind') => `refs/states/${id}/${what}`

/** Stages, and once more from nothing where the index speaks of objects that a clean-up took away. */
async function treeOf($: EngineInterface, v: Vault, index: string, paths: readonly string[]): Promise<{ tree: string; entries: Map<string, Entry>; failed: string[] }> {
  try {
    const staged = await stage($, v, index, paths)
    return { ...staged, tree: await writeTree($, v, index) }
  } catch (error) {
    await $.process.run(['rm', '-f', '--', index, `${index}.lock`])
    if (!(error instanceof GitError)) throw error
    const staged = await stage($, v, index, paths)
    return { ...staged, tree: await writeTree($, v, index) }
  }
}

/** A state whose turn is still running. */
export const SLOW = 'Das Sichern dauerte zu lange'
export const OUTSIDE = 'Dieser Ordner liegt ausserhalb des Projekts'
export const CROWDED = 'Der Befehl nennt sehr viele Ordner'
export type Open = { v: Vault; id: string; index: string; before: Before; paths: Set<string>; blind: string[]; projects: string[]; tree: string; /** Kept in part only by choice: more is possible once it is worth it. */ isPart: boolean; /** The tool call it was made for. */ call: string }
export const indexOf = (v: Vault, session: string) => `${v.dir}/index-${session}`

function notesOf(l: Listing, mode: Mode, why: string): string[] {
  const n = (count: number, one: string, many: string) => (count === 1 ? one : `${count} ${many}`)
  return [
    ...(mode === 'einzeln' ? [`${why || 'Nicht als Ganzes gesichert'}: gesichert sind nur die Dateien, die Claude bearbeitet oder im Befehl nennt`] : []),
    ...(mode === 'git' ? [`${why}: was Git ignoriert, ist nicht gesichert`] : []),
    ...(l.secrets ? [`${n(l.secrets, '1 Datei', 'Dateien')} mit Schlüsseln, wie .env, wird nie kopiert`.replace(/Dateien (.*) wird/, 'Dateien $1 werden')] : []),
    ...(l.big.length ? [`Über 5 MB, nicht gesichert: ${l.big.slice(0, 3).join(', ')}${l.big.length > 3 ? ` und ${l.big.length - 3} weitere` : ''}`] : []),
    ...(l.shut.length ? [`Nicht lesbar: ${l.shut.slice(0, 3).join(', ')}${l.shut.length > 3 ? ' und mehr' : ''}`] : []),
    ...(l.heavy ? [`${n(l.heavy, '1 Film, Ton oder Archiv ist', 'Filme, Töne oder Archive sind')} nicht gesichert`] : []),
    ...(l.nested ? [`${n(l.nested, '1 eigenes Projekt', 'eigene Projekte')} darin ${l.nested === 1 ? 'wird' : 'werden'} für sich gesichert, sobald Claude dort etwas ändert oder es löscht`] : []),
    ...(l.hasHoles && mode !== 'einzeln' ? ['Ein Teil des Ordners liess sich nicht lesen'] : []),
  ]
}

/** The paths of the unit to keep, and how they were found. */
async function cover($: EngineInterface, v: Vault, base: string, why: string): Promise<{ l: Listing; mode: Mode; notes: string[] }> {
  const none: Listing = { files: [], blind: [], big: [], tight: [], shut: [], projects: [], hasHoles: true, secrets: 0, nested: 0, heavy: 0, over: '' }
  if (v.kind === 'einzeln') return { l: none, mode: 'einzeln', notes: notesOf(none, 'einzeln', 'Dieser Ordner ist zu allgemein') }
  if (why) return { l: none, mode: 'einzeln', notes: notesOf(none, 'einzeln', why) }
  if ((await sizeKb($, v)) > LIMITS.vaultKb * 1.5) return { l: none, mode: 'einzeln', notes: notesOf(none, 'einzeln', 'Der Speicher für dieses Projekt ist voll') }
  const l = await listing($, v, [''], base)
  if (!l.over) return { l, mode: 'ganz', notes: notesOf(l, 'ganz', '') }
  const less = await withoutIgnored($, v, l)
  if (less) return { l: less, mode: 'git', notes: notesOf(less, 'git', l.over) }
  return { l: { ...none, projects: l.projects }, mode: 'einzeln', notes: notesOf(none, 'einzeln', l.over) }
}

/** Reads a project into our index ahead of time, so that the first change does not have to wait for it. */
export async function warm($: EngineInterface, v: Vault, session: string, base: string): Promise<void> {
  await openVault($, v)
  const { l, mode } = await cover($, v, base, '')
  if (mode !== 'einzeln') await stage($, v, indexOf(v, session), l.files, 25_000)
}

export async function begin($: EngineInterface, v: Vault, o: { id: string; session: string; base: string; prompt: string; kind: Before['kind']; at: number; call: string; /** Why the unit is not to be kept whole this time, or ''. */ why: string }): Promise<Open> {
  await openVault($, v)
  await beat($, v, o.session, o.id, o.at)
  const index = indexOf(v, o.session)
  let { l, mode, notes } = await cover($, v, o.base, o.why)
  let made: Awaited<ReturnType<typeof treeOf>>
  try {
    made = await treeOf($, v, index, l.files)
  } catch {
    // Too slow or unreadable as a whole: the files at hand are still kept.
    ;({ l, mode, notes } = await cover($, v, o.base, SLOW))
    await $.process.run(['rm', '-f', '--', index, `${index}.lock`])
    made = await treeOf($, v, index, [])
  }
  if (made.failed.length) notes = [...notes, `Nicht lesbar: ${made.failed.slice(0, 3).join(', ')}${made.failed.length > 3 ? ' und mehr' : ''}`]
  const before: Before = { v: RULES, at: o.at, prompt: o.prompt, kind: o.kind, session: o.session, mode, hasHoles: l.hasHoles, absent: [], tight: l.tight.filter(p => made.entries.has(p)), notes }
  const open: Open = { v, id: o.id, index, before, paths: new Set(made.entries.keys()), blind: [...l.blind, ...made.failed], projects: [...l.projects], tree: made.tree, isPart: o.why === OUTSIDE || o.why === CROWDED, call: o.call }
  await save($, open)
  return open
}

async function save($: EngineInterface, o: Pick<Open, 'v' | 'id' | 'before' | 'blind' | 'tree'>): Promise<void> {
  const blob = (await git($, o.v, ['hash-object', '-w', '--stdin'], { stdin: JSON.stringify(o.blind), cwd: o.v.dir })).trim()
  await setRef($, o.v, refOf(o.id, 'blind'), blob)
  await setRef($, o.v, refOf(o.id, 'vor'), await commit($, o.v, o.tree, o.before))
}

/**
 * Adds paths a tool is about to touch, given from the unit's root on. `isExact` is an edit tool, which names a
 * file; a shell line may name a folder too. Returns the folders that are over the limits.
 */
export async function ensure($: EngineInterface, o: Open, paths: string[], isExact: boolean, base: string): Promise<string[]> {
  const over: string[] = []
  const add: string[] = []
  const absent: string[] = []
  const notes: string[] = []
  const tight: string[] = []
  const wasAbsent = under(o.before.absent)
  const isBlind = under(o.blind)
  for (const rel of paths) {
    if (rel === '' || o.paths.has(rel) || wasAbsent(rel) || inside(base, join(o.v.root, rel))) continue
    if (isPrivate(rel) || rel.split('/').some(part => part === '.git')) { if (isPrivate(rel)) notes.push(`${rel} enthält wahrscheinlich Schlüssel und wird nie kopiert`); continue }
    if (!isExact && isPruned(rel)) continue
    const stat = await $.fs.stat(join(o.v.root, rel)).catch(() => undefined)
    if (!stat) {
      if (o.before.mode === 'einzeln' || isPruned(rel) || isBlind(rel)) absent.push(rel)
      continue
    }
    if (stat.kind === 'dir' && !stat.isLink) {
      if (isExact || (o.before.mode !== 'einzeln' && !isBlind(rel))) continue
      const l = await listing($, o.v, [rel], base)
      if (l.over) { notes.push(`${rel}: ${l.over}, nicht gesichert`); o.blind.push(rel); over.push(rel); o.projects.push(...l.projects) } else {
        add.push(...l.files)
        tight.push(...l.tight)
        o.blind.push(...l.blind)
        o.projects.push(...l.projects)
        notes.push(...notesOf(l, 'ganz', '').map(note => `${rel}: ${note}`))
        if (l.hasHoles) o.blind.push(rel)
      }
    } else if (o.before.mode !== 'einzeln' && !isPruned(rel) && !isBlind(rel) && !isHeavy(rel)) continue
    else if (stat.size > LIMITS.extra) notes.push(`${rel} ist über 25 MB und nicht gesichert`)
    else {
      add.push(rel)
      if (stat.kind === 'file' && !stat.isLink) tight.push(...[...(await modesOf($, o.v, [rel]))].filter(([, mode]) => isTightMode(mode)).map(([p]) => p))
    }
  }
  const fresh = add.filter(p => !o.paths.has(p) && !wasAbsent(p))
  if (!fresh.length && !absent.length && !notes.length) return over
  if (fresh.length) {
    const own = `${o.index}.mehr`
    await $.process.run(['rm', '-f', '--', own])
    await git($, o.v, ['read-tree', o.tree], { index: own, cwd: o.v.dir })
    const known = o.paths.size ? await ofIndex($, o.v, own) : new Map<string, Entry>()
    const more = await treeOf($, o.v, `${own}2`, fresh)
    const all = [...more.entries].filter(([p]) => !known.has(p))
    await git($, o.v, ['update-index', '--add', '--replace', '-z', '--index-info'], { index: own, stdin: all.map(([p, e]) => `${e.mode} ${e.sha}\t${p}\0`).join(''), cwd: o.v.dir })
    o.tree = await writeTree($, o.v, own)
    for (const [p] of all) o.paths.add(p)
    o.before = { ...o.before, tight: [...new Set([...o.before.tight, ...tight.filter(p => more.entries.has(p))])] }
    for (const p of more.failed) notes.push(`Nicht lesbar: ${p}`)
    await $.process.run(['rm', '-f', '--', own, `${own}2`])
  }
  o.before = { ...o.before, absent: [...o.before.absent, ...absent].slice(0, 5000), notes: [...new Set([...o.before.notes, ...notes])].slice(0, 30) }
  await save($, o)
  return over
}

/** Writes down with a state what else there is to know about it. */
export async function annotate($: EngineInterface, o: Open, note: string): Promise<void> {
  if (o.before.notes.includes(note)) return
  o.before = { ...o.before, notes: [...o.before.notes, note] }
  await save($, o)
}

/** Says in the vault that a session is at work here; the other sessions read it. */
const STALE = 180_000
const beatOf = (v: Vault, session: string) => `${v.dir}/offen-${session}.json`
export async function beat($: EngineInterface, v: Vault, session: string, id: string, at: number): Promise<void> { await $.fs.write(beatOf(v, session), `${JSON.stringify({ id, at })}\n`) }
export async function release($: EngineInterface, v: Vault, session: string): Promise<void> { await $.process.run(['rm', '-f', '--', beatOf(v, session)]) }
/** The states that sessions are working on right now; without the one named. */
export async function busyIn($: EngineInterface, v: Vault, now: number, except = ''): Promise<string[]> {
  const files = (await $.fs.list(v.dir).catch(() => [])).filter(e => /^offen-\w+\.json$/.test(e.name) && e.name !== `offen-${except}.json`)
  const all = await Promise.all(files.map(async e => {
    try {
      const { id, at } = JSON.parse(await $.fs.read(join(v.dir, e.name))) as { id: string; at: number }
      return Math.abs(now - at) < STALE ? id : ''
    } catch {
      return ''
    }
  }))
  return all.filter(Boolean)
}
/** Whether no session has been at work in a vault lately; its objects may not be under any state yet. */
async function isIdle($: EngineInterface, v: Vault, now: number): Promise<boolean> {
  const files = await $.fs.list(v.dir)
  return !files.some(e => e.name.startsWith('index-') && now - e.mtimeMs < HOUR) && !(await busyIn($, v, now)).length
}

/** The files that belong to a state as they are on the disk now, by the same rules the state was made with. */
async function presentOf($: EngineInterface, v: Vault, index: string, before: Before, blind: string[], keep: Iterable<string>, base: string) {
  const isBlind = under(blind)
  const wasAbsent = under(before.absent)
  const kept = [...keep]
  const keptSet = new Set(kept)
  let found: string[] = []
  let isPartial = before.mode === 'einzeln'
  if (await hasRoot($, v)) {
    if (!isPartial) {
      const l = await listing($, v, [''], base)
      isPartial = Boolean(l.over) && before.mode !== 'git'
      if (l.over && before.mode === 'git') {
        const less = await withoutIgnored($, v, l)
        if (less) found = less.files
        else isPartial = true
      } else if (!l.over) found = l.files
    }
    // What was not there before is looked at by name, wherever it lies.
    const there = (await Promise.all(before.absent.map(async p => ((await $.fs.stat(join(v.root, p)).catch(() => undefined)) ? p : '')))).filter(Boolean)
    if (there.length) found.push(...(await listing($, v, there, base)).files)
  }
  // Found now but unseen then: it may have been there all along, so nothing is said about it.
  const files = found.filter(p => keptSet.has(p) || wasAbsent(p) || !isBlind(p))
  const folded = new Set(files.map(fold))
  const listed = new Set(files)
  // On a Mac a renamed letter case answers to the old name as well; the new name is the true one.
  const still = kept.filter(p => !listed.has(p) && !folded.has(fold(p)))
  const sizes = await Promise.all(still.map(p => $.fs.stat(join(v.root, p)).catch(() => undefined)))
  const tooBig = still.filter((_, i) => (sizes[i]?.size ?? 0) > LIMITS.extra && !sizes[i]?.isLink)
  const made = await treeOf($, v, index, [...files, ...still.filter((_, i) => sizes[i] !== undefined && !tooBig.includes(still[i] as string))])
  // Below a link nothing is the project's own: such a path is gone, not unreadable.
  const isBehindLink = under([...made.entries].filter(([, e]) => e.mode === '120000').map(([p]) => p))
  const unread = [...tooBig, ...(await Promise.all(made.failed.filter(p => !isBehindLink(p)).map(async p => ((await $.fs.stat(join(v.root, p)).catch(() => undefined))?.kind === 'file' ? p : '')))).filter(Boolean)]
  return { ...made, unread, isPartial }
}

const statusOf = { A: 'neu', D: 'gelöscht', M: 'geändert', T: 'geändert' } as const
async function changesOf($: EngineInterface, v: Vault, from: string, to: string): Promise<Change[]> {
  if (from === to) return []
  const parts = lines0(await git($, v, ['diff-tree', '-r', '-z', '--no-renames', '--name-status', from, to], { cwd: v.dir }))
  const out: Change[] = []
  for (let i = 0; i + 1 < parts.length; i += 2) out.push({ status: statusOf[(parts[i] as 'A').slice(0, 1) as 'A'] ?? 'geändert', path: parts[i + 1] as string })
  return out
}

/** Closes a state; one in which nothing changed is dropped. Returns how many files changed. */
export async function finish($: EngineInterface, o: Open, at: number, base: string): Promise<number> {
  const now = await presentOf($, o.v, o.index, o.before, o.blind, o.paths, base)
  const changes = (await changesOf($, o.v, o.tree, now.tree)).filter(c => !(c.status === 'gelöscht' && now.unread.includes(c.path)))
  if (!changes.length) {
    await dropStand($, o.v, o.id)
    return 0
  }
  const notes = now.isPartial && o.before.mode !== 'einzeln' ? ['Danach waren es zu viele Dateien: neue sind hier nicht aufgeführt'] : []
  await setRef($, o.v, refOf(o.id, 'nach'), await commit($, o.v, now.tree, { at, files: changes.length, tooBig: now.unread, notes }))
  await trim($, o.v)
  return changes.length
}

export async function dropStand($: EngineInterface, v: Vault, id: string): Promise<void> {
  await git($, v, ['update-ref', '--stdin'], { cwd: v.dir, stdin: (['vor', 'nach', 'blind'] as const).map(what => `delete ${refOf(id, what)}\n`).join('') })
}

/** All states of a unit, newest first. */
export async function standsOf($: EngineInterface, v: Vault): Promise<Kept[]> {
  const out = await git($, v, ['for-each-ref', '--format=%(refname)%00%(contents)%00', 'refs/states/*/vor', 'refs/states/*/nach'], { cwd: v.dir })
  const parts = out.split('\0')
  const all = new Map<string, { vor?: Before; nach?: After }>()
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const m = /^refs\/states\/([^/]+)\/(vor|nach)$/.exec((parts[i] as string).trim())
    if (!m) continue
    try {
      all.set(m[1] as string, { ...all.get(m[1] as string), [m[2] as string]: JSON.parse(parts[i + 1] as string) })
    } catch { /* A note that cannot be read is no state to offer. */ }
  }
  return [...all].flatMap(([id, s]) => (s.vor ? [{ id, before: s.vor, ...(s.nach ? { after: s.nach } : {}) }] : [])).sort((a, b) => b.before.at - a.before.at || b.id.localeCompare(a.id))
}

async function load($: EngineInterface, v: Vault, id: string) {
  const kept = (await standsOf($, v)).find(s => s.id === id)
  if (!kept) return undefined
  const blind = JSON.parse(await git($, v, ['cat-file', 'blob', refOf(id, 'blind')], { cwd: v.dir })) as string[]
  return { ...kept, blind, entries: await ofTree($, v, refOf(id, 'vor')) }
}

/** What changed in a state's turn; for one that never ended, what is different now. */
export async function changesIn($: EngineInterface, v: Vault, id: string, session: string, base: string): Promise<{ changes: Change[]; to: string; isSince: boolean } | undefined> {
  const s = await load($, v, id)
  if (!s) return undefined
  if (s.after) return { changes: (await changesOf($, v, `${refOf(id, 'vor')}^{tree}`, `${refOf(id, 'nach')}^{tree}`)).filter(c => !(c.status === 'gelöscht' && s.after?.tooBig.includes(c.path))), to: refOf(id, 'nach'), isSince: false }
  const now = await presentOf($, v, indexOf(v, session), s.before, s.blind, s.entries.keys(), base)
  return { changes: (await changesOf($, v, `${refOf(id, 'vor')}^{tree}`, now.tree)).filter(c => !(c.status === 'gelöscht' && now.unread.includes(c.path))), to: now.tree, isSince: true }
}

export async function diffOf($: EngineInterface, v: Vault, id: string, to: string, path: string): Promise<string> {
  return git($, v, ['--literal-pathspecs', 'diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', refOf(id, 'vor'), to, '--', path], { cwd: v.dir }).catch(() => '')
}

type Work = { plan: Plan; mine: Map<string, Entry>; now: Map<string, Entry>; before: Before }
/**
 * What bringing back a state, or one file of it, would do to the disk as it is now. A path is only ever
 * overwritten or deleted when its present content is in our store by then; the rest is listed as blocked.
 */
export async function planOf($: EngineInterface, v: Vault, id: string, only: string, session: string, base: string, isAll = false): Promise<Work | undefined> {
  const s = await load($, v, id)
  if (!s) return undefined
  const later = s.after ? [...(await ofTree($, v, refOf(id, 'nach'))).keys()] : []
  const now = await presentOf($, v, indexOf(v, session), s.before, s.blind, new Set([...s.entries.keys(), ...later]), base)
  const plan: Plan = { vault: v.dir, id, only, token: '', create: [], overwrite: [], remove: [], blocked: [], later: [], isAll }
  const made = new Set(s.after ? later.filter(p => !s.entries.has(p)) : [])
  const wasAbsent = under(s.before.absent)
  // Rules of another version, or a list with holes: then only what this turn is known to have made may go.
  const isSure = s.before.v === RULES && !s.before.hasHoles
  for (const [path, e] of s.entries) {
    if (only && path !== only) continue
    const is = now.entries.get(path)
    if (is && is.sha === e.sha && is.mode === e.mode) continue
    if (now.unread.includes(path)) plan.blocked.push({ path, why: 'lässt sich im jetzigen Zustand nicht sichern' })
    else (is ? plan.overwrite : plan.create).push(path)
  }
  for (const path of now.entries.keys()) if (!s.entries.has(path) && (!only || path === only) && (made.has(path) || wasAbsent(path) || (isSure && s.before.mode !== 'einzeln'))) plan.remove.push(path)
  if (s.after && !only && !isAll) {
    // What only changed after the turn is somebody else's work, or a later turn's: it is named, and left alone unless asked for.
    const own = new Set((await changesOf($, v, `${refOf(id, 'vor')}^{tree}`, `${refOf(id, 'nach')}^{tree}`)).map(c => c.path))
    const keepOwn = (paths: string[]) => { const mine = paths.filter(p => own.has(p)); plan.later?.push(...paths.filter(p => !own.has(p))); return mine }
    plan.create = keepOwn(plan.create)
    plan.overwrite = keepOwn(plan.overwrite)
    plan.remove = keepOwn(plan.remove)
    plan.later?.sort()
  }
  await block($, v, plan)
  plan.token = await hashOf(JSON.stringify([plan.create, plan.overwrite, plan.remove].map(paths => paths.map(p => [p, now.entries.get(p)?.sha, now.entries.get(p)?.mode]))))
  return { plan, mine: s.entries, now: now.entries, before: s.before }
}

/** Takes out what could not be written without touching something that is not in the plan. */
async function block($: EngineInterface, v: Vault, plan: Plan): Promise<void> {
  const going = new Set(plan.remove)
  const goingFolded = new Set(plan.remove.map(fold))
  const isBelowGoing = under(plan.remove)
  const dirs = new Map<string, Promise<string>>()
  const dirState = (dir: string): Promise<string> => {
    if (dir === '') return Promise.resolve('')
    const known = dirs.get(dir)
    if (known) return known
    const found = dirState(dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : '').then(async above => {
      if (above) return above
      const stat = await $.fs.stat(join(v.root, dir)).catch(() => undefined)
      return !stat || (stat.kind === 'dir' && !stat.isLink) || going.has(dir) ? '' : `${dir} ist jetzt kein Ordner mehr`
    })
    dirs.set(dir, found)
    return found
  }
  const check = async (path: string, isNew: boolean): Promise<string> => {
    const above = await dirState(path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '')
    if (above) return above
    // What lies above it now goes first, a link for one: nothing is in the way then.
    if (path.includes('/') && isBelowGoing(path.slice(0, path.lastIndexOf('/')))) return ''
    const stat = await $.fs.stat(join(v.root, path)).catch(() => undefined)
    if (stat?.kind === 'dir' && !stat.isLink) {
      const inner = await $.process.run(['find', `./${path}`, '!', '-type', 'd', '-print0'], { cwd: v.root, timeoutMs: 4000, env: { LC_ALL: 'C' } }).catch(() => undefined)
      const isFree = inner?.exitCode === 0 && !inner.isStdoutTruncated && lines0(inner.stdout).every(p => going.has(p.replace(/^\.\//, '')))
      return isFree ? '' : 'dort liegt jetzt ein Ordner mit anderem Inhalt'
    }
    return isNew && stat && !goingFolded.has(fold(path)) ? 'dort liegt jetzt etwas, das nicht gesichert ist' : ''
  }
  for (const [paths, isNew] of [[plan.create, true], [plan.overwrite, false]] as const) {
    const why = await Promise.all(paths.map(path => check(path, isNew)))
    const free = paths.filter((_, i) => !why[i])
    paths.forEach((path, i) => { if (why[i]) plan.blocked.push({ path, why: why[i] as string }) })
    paths.splice(0, paths.length, ...free)
  }
}

/** Not readable to group and others, as an octal mode says it. */
const isTightMode = (mode: string) => (Number.parseInt(mode, 8) & 0o044) === 0
const chunks = <T,>(all: readonly T[], n: number): T[][] => Array.from({ length: Math.ceil(all.length / n) }, (_, i) => all.slice(i * n, i * n + n))
async function modesOf($: EngineInterface, v: Vault, paths: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  for (const part of chunks(paths, 200)) {
    const ran = await $.process.run(['sh', '-c', 'case "$(uname)" in Linux) exec stat -c %a -- "$@";; *) exec stat -f %Lp -- "$@";; esac', 'sh', ...part.map(p => `./${p}`)], { cwd: v.root, env: { LC_ALL: 'C' } }).catch(() => undefined)
    const modes = ran?.exitCode === 0 ? ran.stdout.trim().split('\n') : []
    if (modes.length === part.length) part.forEach((p, i) => out.set(p, modes[i] as string))
  }
  return out
}

/** Carries out a plan the person has seen. The state it replaces is kept first, as a state of its own. */
export async function restore($: EngineInterface, v: Vault, shown: Plan, o: { id: string; session: string; base: string; at: number }): Promise<{ done: number; failed: string[] } | { changed: Plan } | undefined> {
  const work = await planOf($, v, shown.id, shown.only, o.session, o.base, shown.isAll)
  if (!work) return undefined
  const { plan, mine, now } = work
  if (plan.token !== shown.token) return { changed: plan }
  const hit = [...plan.overwrite, ...plan.remove]
  const all = [...hit, ...plan.create]
  if (!all.length) return { done: 0, failed: [] }

  // The safety copy: exactly what will be overwritten or deleted, and the names of what will appear.
  const index = `${indexOf(v, o.session)}.rettung`
  const treeWith = async (entries: Map<string, Entry>, paths: string[]) => {
    await $.process.run(['rm', '-f', '--', index, `${index}.lock`])
    await git($, v, ['read-tree', '--empty'], { index, cwd: v.dir })
    const info = paths.flatMap(p => { const e = entries.get(p); return e ? [`${e.mode} ${e.sha}\t${p}\0`] : [] })
    if (info.length) await git($, v, ['update-index', '--add', '-z', '--index-info'], { index, stdin: info.join(''), cwd: v.dir })
    return writeTree($, v, index)
  }
  const modes = await modesOf($, v, hit)
  const label = plan.only ? nameOf(`/${plan.only}`) : work.before.prompt
  const before: Before = { v: RULES, at: o.at, prompt: `Vor dem Zurückholen: ${label}`, kind: 'rettung', session: o.session, mode: 'einzeln', hasHoles: true, absent: plan.create, tight: [...modes].filter(([, mode]) => isTightMode(mode)).map(([p]) => p), notes: ['Gesichert ist nur, was das Zurückholen überschrieben oder gelöscht hat'] }
  await save($, { v, id: o.id, before, blind: [], tree: await treeWith(now, hit) })
  if ((await standsOf($, v)).every(s => s.id !== o.id)) throw new GitError('the safety copy is missing')

  if (!(await hasRoot($, v))) await $.process.run(['mkdir', '-p', '--', v.root], { cwd: v.dir })
  for (const part of chunks(plan.remove, 200)) await $.process.run(['rm', '-f', '--', ...part.map(p => `./${p}`)], { cwd: v.root })
  const back = [...plan.overwrite, ...plan.create]
  // A folder that stands where a file belongs is empty by now; rmdir takes no other.
  for (const p of plan.create) if ((await $.fs.stat(join(v.root, p)).catch(() => undefined))?.kind === 'dir') await $.process.run(['find', `./${p}`, '-depth', '-type', 'd', '-exec', 'rmdir', '{}', ';'], { cwd: v.root })
  if (back.length) {
    await treeWith(mine, back)
    // What only its owner could read is written that way from the first byte on.
    const secret = new Set([...work.before.tight, ...before.tight])
    const args = ['checkout-index', '-f', '-z', '--stdin']
    const [closed, open] = [back.filter(p => secret.has(p)), back.filter(p => !secret.has(p))]
    if (open.length) await tryGit($, v, args, { index, stdin: list0(open), timeoutMs: 60_000 })
    if (closed.length) await tryGit($, v, args, { index, stdin: list0(closed), timeoutMs: 60_000, isTight: true })
    // Git writes a file anew and knows only the executable bit; the rest of its rights stays as it was.
    const tight = new Map<string, string[]>()
    for (const [p, mode] of modes) {
      if (!plan.overwrite.includes(p)) continue
      const e = mine.get(p)
      if (!e || e.mode === '120000' || !/^[0-7]{3,4}$/.test(mode) || mode === '644' || mode === '755') continue
      const bits = Number.parseInt(mode, 8)
      const next = (e.mode === '100755' ? bits | ((bits & 0o444) >> 2) : bits & ~0o111).toString(8)
      tight.set(next, [...(tight.get(next) ?? []), p])
    }
    for (const [mode, paths] of tight) for (const part of chunks(paths, 200)) await $.process.run(['chmod', mode, ...part.map(p => `./${p}`)], { cwd: v.root })
  }

  // Told by a look at the disk, not by what the commands said.
  const look = await treeOf($, v, index, all)
  const foldedBack = new Set(back.map(fold))
  const failed = all.filter(p => { const want = mine.get(p); const is = look.entries.get(p); return want ? is?.sha !== want.sha || is.mode !== want.mode : is !== undefined && !foldedBack.has(fold(p)) })
  const after = await treeWith(look.entries, all)
  await setRef($, v, refOf(o.id, 'nach'), await commit($, v, after, { at: o.at, files: all.length - failed.length, tooBig: [], notes: [] }))
  await $.process.run(['rm', '-f', '--', index, `${index}.lock`])
  await trim($, v)
  return { done: all.length - failed.length, failed }
}

async function sizeKb($: EngineInterface, v: Vault): Promise<number> {
  const out = await git($, v, ['count-objects', '-v'], { cwd: v.dir }).catch(() => '')
  return ['size', 'size-pack'].reduce((sum, key) => sum + Number(new RegExp(`^${key}: (\\d+)$`, 'm').exec(out)?.[1] ?? 0), 0)
}

/** Keeps the number of states and the room they take within bounds; the oldest go first. */
async function trim($: EngineInterface, v: Vault): Promise<void> {
  const all = await standsOf($, v)
  for (const s of all.slice(LIMITS.stands)) await dropStand($, v, s.id)
  if (all.length < 2 || (await sizeKb($, v)) <= LIMITS.vaultKb) return
  for (const s of all.slice(Math.max(1, Math.floor(all.length / 2)), LIMITS.stands)) await dropStand($, v, s.id)
  await git($, v, ['prune', '--expire=1.hour.ago'], { cwd: v.dir, timeoutMs: 60_000 })
}

/** Drops what is older than the days to keep. A vault with nothing left in it goes whole. */
export async function expire($: EngineInterface, v: Vault, now: number, days: number): Promise<void> {
  const all = await standsOf($, v)
  const old = all.filter(s => now - s.before.at > days * 86_400_000)
  for (const s of old) await dropStand($, v, s.id)
  if (!(await isIdle($, v, now))) return
  const indexes = (await $.fs.list(v.dir)).filter(e => e.name.startsWith('index-'))
  if (all.length === old.length) return removeVault($, v)
  const stale = indexes.filter(e => now - e.mtimeMs > 86_400_000).map(e => join(v.dir, e.name))
  if (stale.length) await $.process.run(['rm', '-f', '--', ...stale])
  if (old.length) await git($, v, ['prune', '--expire=1.hour.ago'], { cwd: v.dir, timeoutMs: 60_000 })
}

/** Takes a vault away at once that a turn left empty, unless another session has something in it. */
export async function dropEmpty($: EngineInterface, v: Vault, session: string, now: number): Promise<void> {
  if ((await standsOf($, v)).length || (await busyIn($, v, now, session)).length) return
  if ((await $.fs.list(v.dir)).some(e => e.name.startsWith('index-') && !e.name.startsWith(`index-${session}`))) return
  await removeVault($, v)
}

/** Whether the places are known well enough to remove anything by them. */
const isPlaced = (p: Places) => p.home.startsWith('/') && p.home !== '/' && p.config.startsWith('/') && p.config !== '/' && p.base === join(p.config, 'krabben/rettungsring') && foreignOf(p.home, { ...p, root: '', temps: [] }) === undefined

/**
 * Whether this is a vault of an earlier version whose folder would get none today: a throwaway folder, or one of the
 * system or of Claude Code. The folders this machine names as temporary are left out here, for a setting may be wrong.
 */
export async function isLeftover($: EngineInterface, v: Vault & { isOld: boolean }, p: Places, now: number): Promise<boolean> {
  if (!v.isOld || !isPlaced(p) || dirOf(v.dir) !== p.base || resolve('/', v.root) !== v.root) return false
  if (nameOf(v.dir) !== (await hashOf(v.root)) || !foreignOf(v.root, { ...p, temps: [] })) return false
  return isIdle($, v, now)
}

/** Removes such a vault. Only ever after the person said so. */
export async function dropForeign($: EngineInterface, v: Vault & { isOld: boolean }, p: Places, now: number): Promise<boolean> {
  if (!(await isLeftover($, v, p, now))) return false
  await removeVault($, v)
  return true
}

/** The room all vaults take together, in KB; undefined where it cannot be told. */
export async function roomOf($: EngineInterface, base: string): Promise<number | undefined> {
  const out = await $.process.run(['du', '-sk', base], { timeoutMs: 20_000, env: { LC_ALL: 'C' } }).catch(() => undefined)
  const kb = Number.parseInt(out?.stdout ?? '', 10)
  return out?.exitCode === 0 && Number.isFinite(kb) ? kb : undefined
}

/**
 * Keeps all vaults together within bounds. Empty ones go first, then the oldest states; the newest state of each
 * folder, everything of the last day and vaults in use stay, even where that is over the limit.
 */
export async function squeeze($: EngineInterface, p: Places, now: number, inLine: <T>(work: () => Promise<T>) => Promise<T>): Promise<void> {
  const isOver = async () => ((await roomOf($, p.base)) ?? 0) > LIMITS.totalKb
  if (!isPlaced(p) || !(await isOver())) return
  const old: { v: Vault; id: string; at: number }[] = []
  for (const v of await allVaults($, p.base)) await inLine(async () => {
    if (!(await isIdle($, v, now))) return
    const all = await standsOf($, v)
    if (!all.length) await removeVault($, v)
    old.push(...all.slice(1).filter(s => now - s.before.at > 24 * HOUR).map(s => ({ v, id: s.id, at: s.before.at })))
  }).catch(() => undefined)
  old.sort((a, b) => a.at - b.at)
  while (old.length && (await isOver())) {
    const part = old.splice(0, Math.max(5, Math.ceil(old.length / 4)))
    for (const v of new Set(part.map(s => s.v))) await inLine(async () => {
      if (!(await isIdle($, v, now))) return
      for (const s of part) if (s.v === v) await dropStand($, v, s.id)
      await git($, v, ['prune', '--expire=1.hour.ago'], { cwd: v.dir, timeoutMs: 60_000 })
    }).catch(() => undefined)
  }
}

export async function removeVault($: EngineInterface, v: Vault): Promise<void> {
  if (!isOurs(v.dir)) throw new GitError('not our folder')
  await $.process.run(['rm', '-rf', '--', v.dir], { cwd: dirOf(v.dir), timeoutMs: 60_000 })
}
