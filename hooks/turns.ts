import type { EngineInterface } from 'claude-code'

import { isReading, isReadOnly } from './brake'
import { inside, join, relative, resolve } from './paths'
import { expand, joinPlace } from './probe'
import { readShell } from './shell'
import type { Cmd } from './shell'
import { placesOf, realEntry, unitOf } from './units'
import type { Places, Unit } from './units'
import { begin, ensure, finish, SLOW, vaultOf, warm } from './vault'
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

/** The paths a shell line names, and the folders it works in; those of commands that only read are left out. */
async function pathsIn($: EngineInterface, command: string): Promise<string[]> {
  const cwd = await $.session.cwd()
  const [home, tmp] = await Promise.all([$.env.get('HOME').catch(() => undefined), $.env.get('TMPDIR').catch(() => undefined)])
  const read = readShell(command, { cwd, vars: { HOME: home, TMPDIR: tmp } })
  if (isReadOnly(read)) return []
  const out = new Set<string>()
  const take = async (cmd: Cmd) => {
    if (cmd.isRemote) return
    const at = cmd.at.path
    if (at !== undefined) out.add(at)
    for (const w of [...cmd.words.slice(1), ...cmd.writes]) {
      if (w.isUnknown || w.isFresh || w.text === '' || w.text.startsWith('-') || w.text.length > 500 || /[\n;(){}|]|:\/\//.test(w.text)) continue
      const path = joinPlace(cmd.at, { ...w, pattern: undefined } as never).path
      if (path === undefined) continue
      if (w.pattern === undefined) out.add(path)
      else for (const hit of ((await expand($, at ?? '/', w.pattern)) ?? []).slice(0, 100)) out.add(hit)
    }
  }
  for (const cmd of read.cmds) if (!isReading(cmd)) await take(cmd)
  // A line that could not be read to its end may do anything where it starts.
  if (read.isBroken) out.add(cwd)
  return [...out].slice(0, 200)
}

/** Keeps the state of every unit a tool is about to touch, once per turn. Never throws a tool off its way. */
export async function protect($: EngineInterface, touch: Touch, isAgent: boolean): Promise<void> {
  const paths = 'files' in touch ? touch.files.map(f => (f.startsWith('/') ? f : '')) : await pathsIn($, touch.command)
  if ('files' in touch) { const cwd = await $.session.cwd(); touch.files.forEach((f, i) => { if (!paths[i]) paths[i] = resolve(cwd, f) }) }
  if (!paths.length) return
  const p = await herePlaces($)
  const units = new Map<string, { unit: Unit; paths: string[] }>()
  for (const path of paths) {
    const real = await realEntry($, path)
    if (inside(p.base, real) || /^\/(dev|proc|sys)(\/|$)/.test(real)) continue
    const unit = await unitOf($, real, p)
    // A shell word in a wide folder is as good as never a file of the person's, unless it is there.
    if (unit.kind === 'einzeln' && 'command' in touch && !(await $.fs.exists(real).catch(() => false))) continue
    const known = units.get(unit.root)
    if (known) known.paths.push(real)
    else units.set(unit.root, { unit, paths: [real] })
  }
  const session = await sessionOf($)
  for (const { unit, paths: mine } of [...units.values()].slice(0, 8)) {
    const v = await vaultOf(p.base, unit)
    let open = opens.get(v.dir)
    if (!open) {
      const { id, at } = await newId($)
      const label = isMain ? prompt : `Sub-Agent: ${prompt || 'im Hintergrund'}`
      open = await begin($, v, { id, session, base: p.base, prompt: isAgent && !isMain ? label : prompt || 'Ohne Nachricht', kind: 'zug', at, why: slow.has(v.dir) ? SLOW : '' })
      if (open.before.notes.some(n => n.startsWith(SLOW))) slow.add(v.dir)
      opens.set(v.dir, open)
    }
    await ensure($, open, mine.map(path => relative(unit.root, path)), 'files' in touch, p.base)
  }
}

export async function closeAll($: EngineInterface): Promise<{ changed: number; failed: number }> {
  const p = await herePlaces($)
  let changed = 0
  let failed = 0
  for (const [dir, open] of [...opens]) {
    opens.delete(dir)
    try {
      changed += await finish($, open, await $.clock.now(), p.base)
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
  if (unit.kind !== 'git' && unit.kind !== 'projekt') return
  const v = await vaultOf(p.base, unit)
  if (opens.has(v.dir) || slow.has(v.dir)) return
  await warm($, v, await sessionOf($), p.base).catch(() => { slow.add(v.dir) })
}

export const pathIn = (root: string, rel: string): string => join(root, rel)
