import type { EngineInterface } from 'claude-code'

import { goingOf, isReading, isReadOnly, pipedFind, writtenOf } from './brake'
import { dirOf, foreignOf, inside, join, nameOf, relative, resolve, under } from './paths'
import { expand, fixedOf, joinPlace, knownOf, someOf } from './probe'
import { readShell } from './shell'
import type { Cmd, Place, Word } from './shell'
import { placesOf, realEntry, realPath, unitOf } from './units'
import type { Places, Unit } from './units'
import { annotate, beat, begin, CROWDED, dropEmpty, ensure, finish, OUTSIDE, release, SLOW, vaultOf, warm } from './vault'
import type { Open } from './vault'

/** What a tool call is about to touch: files by name, or a shell line. */
export type Touch = { files: string[] } | { command: string }
const EDITS: Record<string, string> = { Edit: 'file_path', Write: 'file_path', NotebookEdit: 'notebook_path' }
const SHELLS = ['Bash', 'Monitor', 'mcp__terminal__run_in_terminal']

export function touchOf(tool: string, e: Record<string, unknown>): Touch | undefined {
  const key = EDITS[tool]
  const value = e[key ?? 'command']
  if (typeof value !== 'string' || !value) return undefined
  return key ? { files: [value] } : SHELLS.includes(tool) ? { command: value } : undefined
}

/** The start of a prompt for the list, with anything that looks like a key left out. The app's own blocks go, pasted text stays without its brackets. */
export function firstWords(text: string, max = 80): string {
  const clean = text.replace(/<([a-z]+-[a-z-]+)>[\s\S]*?<\/\1>/g, ' ').replace(/<\/?pasted_content[^>]*>/g, ' ').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\S{20,}/g, w => (/\d/.test(w) && /[a-z]/i.test(w) && !/[/\\]/.test(w) ? '…' : w)).replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean || 'Ohne Nachricht'
}

// One step after the other: two at once would share an index.
let tail: Promise<unknown> = Promise.resolve()
export function inLine<T>(work: () => Promise<T>): Promise<T> {
  const next = tail.then(work, work)
  tail = next.catch(() => undefined)
  return next
}

const opens = new Map<string, Open>()
const slow = new Set<string>()
let isMain = false
let prompt = ''
let count = 0
let places: Places | undefined

/** Whether files may be changing right now, so that nothing is to be brought back. */
export const isWorking = (): boolean => isMain || opens.size > 0
export const openIds = (): string[] => [...opens.values()].map(o => o.id)
export function forgetOpens(): void { opens.clear() }

export async function herePlaces($: EngineInterface): Promise<Places> {
  return (places ??= await placesOf($))
}
export async function sessionOf($: EngineInterface): Promise<string> {
  return (await $.session.id()).replace(/[^0-9a-zA-Z]/g, '').slice(0, 12) || 'ohne'
}
export async function newId($: EngineInterface): Promise<{ id: string; at: number }> {
  const at = await $.clock.now()
  count += 1
  return { id: `${at.toString(36)}-${await sessionOf($)}-${count}`, at }
}

/** What a tool touches. `stood` are folders a command runs in, `going` paths it deletes or moves away, `cut` names beyond what is looked at. */
type Named = { paths: string[]; stood: Set<string>; going: Set<string>; cut: string[] }
const MAX_PATHS = 200
const MAX_HITS = 100

/** The paths a shell line names, and the folders it works in; those of commands that only read are left out. */
async function pathsIn($: EngineInterface, command: string): Promise<Named> {
  const known = await knownOf($, command)
  const read = readShell(command, known)
  const out = new Set<string>()
  const stood = new Set<string>()
  const going = new Set<string>()
  const cut: string[] = []
  if (isReadOnly(read)) return { paths: [], stood, going, cut: [] }
  const take = async (cmd: Cmd) => {
    if (cmd.isRemote) return
    const at = cmd.at.path
    if (at !== undefined) { out.add(at); stood.add(at) }
    const gone = new Set<Word | Place>(goingOf(cmd))
    if (gone.has(cmd.at) && at !== undefined) going.add(at)
    for (const w of [...writtenOf(cmd), ...cmd.writes]) {
      if (w.isUnknown || w.isFresh || w.text === '' || w.text.startsWith('-') || w.text.length > 500 || /[\n;(){}|]|:\/\//.test(w.text)) continue
      const path = joinPlace(cmd.at, { ...w, pattern: undefined } as never).path
      if (path === undefined) continue
      const all = w.pattern === undefined ? [path] : await expand($, at ?? '/', w.pattern)
      if (w.pattern !== undefined && (!all || all.length > MAX_HITS)) {
        // Too many to keep by name, or not to be worked out: then the folder it starts from, and where that is too wide it has to show.
        const dir = resolve(at ?? '/', fixedOf(w.pattern))
        if (await $.fs.exists(dir).catch(() => false)) {
          out.add(dir)
          if (gone.has(w)) going.add(dir)
          cut.push(...(all?.slice(MAX_HITS) ?? [join(dir, '*')]))
        }
      }
      for (const hit of (all ?? []).slice(0, MAX_HITS)) { out.add(hit); if (gone.has(w)) going.add(hit) }
    }
  }
  for (const cmd of read.cmds) {
    if (!isReading(cmd)) await take(cmd)
    const found = pipedFind(cmd)
    if (found) await take(found)
  }
  // A line that could not be read to its end may do anything where it starts.
  if (read.isBroken && known.cwd !== undefined) { out.add(known.cwd); stood.add(known.cwd) }
  const all = [...out]
  return { paths: all.slice(0, MAX_PATHS), stood, going, cut: [...cut, ...all.slice(MAX_PATHS)] }
}

type Job = { unit: Unit; paths: string[]; going: string[]; isStood: boolean }
// How long one command may wait for its states. Past it only the files it names are kept, and past twice that nothing more.
const BUDGET = 8000
const MAX_INNER = 20
/** Repositories first, then projects, the session's own folder, and the plain folders from the outside in. */
const rankOf = (unit: Unit, p: Places) => (unit.kind === 'git' ? 0 : unit.kind === 'projekt' ? 1 : unit.root === p.root ? 2 : 3)

/**
 * Keeps the state of every unit a tool is about to touch, once per turn. Never throws a tool off its way.
 * `renewAs` closes what is open and starts anew under that name, for a command that destroys. Returns the folders that stayed out.
 */
export async function protect($: EngineInterface, touch: Touch, isAgent: boolean, o: { call?: string; renewAs?: string } = {}): Promise<string[]> {
  const cwd = await $.session.cwd()
  const named: Named = 'files' in touch ? { paths: touch.files.map(f => resolve(cwd, f)), stood: new Set(), going: new Set(), cut: [] } : await pathsIn($, touch.command)
  if (!named.paths.length) return []
  const p = await herePlaces($)
  const session = await sessionOf($)
  const started = await $.clock.now()
  const jobs = new Map<string, Job>()
  for (const path of named.paths) {
    const real = await realEntry($, path)
    if (inside(p.base, real) || /^\/(dev|proc|sys)(\/|$)/.test(real)) continue
    const foreign = foreignOf(real, p)
    if (foreign === 'temp' || (foreign && 'command' in touch)) continue
    // Of a folder of the system or of Claude Code just the edited file.
    const unit: Unit = foreign ? { root: dirOf(real), kind: 'einzeln' } : await unitOf($, real, p)
    // A shell word in a wide folder is as good as never a file of the person's, unless it is there.
    if (unit.kind === 'einzeln' && 'command' in touch && !(await $.fs.exists(real).catch(() => false))) continue
    const job: Job = jobs.get(unit.root) ?? { unit, paths: [], going: [], isStood: false }
    jobs.set(unit.root, job)
    job.paths.push(real)
    if (named.going.has(path)) job.going.push(real)
    job.isStood ||= named.stood.has(path)
  }

  const queue = [...jobs.values()].sort((a, b) => rankOf(a.unit, p) - rankOf(b.unit, p) || a.unit.root.length - b.unit.root.length)
  const seen = new Set(jobs.keys())
  const used = new Set<Open>()
  const left: string[] = []
  const leave = (path: string) => { if (!left.includes(path)) left.push(path) }
  let inner = 0
  let failure: unknown
  for (let job = queue.shift(); job; job = queue.shift()) {
    try {
      const open = await openFor($, job, p, { ...o, session, isAgent, spent: (await $.clock.now()) - started })
      if (!open) { leave(job.unit.root); continue }
      used.add(open)
      const { root } = open.v
      const missed = await ensure($, open, job.paths.map(path => relative(root, path)), 'files' in touch, p.base)
      // What is over the limits and about to go has to show, for a state without it may well be dropped as unchanged.
      for (const path of job.going) if (missed.includes(relative(root, path)) || (path === root && open.before.mode === 'einzeln')) leave(path)
      // A project inside a folder that goes has a state of its own, and it goes with the folder.
      for (const path of job.going) for (const rel of [...open.projects].sort((a, b) => a.length - b.length)) {
        const at = join(root, rel)
        if (seen.has(at) || !inside(path, at)) continue
        seen.add(at)
        inner += 1
        const unit = inner > MAX_INNER ? undefined : await unitOf($, at, p)
        if (unit?.root === at) queue.push({ unit, paths: [at], going: [at], isStood: false })
        else leave(at)
      }
    } catch (error) {
      // One folder that cannot be kept is no reason to leave out the others.
      failure ??= error
    }
  }
  const whole = [...used].filter(open => open.before.mode !== 'einzeln').map(open => open.v.root)
  for (const dir of new Set(named.cut.map(dirOf))) {
    const real = left.length > 1000 ? dir : await realPath($, dir)
    if (!foreignOf(real, p) && !inside(p.base, real) && !whole.some(root => inside(root, real)) && !left.includes(real)) left.push(real)
  }
  if (used.size) keepBeating($)
  if (left.length) for (const open of used) await annotate($, open, `Im selben Befehl nicht gesichert: ${someOf(left.map(dir => (inside(open.v.root, dir) && dir !== open.v.root ? relative(open.v.root, dir) : nameOf(dir)))).join(', ')}`)
  if (failure !== undefined) throw failure
  return left
}

/** The open state a job belongs to, made now where there is none. Undefined where time has run out. */
async function openFor($: EngineInterface, job: Job, p: Places, o: { call?: string; renewAs?: string; session: string; isAgent: boolean; spent: number }): Promise<Open | undefined> {
  const { unit } = job
  const v = await vaultOf(p.base, unit)
  const isNamed = job.paths.includes(unit.root)
  // A plain folder elsewhere is kept whole only where a command runs in it or names the folder itself.
  const isWhole = unit.kind !== 'ordner' || unit.root === p.root || job.isStood || isNamed
  const why = slow.has(v.dir) ? SLOW : o.spent > BUDGET ? CROWDED : isWhole ? '' : OUTSIDE
  let label = ''
  const open = opens.get(v.dir)
  if (open) {
    const isStale = o.renewAs !== undefined && open.call !== o.call
    if (!isStale && !(open.isPart && isWhole && why === '')) return open
    // Where closing fails the state stays as one that never ended, and can still be brought back.
    const changed = await close($, open, p).catch(() => 1)
    label = changed && isStale ? `Vor: ${o.renewAs}` : open.before.prompt
  } else if (unit.kind === 'ordner') {
    // A folder within one that is open already needs no copy of its own.
    const around = [...opens.values()].find(at => at.v.root !== unit.root && inside(at.v.root, unit.root) && (at.before.mode === 'einzeln' ? !job.isStood && !isNamed : !under(at.blind)(relative(at.v.root, unit.root))))
    if (around) return openFor($, { ...job, unit: { root: around.v.root, kind: around.v.kind } }, p, o)
  }
  if (o.spent > BUDGET * 2 || (why === CROWDED && job.paths.every(path => path === unit.root))) return undefined
  const make = async () => {
    const { id, at } = await newId($)
    const own = isMain ? prompt : `Sub-Agent: ${prompt || 'im Hintergrund'}`
    return begin($, v, { id, session: o.session, base: p.base, prompt: label || (o.isAgent && !isMain ? own : prompt || 'Ohne Nachricht'), kind: 'zug', at, call: o.call ?? '', why })
  }
  // Another session may have taken the empty vault away in this very moment.
  const made = await make().catch(async error => { if (await $.fs.exists(`${v.dir}/ort.json`)) throw error; return make() })
  if (made.before.notes.some(n => n.startsWith(SLOW))) slow.add(v.dir)
  opens.set(v.dir, made)
  return made
}

/** Ends one state. Returns how many files changed since it was made. */
async function close($: EngineInterface, open: Open, p: Places): Promise<number> {
  const { v } = open
  const session = await sessionOf($)
  opens.delete(v.dir)
  try {
    const changed = await finish($, open, await $.clock.now(), p.base)
    // An empty vault of the session's own project is the head start for the next turn; elsewhere it is waste.
    if (!changed && (v.kind === 'ordner' || v.kind === 'einzeln') && !inside(p.root, v.root)) await dropEmpty($, v, session, await $.clock.now()).catch(() => undefined)
    return changed
  } finally {
    await release($, v, session).catch(() => undefined)
  }
}

// While a state is open the other sessions are told so once a minute, however long a command or an answer takes.
let beating: { cancel: () => void } | undefined
function keepBeating($: EngineInterface): void {
  beating ??= $.clock.every(60_000, () => void (async () => {
    if (!opens.size) { beating?.cancel(); beating = undefined; return }
    const [session, now] = [await sessionOf($), await $.clock.now()]
    for (const open of [...opens.values()]) if (opens.has(open.v.dir)) await beat($, open.v, session, open.id, now)
  })().catch(() => undefined))
}

export async function closeAll($: EngineInterface): Promise<{ changed: number; failed: number }> {
  const p = await herePlaces($)
  let changed = 0
  let failed = 0
  for (const open of [...opens.values()]) {
    try {
      changed += await close($, open, p)
    } catch (error) {
      failed += 1
      $.ui.log(`Rettungsring: Der Stand liess sich nicht abschliessen. ${String(error).slice(0, 200)}`, { to: 'debug' })
    }
  }
  return { changed, failed }
}

export function startTurn(text: string): void {
  isMain = true
  prompt = firstWords(text)
}
export function endTurn(): void { isMain = false }
export const isMainActive = (): boolean => isMain

/** Reads the project the session stands in before the first change needs it. */
export async function readAhead($: EngineInterface): Promise<void> {
  const p = await herePlaces($)
  const unit = await unitOf($, await realEntry($, await $.session.cwd()), p)
  if ((unit.kind !== 'git' && unit.kind !== 'projekt') || foreignOf(unit.root, p)) return
  const v = await vaultOf(p.base, unit)
  if (opens.has(v.dir) || slow.has(v.dir)) return
  await warm($, v, await sessionOf($), p.base).catch(() => { slow.add(v.dir) })
}

export const pathIn = (root: string, rel: string): string => join(root, rel)
