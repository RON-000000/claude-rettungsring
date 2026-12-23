import type { EngineInterface } from 'claude-code'

import type { Loss } from '../types'
import { findingsOf, short, sqlLosses } from './brake'
import type { Finding, Joiner } from './brake'
import { fold, inside, join, nameOf, relative, REMADE, resolve, THROWAWAY } from './paths'
import { readShell } from './shell'
import type { Place, Word } from './shell'
import { placesOf, realEntry, realPath, unitOf } from './units'
import type { Places } from './units'

// Looks at the disk and at git, reading only, to say what a found command would destroy.
const MAX_COUNT = 50_000
const WAIT = 4000
const remade = new Set<string>([...REMADE, ...THROWAWAY])

export const sizeText = (kb: number): string => (kb >= 1_048_576 ? `${(kb / 1_048_576).toFixed(1)} GB` : kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(kb))} KB`)
const filesText = (n: number) => (n > MAX_COUNT ? `mehr als ${MAX_COUNT.toLocaleString('de-CH')} Dateien` : n === 1 ? '1 Datei' : `${n.toLocaleString('de-CH')} Dateien`)
/** The first few, and how many more there are. */
export const someOf = (all: readonly string[], max = 5): string[] => (all.length > max ? [...all.slice(0, max - 1), `und ${all.length - max + 1} weitere`] : [...all])

export const joinPlace: Joiner = (at, to) => (to.isUnknown || to.isFresh || to.pattern !== undefined || (at.path === undefined && !to.text.startsWith('/')) ? { path: undefined, needs: [] } : { path: resolve(at.path ?? '/', to.text), needs: at.needs })

async function run($: EngineInterface, argv: string[], cwd?: string) {
  return $.process.run(argv, { timeoutMs: WAIT, ...(cwd ? { cwd } : {}), env: { LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' } }).catch(() => undefined)
}
/** Git in the person's own repository: only commands that read, and none that takes a lock. */
async function git($: EngineInterface, at: string, args: string[]): Promise<string | undefined> {
  const out = await run($, ['git', '--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.quotePath=false', '-C', at, ...args])
  return out?.exitCode === 0 ? out.stdout : undefined
}

const globRe = (part: string): RegExp => {
  let re = ''
  for (let i = 0; i < part.length; i += 1) {
    const c = part[i] as string
    if (c === '\\') { i += 1; re += (part[i] ?? '').replace(/[^\w]/g, '\\$&') } else if (c === '*') re += '.*'
    else if (c === '?') re += '.'
    else re += c.replace(/[^\w]/g, '\\$&')
  }
  return new RegExp(`^${re}$`, 's')
}
const isGlob = (part: string) => /(^|[^\\])(\\\\)*[*?[]/.test(part)

/** What a pattern of `*` and `?` matches on the disk; undefined for one it cannot work out. */
export async function expand($: EngineInterface, cwd: string, pattern: string): Promise<string[] | undefined> {
  if (/(^|[^\\])\[|\*\*/.test(pattern)) return undefined
  let found = [pattern.startsWith('/') ? '/' : cwd]
  for (const part of pattern.split('/').filter(Boolean)) {
    if (!isGlob(part)) { found = found.map(dir => join(dir, part.replace(/\\(.)/gs, '$1'))); continue }
    const re = globRe(part)
    const next: string[] = []
    for (const dir of found) for (const e of await $.fs.list(dir).catch(() => [])) if (re.test(e.name) && (!e.name.startsWith('.') || part.startsWith('.'))) next.push(join(dir, e.name))
    if (next.length > 5000) return undefined
    found = next
  }
  return found
}

/** Whether what lies at a real path can go without a word: made again by a tool, or thrown away on purpose. */
async function isHarmless($: EngineInterface, real: string, p: Places): Promise<boolean> {
  const temps = ['/tmp', '/private/tmp', '/var/tmp', '/private/var/tmp', '/var/folders', '/private/var/folders', p.tmp].filter(Boolean)
  if (temps.some(t => t !== real && inside(t, real)) && !inside(real, p.tmp || '/tmp')) return true
  const parent = await unitOf($, real.slice(0, real.lastIndexOf('/')) || '/', p)
  if (parent.kind === 'einzeln') return false
  const rel = relative(parent.root, real)
  if (!rel.split('/').some(part => remade.has(part))) return false
  // A folder called build may well be somebody's own: a repository, or files under version control.
  if ((await $.fs.list(real).catch(() => [])).some(e => e.name === '.git')) return false
  if (parent.kind !== 'git') return true
  const tracked = await git($, parent.root, ['ls-files', '-z', '--', `:(literal)${rel}`])
  return tracked === ''
}

const tilde = (path: string, p: Places, cwd: string | undefined) => (cwd && path !== cwd && inside(cwd, path) ? relative(cwd, path) : path === p.home ? '~' : inside(p.home, path) ? `~/${relative(p.home, path)}` : path)

/** Counts and weighs what a set of paths holds, links not followed. */
async function weigh($: EngineInterface, paths: string[]): Promise<{ files: number | undefined; kb: number | undefined; sample: string[] }> {
  // Run without a shell between: one that takes too long is stopped itself, not just the shell around it.
  const [count, size] = await Promise.all([run($, ['find', ...paths, '!', '-type', 'd', '-print0']), run($, ['du', '-skc', '--', ...paths])])
  const all = count?.stdout.split('\0').filter(Boolean)
  const kb = Number.parseInt(size?.stdout.trimEnd().split('\n').at(-1) ?? '', 10)
  return { files: count?.isStdoutTruncated ? MAX_COUNT + 1 : all?.length, kb: Number.isFinite(kb) ? kb : undefined, sample: (all ?? []).slice(0, 4).map(nameOf) }
}

const unknownLine = (w: Word | string) => `Unbekannt: «${short(typeof w === 'string' ? w : w.text)}» lässt sich vorher nicht bestimmen`

/** The folder a command runs in, or undefined where a `cd` before it might have failed. */
async function placeOf($: EngineInterface, at: Place): Promise<string | undefined> {
  if (at.path === undefined) return undefined
  for (const dir of at.needs) if ((await $.fs.stat(dir).catch(() => undefined))?.kind !== 'dir') return undefined
  return at.path
}

async function deleting($: EngineInterface, paths: string[], unknown: string[], p: Places, cwd: string | undefined, hasMove: boolean): Promise<Loss | undefined> {
  const found: string[] = []
  const later: string[] = []
  for (const path of [...new Set(paths)].slice(0, 400)) {
    const real = /\/\.{0,2}$/.test(path) ? await realPath($, path) : await realEntry($, path)
    const stat = await $.fs.stat(real).catch(() => undefined)
    // Not there yet: nothing to lose, unless this very line moves something to it.
    if (!stat) { if (hasMove) later.push(path); continue }
    if (!(await isHarmless($, real, p))) found.push(real)
  }
  // What lies inside another target goes with it, and counts once.
  const lost = [...new Set(found)].filter((path, _, all) => !all.some(other => other !== path && inside(other, path)))
  if (paths.length > 400) unknown.push(`${paths.length} Ziele, nur die ersten 400 geprüft`)
  unknown.push(...later.map(path => `Unbekannt: ${tilde(path, p, cwd)} entsteht erst in diesem Befehl`))
  if (!lost.length && !unknown.length) return undefined
  const top = lost.find(path => inside(path, p.home))
  if (top !== undefined) return { title: top === '/' ? 'Löscht den ganzen Computer' : 'Löscht deinen ganzen Benutzerordner', lines: [...someOf(lost.map(path => tilde(path, p, undefined))), ...unknown] }
  if (!lost.length) return { title: 'Löscht etwas, das sich vorher nicht bestimmen lässt', lines: someOf(unknown) }
  const { files, kb, sample } = await weigh($, lost)
  // Nothing but empty folders.
  if (files === 0 && !unknown.length) return undefined
  const what = files === undefined ? 'sehr viele Dateien' : files === 0 ? 'leere Ordner' : filesText(files)
  // The project itself is said in words, and first, so that it is never among the ones left out.
  const whole = lost.find(path => inside(path, p.root))
  const lines = someOf([...(whole === undefined ? [] : [whole === p.root ? 'das ganze Projekt, in dem Claude arbeitet' : `${tilde(whole, p, cwd)} mit dem ganzen Projekt, in dem Claude arbeitet`]), ...lost.filter(path => path !== whole).map(path => tilde(path, p, cwd))])
  const only = lost.length === 1 && sample.length && !(sample.length === 1 && sample[0] === nameOf(lost[0] as string)) ? [`darin ${sample.join(', ')}${(files ?? 9) > sample.length ? ' und mehr' : ''}`] : []
  return { title: `Löscht ${what}${kb !== undefined && files !== 0 ? `, ${sizeText(kb)}` : ''}`, lines: [...lines, ...only, ...someOf(unknown, 3)] }
}

/** Lines of `git status --porcelain -z` whose content would be gone. */
export function dirtyOf(status: string): string[] {
  const out: string[] = []
  const parts = status.split('\0')
  for (let i = 0; i < parts.length; i += 1) {
    const line = parts[i] as string
    if (line.length < 4) continue
    const [x, y, path] = [line[0], line[1], line.slice(3)]
    if (x === 'R' || x === 'C') i += 1
    // A file deleted by hand only comes back.
    if (x === '?' || x === '!' || (y === 'D' && x === ' ') || (x === 'D' && y === ' ')) continue
    out.push(path)
  }
  return out
}

async function lossOf($: EngineInterface, f: Finding, p: Places): Promise<Loss | undefined> {
  if (f.kind === 'unread') return { title: 'Dieser Befehl liess sich nicht ganz lesen', lines: ['Darin steht etwas, das löschen oder überschreiben kann'] }
  if (f.kind === 'push') {
    const where = f.where ? ` (${f.where})` : ''
    if (f.how === 'delete') return { title: 'Löscht einen Branch oder Tag auf dem Server', lines: [short(f.where)] }
    if (f.how === 'mirror') return { title: 'Gleicht den Server ganz an', lines: [`Branches und Tags, die es hier nicht gibt, verschwinden dort${where}`] }
    return { title: `Überschreibt den Verlauf auf dem Server${where}`, lines: [f.how === 'lease' ? 'Nur wenn dort nichts Neues liegt, das hier unbekannt ist' : 'Commits, die nur dort liegen, gehen verloren, auch die von anderen'] }
  }
  if (f.kind === 'db') return { title: f.isLinked ? 'Löscht Daten in der verknüpften Datenbank' : 'Löscht Daten in einer Datenbank', lines: [f.what, ...(f.isRemote ? ['auf einem anderen Rechner oder in einem Container'] : [])] }
  if (f.isRemote) return { title: 'Löscht etwas auf einem anderen Rechner oder in einem Container', lines: [f.kind === 'rm' ? someOf(f.targets.map(t => short(t.text))).join(', ') : 'Was genau, lässt sich von hier aus nicht sehen'] }
  if (f.kind === 'piped') return { title: 'Löscht, was der Befehl davor findet', lines: [unknownLine(f.label)] }

  const cwd = await placeOf($, f.at)
  if (f.kind === 'sqlfile') {
    if (f.file.isUnknown || (cwd === undefined && !f.file.text.startsWith('/'))) return { title: 'Führt eine SQL-Datei aus, die sich nicht prüfen lässt', lines: [unknownLine(f.file)] }
    if (f.file.text === '-') return undefined
    const path = resolve(cwd ?? '/', f.file.text)
    const stat = await $.fs.stat(path).catch(() => undefined)
    if (stat?.kind !== 'file') return f.hasWriter ? { title: 'Führt eine SQL-Datei aus, die erst entsteht', lines: [short(f.file.text)] } : undefined
    const lost = sqlLosses(await $.fs.read(path, { as: 'text', length: 2_000_000 }).catch(() => ''))
    return lost.length ? { title: 'Löscht Daten in einer Datenbank', lines: [`${nameOf(path)}: ${someOf(lost).join(', ')}`] } : undefined
  }
  if (f.kind === 'rm') {
    const paths: string[] = []
    const unknown: string[] = []
    for (const w of f.targets) {
      if (w.isUnknown) unknown.push(unknownLine(w))
      else if (cwd === undefined && !w.text.startsWith('/')) unknown.push(`Unbekannt: «${short(w.text)}», der Ordner dazu ist unklar`)
      else if (w.pattern !== undefined) {
        const all = await expand($, cwd ?? '/', w.pattern)
        if (all) paths.push(...all)
        else unknown.push(unknownLine(w))
      } else if (w.text !== '') paths.push(w.text.startsWith('/') ? w.text : join(cwd ?? '/', w.text))
    }
    return deleting($, paths, unknown, p, cwd, f.hasMove)
  }
  if (cwd === undefined) return { title: 'Verwirft etwas, das sich vorher nicht bestimmen lässt', lines: ['Der Ordner, in dem der Befehl läuft, ist unklar'] }
  if (f.kind === 'find') {
    if (!f.args) return { title: 'Löscht, was find findet', lines: [unknownLine(f.label)] }
    const out = await run($, ['find', ...f.args], cwd)
    if (!out || out.isStdoutTruncated) return { title: 'Löscht sehr viele Dateien', lines: [f.label] }
    const all = out.stdout.split('\0').filter(Boolean).map(path => (path.startsWith('/') ? path : join(cwd, path)))
    const kept = all.filter(path => !/\/(\.DS_Store|[^/]+\.pyc|__pycache__)$/.test(path))
    if (!kept.length) return f.hasWriter ? { title: 'Löscht, was find dann findet', lines: ['Im Moment nichts, aber der Befehl davor kann das ändern', f.label] } : undefined
    return deleting($, kept.map(path => path.replace(/\/\.$/, '')), [], p, cwd, false)
  }

  // From here on it is about a repository; without one git itself refuses.
  if ((await git($, cwd, ['rev-parse', '--is-inside-work-tree']))?.trim() !== 'true') return f.hasWriter ? { title: 'Verwirft etwas, das sich vorher nicht bestimmen lässt', lines: [] } : undefined
  const maybe = (title: string): Loss | undefined => (f.hasWriter ? { title, lines: ['Im Moment nichts, aber der Befehl davor kann das ändern'] } : undefined)
  if (f.kind === 'clean') {
    if (!f.args) return { title: 'git clean löscht Dateien, die nicht in Git sind', lines: ['Welche, lässt sich vorher nicht bestimmen'] }
    const out = await git($, cwd, ['clean', '-n', '-f', ...f.args])
    if (out === undefined) return { title: 'git clean löscht Dateien, die nicht in Git sind', lines: ['Welche, liess sich nicht prüfen'] }
    const paths = out.split('\n').map(line => /^Would remove (.*)$/.exec(line)?.[1] ?? '').filter(Boolean)
    // Git writes odd names in quotes, and those are named rather than looked up.
    const loss = await deleting($, paths.filter(path => !path.startsWith('"')).map(path => join(cwd, path.replace(/\/$/, ''))), paths.filter(path => path.startsWith('"')), p, cwd, false)
    return loss ? { title: `${loss.title}, die nicht in Git sind`, lines: loss.lines } : paths.length ? undefined : maybe('git clean löscht Dateien, die nicht in Git sind')
  }
  if (f.kind === 'reset') {
    const status = await git($, cwd, ['status', '--porcelain', '-z', '--untracked-files=no'])
    const dirty = dirtyOf(status ?? '')
    const lines: string[] = []
    let isUnsure = status === undefined
    if (dirty.length) lines.push(...someOf(dirty))
    let ahead = 0
    if (f.target?.isUnknown) isUnsure = true
    else if (f.target) {
      const n = await git($, cwd, ['rev-list', '--count', '--end-of-options', `${f.target.text}..HEAD`])
      if (n === undefined) isUnsure = true
      else ahead = Number(n.trim())
    }
    if (ahead) lines.push(`${ahead === 1 ? '1 Commit fällt' : `${ahead} Commits fallen`} aus dem Branch`)
    if (isUnsure) lines.push('Nicht alles liess sich vorher bestimmen')
    return lines.length ? { title: dirty.length ? `Verwirft Änderungen in ${filesText(dirty.length)}, die nicht committet sind` : 'Setzt den Branch zurück', lines } : maybe('git reset --hard verwirft, was nicht committet ist')
  }
  if (f.kind === 'discard') {
    let paths: string[] = []
    if (f.paths !== 'all') {
      if (f.paths.some(w => w.isUnknown)) return { title: `${f.how} verwirft Änderungen, die nicht committet sind`, lines: f.paths.filter(w => w.isUnknown).map(unknownLine) }
      paths = f.paths.map(w => w.text)
      // `git checkout name` may mean a branch: only what lies on the disk can be meant as a path.
      const there = await Promise.all(paths.map(async path => /[*?[:]/.test(path) || (await $.fs.stat(resolve(cwd, path)).catch(() => undefined)) !== undefined))
      paths = paths.filter((_, i) => there[i])
      if (!paths.length) return undefined
    }
    const status = await git($, cwd, ['status', '--porcelain', '-z', '--untracked-files=no', '--', ...paths])
    if (status === undefined) return { title: `${f.how} verwirft Änderungen, die nicht committet sind`, lines: ['Welche, liess sich nicht prüfen'] }
    const dirty = dirtyOf(status)
    return dirty.length ? { title: `Verwirft Änderungen in ${filesText(dirty.length)}, die nicht committet sind`, lines: someOf(dirty) } : maybe(`${f.how} verwirft, was nicht committet ist`)
  }
  if (f.kind === 'branch') {
    const lines: string[] = []
    for (const w of f.names) {
      if (w.isUnknown || w.isFresh) { lines.push(unknownLine(w)); continue }
      const n = await git($, cwd, ['rev-list', '--count', `refs/heads/${w.text}`, '--not', `--exclude=${w.text}`, '--branches', '--remotes', '--tags'])
      if (n !== undefined && Number(n.trim()) > 0) lines.push(`${w.text}: ${n.trim() === '1' ? '1 Commit liegt' : `${n.trim()} Commits liegen`} nur dort`)
      else if (n === undefined && f.hasWriter) lines.push(unknownLine(w))
    }
    return lines.length ? { title: 'Löscht einen Branch mit Arbeit, die sonst nirgends liegt', lines } : undefined
  }
  const stashes = (await git($, cwd, ['stash', 'list', '--format=%gs']))?.split('\n').filter(Boolean) ?? []
  if (!stashes.length) return maybe('git stash löscht beiseitegelegte Änderungen')
  return { title: f.how === 'clear' ? `Löscht ${stashes.length === 1 ? 'die beiseitegelegte Änderung' : `alle ${stashes.length} beiseitegelegten Änderungen`}` : 'Löscht eine beiseitegelegte Änderung', lines: f.how === 'clear' ? someOf(stashes.map(s => short(s))) : [] }
}

/** Everything a shell line would destroy; empty where nothing is at stake. */
export async function lossesOf($: EngineInterface, command: string): Promise<Loss[]> {
  const [home, tmp, user, cwd] = await Promise.all([$.env.get('HOME').catch(() => undefined), $.env.get('TMPDIR').catch(() => undefined), $.env.get('USER').catch(() => undefined), $.session.cwd()])
  const read = readShell(command, { cwd, vars: { HOME: home, TMPDIR: tmp, USER: user } })
  const found = findingsOf(read, command, joinPlace)
  if (!found.length) return []
  const p = await placesOf($)
  const losses = await Promise.all(found.slice(0, 12).map(f => lossOf($, f, p).catch((): Loss => ({ title: 'Dieser Befehl kann etwas zerstören', lines: ['Was genau, liess sich nicht prüfen'] }))))
  if (found.length > 12) losses.push({ title: `Dazu ${found.length - 12} weitere Stellen, die nicht geprüft wurden`, lines: [] })
  const seen = new Set<string>()
  return losses.filter((l): l is Loss => {
    if (!l || seen.has(fold(JSON.stringify(l)))) return false
    seen.add(fold(JSON.stringify(l)))
    return true
  })
}
