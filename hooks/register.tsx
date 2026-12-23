import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Detail, Stand, View } from '../types'
import { figure, shellOf } from './figure'
import { INK, LIFEGUARD, SAVING, STOPPING } from './look'
import { inside, nameOf } from './paths'
import { short } from './brake'
import { lossesOf, sizeText, someOf } from './probe'
import { favoriteOf, readFavorite } from './shared'
import { closeAll, endTurn, firstWords, forgetOpens, herePlaces, inLine, isMainActive, isWorking, newId, openIds, protect, readAhead, sessionOf, startTurn, touchOf } from './turns'
import type { Touch } from './turns'
import { allVaults, busyIn, changesIn, diffOf, dropForeign, isLeftover, expire, planOf, removeVault, restore, roomOf, squeeze, standsOf } from './vault'
import type { Vault } from './vault'
import { BUSY, countText, LABELS, MARK, planParts, reasonText, standText, timeText } from './words'

const PANE = 'rettungsring'
const MAX_ROWS = 60
const MAX_FILES = 150
const MAX_DIFF = 60_000
const warnings = atom({ plugin: 'rettungsring', key: 'warnings' } as const, [], { shape: 'warnings-1' })
const stands = atom({ plugin: 'rettungsring', key: 'stands' } as const, [], { shape: 'stands-1' })
const view = atom({ plugin: 'rettungsring', key: 'view' } as const, { kind: 'liste' }, { shape: 'view-1' })
const notice = atom({ plugin: 'rettungsring', key: 'notice' } as const, '')
const isBusy = atom({ plugin: 'rettungsring', key: 'isBusy' } as const, false)
const room = atom({ plugin: 'rettungsring', key: 'room' } as const, { kb: 0, vaults: 0 }, { shape: 'room-1' })
const shared = atom({ plugin: 'rettungsring', key: 'favorite' } as const, '')

let vaults = new Map<string, Vault>()
let offset = 0
let hasPane = false
let hasTold = false
/** Whether this turn has said already that something stayed out. */
let hasToldLeft = false
let lastClean = 0
/** Calls the brake has put to the person, by their id. */
const braked = new Set<string>()
const WORKING = 'Claude arbeitet gerade. Warte, bis die Antwort fertig ist, dann'

const plainError = (error: unknown) => String(error instanceof Error ? error.message : error).slice(0, 160)

/** The states of the project the session stands in, and of the ones below its folder. */
async function refresh($: EngineInterface): Promise<Stand[]> {
  const p = await herePlaces($)
  const minutes = await $.process.run(['date', '+%z'], { timeoutMs: 3000 }).then(out => /^([+-])(\d\d)(\d\d)/.exec(out.stdout.trim()), () => null)
  offset = minutes ? (minutes[1] === '-' ? -1 : 1) * (Number(minutes[2]) * 60 + Number(minutes[3])) * 60_000 : 0
  const here = (await allVaults($, p.base)).filter(v => inside(p.root, v.root) || inside(v.root, p.root) || vaults.has(v.dir))
  vaults = new Map(here.map(v => [v.dir, v]))
  const now = await $.clock.now()
  const own = await sessionOf($)
  const all = await Promise.all(here.map(async v => { const busy = await busyIn($, v, now, own); return (await standsOf($, v).catch(() => [])).map((s): Stand => ({
    vault: v.dir, id: s.id, project: nameOf(v.root), at: s.before.at, prompt: s.before.prompt, kind: s.before.kind, isWhole: s.before.mode === 'ganz',
    notes: [...s.before.notes, ...(s.after?.notes ?? []), ...(s.after?.tooBig.length ? [`Zu gross geworden: ${s.after.tooBig.join(', ')}`] : [])], ...(s.after ? { files: s.after.files } : busy.includes(s.id) ? { isElsewhere: true } : {}),
  })) }))
  const list = all.flat().sort((a, b) => b.at - a.at || b.id.localeCompare(a.id)).slice(0, 200)
  await update($, stands, () => list)
  return list
}

/** Weighs all vaults together. Takes a moment, so only where the person looks. */
async function measure($: EngineInterface): Promise<void> {
  const { base } = await herePlaces($)
  const [kb, all] = await Promise.all([roomOf($, base), allVaults($, base)])
  const leftovers = (await leftoversOf($)).length
  await update($, room, () => ({ kb: all.length ? kb ?? 0 : 0, vaults: all.length, leftovers }))
}

/** What an earlier version kept of throwaway and system folders. */
async function leftoversOf($: EngineInterface) {
  const [p, now] = [await herePlaces($), await $.clock.now()]
  const all = await allVaults($, p.base)
  const isOne = await Promise.all(all.map(v => isLeftover($, v, p, now).catch(() => false)))
  return all.filter((_, i) => isOne[i])
}

/** Whether another session is at work in one of these vaults. */
async function isBusyIn($: EngineInterface, dirs: readonly string[]): Promise<boolean> {
  const [now, own] = [await $.clock.now(), await sessionOf($)]
  const all = await Promise.all(dirs.map(dir => busyIn($, { dir, root: '', kind: 'ordner' }, now, own)))
  return all.some(ids => ids.length > 0)
}

/** Runs one step of the pane in line with the snapshots, and says so where it fails. */
async function step($: EngineInterface, work: () => Promise<void>): Promise<void> {
  if (await read($, isBusy)) return
  await update($, isBusy, () => true)
  await update($, notice, () => '')
  try {
    await inLine(work)
  } catch (error) {
    await update($, notice, () => `Das hat nicht geklappt: ${plainError(error)}`)
  } finally {
    await update($, isBusy, () => false)
  }
}

async function gone($: EngineInterface): Promise<void> {
  await update($, view, () => ({ kind: 'liste' as const }))
  await update($, notice, () => 'Diesen Stand gibt es nicht mehr.')
  await refresh($)
}

async function showStand($: EngineInterface, dir: string, id: string, open = ''): Promise<void> {
  const v = vaults.get(dir)
  const p = await herePlaces($)
  const found = v && (await changesIn($, v, id, await sessionOf($), p.base))
  if (!v || !found) return gone($)
  const diff = open ? await diffOf($, v, id, found.to, open) : ''
  const at = diff.search(/^@@ /m)
  const detail: Detail = { vault: dir, id, changes: found.changes, isSince: found.isSince, open, diff: at < 0 ? (diff ? 'binär' : '') : diff.slice(at, at + MAX_DIFF) }
  await update($, view, () => ({ kind: 'stand' as const, detail }))
}

async function askRestore($: EngineInterface, dir: string, id: string, only: string, isAll = false): Promise<void> {
  if (isWorking()) return void (await update($, notice, () => `${WORKING} geht das Zurückholen.`))
  const v = vaults.get(dir)
  const p = await herePlaces($)
  const work = v && (await planOf($, v, id, only, await sessionOf($), p.base, isAll))
  if (!work) return gone($)
  if (!planParts(work.plan).length && !work.plan.blocked.length && !work.plan.later?.length) return void (await update($, notice, () => (only ? 'Diese Datei ist schon so wie damals.' : 'Alles ist schon so wie damals.')))
  const isOther = await isBusyIn($, [dir])
  await update($, view, () => ({ kind: 'plan' as const, plan: work.plan, isBusy: isOther }))
}

async function doRestore($: EngineInterface, isAnyway: boolean): Promise<void> {
  const now = await read($, view)
  if (now.kind !== 'plan') return
  if (isWorking()) return void (await update($, notice, () => `${WORKING} geht das Zurückholen.`))
  const isOther = await isBusyIn($, [now.plan.vault])
  // One that began after the plan was shown is told of first.
  if (isOther && !isAnyway) return void (await update($, view, () => ({ ...now, isBusy: true })))
  const v = vaults.get(now.plan.vault)
  if (!v) return gone($)
  const p = await herePlaces($)
  const done = await restore($, v, now.plan, { ...(await newId($)), session: await sessionOf($), base: p.base })
  if (!done) return gone($)
  if ('changed' in done) {
    await update($, view, () => ({ kind: 'plan' as const, plan: done.changed, isBusy: isOther }))
    return void (await update($, notice, () => 'Inzwischen hat sich etwas geändert. Das hier ist der neue Plan, bestätige ihn nochmals.'))
  }
  await update($, view, () => ({ kind: 'liste' as const }))
  await refresh($)
  await update($, notice, () => (done.failed.length ? `${countText(done.done)} zurückgeholt. Nicht geklappt hat: ${someOf(done.failed).join(', ')}` : `${countText(done.done)} zurückgeholt. Der Stand von vorher steht zuoberst, damit kannst du es rückgängig machen.`))
}

/** Asks before the states of every project go. */
async function askTidy($: EngineInterface): Promise<void> {
  const all = await allVaults($, (await herePlaces($)).base)
  if (!all.length) return void (await update($, notice, () => 'Es gibt nichts aufzuräumen.'))
  const counts = await Promise.all(all.map(async v => (await standsOf($, v).catch(() => [])).length))
  await update($, view, () => ({ kind: 'leeren' as const, vaults: all.map(v => v.dir), count: counts.reduce((sum, n) => sum + n, 0), isAll: true }))
}

/** The person said yes: each one is looked at once more before it goes. */
async function dropLeftovers($: EngineInterface): Promise<string> {
  if (isWorking()) return `${WORKING} lassen sich die Stände löschen.`
  const p = await herePlaces($)
  let dropped = 0
  for (const v of await leftoversOf($)) if (await dropForeign($, v, p, await $.clock.now()).catch(() => false)) dropped += 1
  forgetOpens()
  await update($, view, () => ({ kind: 'liste' as const }))
  await refresh($)
  await measure($)
  return dropped === 1 ? '1 alte Sicherung ist gelöscht.' : `${dropped} alte Sicherungen sind gelöscht.`
}

async function askWipe($: EngineInterface): Promise<void> {
  const list = await refresh($)
  const dirs = [...new Set(list.map(s => s.vault))]
  if (!dirs.length) return void (await update($, notice, () => 'Hier gibt es keine Stände zu löschen.'))
  const isOther = await isBusyIn($, dirs)
  await update($, view, () => ({ kind: 'leeren' as const, vaults: dirs, count: list.length, isBusy: isOther }))
}

async function doWipe($: EngineInterface, dirs: readonly string[], o: { isAnyway?: boolean; isAll?: boolean } = {}): Promise<string> {
  if (isWorking()) return `${WORKING} lassen sich die Stände löschen.`
  if (!o.isAnyway && !o.isAll && (await isBusyIn($, dirs))) {
    await update($, view, now => (now.kind === 'leeren' ? { ...now, isBusy: true } : now))
    return `${BUSY} Es wurde nichts gelöscht.`
  }
  const known = new Map((await allVaults($, (await herePlaces($)).base)).map(v => [v.dir, v]))
  let kept = 0
  for (const dir of dirs) {
    const v = known.get(dir)
    if (!v) continue
    if (o.isAll && (await isBusyIn($, [dir]))) kept += 1
    else await removeVault($, v)
  }
  forgetOpens()
  await update($, view, () => ({ kind: 'liste' as const }))
  await refresh($)
  if (hasPane) await measure($)
  if (o.isAll) return kept ? `Aufgeräumt, bis auf ${kept === 1 ? '1 Ordner, in dem' : `${kept} Ordner, in denen`} gerade eine andere Sitzung arbeitet.` : 'Alle Stände aller Projekte sind gelöscht.'
  return 'Alle Stände dieses Projekts sind gelöscht.'
}

async function openPane($: EngineInterface): Promise<boolean> {
  if (!(await $.session.surfaces()).length) return false
  hasPane = true
  void measure($).catch(() => undefined)
  return (await $.ui.open({ id: PANE, title: 'Rettungsring' }).catch(() => undefined))?.isPlaced === true
}

/** Before a tool runs. Whatever goes wrong here is told once and never stops the tool. */
async function guard($: EngineInterface, touch: Touch, isAgent: boolean, o: { call?: string; renewAs?: string }): Promise<void> {
  try {
    const left = await inLine(() => protect($, touch, isAgent, o))
    if (!left.length || hasToldLeft) return
    hasToldLeft = true
    $.ui.toast(`Rettungsring: ${left.length === 1 ? '1 Ordner in diesem Befehl ist' : `${left.length} Ordner in diesem Befehl sind`} nicht gesichert.`)
  } catch (error) {
    $.ui.log(`Rettungsring: ${plainError(error)}`, { to: 'debug' })
    if (hasTold) return
    hasTold = true
    $.ui.toast('Rettungsring: Dieser Stand liess sich nicht sichern. Claude arbeitet ohne Sicherung weiter.')
  }
}

async function settle($: EngineInterface): Promise<void> {
  await inLine(async () => {
    await closeAll($)
    if (hasPane) await refresh($)
  })
}

async function cleanUp($: EngineInterface, days: number): Promise<void> {
  const p = await herePlaces($)
  const now = await $.clock.now()
  lastClean = now
  for (const v of await allVaults($, p.base)) await inLine(() => expire($, v, now, days)).catch(() => undefined)
  await squeeze($, p, now, inLine)
}

async function unwarn($: EngineInterface, id: string) { return update($, warnings, all => (all.some(w => w.id === id) ? all.filter(w => w.id !== id) : all)) }

export const register: Register = (on, options) => {
  const keeps = options.zeitmaschine !== 'aus'
  const brakes = options.bremse !== 'aus'
  const moves = options.bewegung !== 'aus'
  const days = Math.min(365, Math.max(1, Number(options.tage ?? 7) || 7))

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'rettung', description: 'Frühere Stände deiner Dateien ansehen und zurückholen. /rettung leeren löscht sie, /rettung test zeigt die Bremse zur Probe' })
    await update($, warnings, () => [])
    await update($, isBusy, () => false)
    void readFavorite($).then(code => update($, shared, () => code)).catch(() => undefined)
    lastClean = await $.clock.now()
    if (keeps) $.clock.after(15_000, () => void cleanUp($, days).catch(() => undefined))
    return next(e)
  })

  on('command.run', { command: 'rettung' }, async ($, e) => {
    const args = (e.args ?? '').trim().toLowerCase()
    if (args === 'test') {
      await update($, warnings, all => [...all.filter(w => !w.isTest), { id: 'probe', isTest: true, losses: [{ title: 'Löscht 128 Dateien, 4.2 MB', lines: ['src/komponenten', 'darin Kopf.tsx, Fuss.tsx, Karte.tsx und mehr'] }] }])
      return { text: 'Zur Probe: So meldet sich die Bremse. Es wird nichts gelöscht.' }
    }
    const list = await inLine(() => refresh($))
    if (args === 'leeren ja') return { text: list.length ? await inLine(() => doWipe($, [...new Set(list.map(s => s.vault))])) : 'Hier gibt es keine Stände zu löschen.' }
    if (args === 'leeren') {
      if (!list.length) return { text: 'Hier gibt es keine Stände zu löschen.' }
      await askWipe($)
      const isPlaced = await openPane($)
      return { text: `${list.length === 1 ? '1 Stand wird' : `${list.length} Stände werden`} gelöscht, sobald du es ${isPlaced ? 'im Rettungsring' : 'mit /rettung leeren ja'} bestätigst. Deine Dateien bleiben, wie sie sind.` }
    }
    await update($, view, () => ({ kind: 'liste' as const }))
    await update($, notice, () => '')
    if (await openPane($)) return { text: 'Der Rettungsring ist offen.' }
    if (!list.length) return { text: keeps ? 'Noch keine Stände. Der erste entsteht, sobald Claude etwas ändert.' : 'Keine Stände. Die Zeitmaschine ist ausgeschaltet.' }
    const now = (await $.clock.now()) + offset
    return { text: list.slice(0, 20).map(s => `${timeText(s.at + offset, now)} · ${s.project} · ${s.prompt} · ${standText(s, openIds().includes(s.id))}`).join('\n') }
  })

  if (keeps) {
    on('turn.start', async ($, e, next) => {
      if (e.agentId) return next(e)
      startTurn(e.text)
      hasToldLeft = false
      void readFavorite($).then(code => update($, shared, () => code)).catch(() => undefined)
      // What a sub-agent left open belongs to the turn before.
      void inLine(async () => { await closeAll($); await readAhead($) }).catch(() => undefined)
      return next(e)
    })
    on('turn.complete', async ($, e, next) => {
      if (!e.agentId) endTurn()
      else if (isMainActive()) return next(e)
      await settle($).catch(() => undefined)
      if ((await $.clock.now()) - lastClean > 3_600_000) $.clock.after(1000, () => void cleanUp($, days).catch(() => undefined))
      return next(e)
    })
    on('tool.call', { tool: ['Edit', 'Write', 'NotebookEdit', 'Bash', 'Monitor', 'mcp__terminal__run_in_terminal'] }, async ($, e, next) => {
      const touch = touchOf(e.tool, e as unknown as Record<string, unknown>)
      if (touch) await guard($, touch, e.agentId !== undefined, { call: e.tool_use_id })
      return next(e)
      // Keeping a state is a help, no gate: where it fails the tool runs as it would without it.
    }).catch(($, e, next) => next(e))
  }

  if (brakes) {
    on('tool.check', { tool: ['Bash', 'Monitor', 'mcp__terminal__run_in_terminal'] }, async ($, e, next) => {
      const verdict = await next(e)
      const command = (e.input as { command?: unknown } | null)?.command
      if (verdict.decision === 'deny' || typeof command !== 'string') return verdict
      const losses = await lossesOf($, command)
      if (!losses.length) return verdict
      const reason = reasonText(losses, e.approver !== undefined)
      if (e.approver === undefined) return { ...verdict, decision: 'deny' as const, reason }
      const id = e.tool_use_id
      if (id) braked.add(id)
      if (id) await update($, warnings, all => [...all.filter(w => w.id !== id && !w.isTest), { id, losses, isTest: false }].slice(-5))
      return { ...verdict, decision: 'ask' as const, reason: verdict.decision === 'ask' && verdict.reason ? `${reason} ${verdict.reason}` : reason }
      // Not knowing is no yes: the call goes to the person, and a no from beneath stays a no.
    }).catch(async ($, e, next) => {
      const verdict = await next(e)
      return verdict.decision === 'deny' ? verdict : { ...verdict, decision: 'ask' as const, reason: 'Rettungsring konnte diesen Befehl nicht prüfen. Schau ihn dir an, bevor du ihn erlaubst.' }
    })
    // The answer is given once the tool runs, or once the call has ended without it.
    on('tool.run', { tool: ['Bash', 'Monitor', 'mcp__terminal__run_in_terminal'] }, async ($, e, next) => {
      void unwarn($, e.tool_use_id).catch(() => undefined)
      // What this turn has made so far is in no state yet, and the command is about to destroy some of it.
      const touch = braked.delete(e.tool_use_id) && keeps ? touchOf(e.tool, e as unknown as Record<string, unknown>) : undefined
      if (touch && 'command' in touch) await guard($, touch, e.agentId !== undefined, { call: e.tool_use_id, renewAs: firstWords(short(touch.command)) })
      return next(e)
    }).catch(($, e, next) => next(e))
    on('tool.call', { tool: ['Bash', 'Monitor', 'mcp__terminal__run_in_terminal'] }, async ($, e, next) => {
      try {
        return await next(e)
      } finally {
        braked.delete(e.tool_use_id)
        void unwarn($, e.tool_use_id).catch(() => undefined)
      }
    }).catch(($, e, next) => next(e))

    on('ui.render', { component: 'Ask' }, async ($, e, next) => {
      const w = (await read($, warnings)).find(x => x.id === e.props.tool_use_id)
      if (!w) return next(e)
      const { Box, Text } = $.ui.resolve(e)
      return (
        <Box flexDirection="column">
          <Text bold color="warning">▟█▙ Halt, schau zuerst hin.</Text>
          {w.losses.slice(0, 4).map(l => (
            <Box flexDirection="column">
              <Text bold>{l.title}</Text>
              {l.lines.map(line => <Text>{`  ${line}`}</Text>)}
            </Box>
          ))}
          {await next(e)}
        </Box>
      )
    })
  }

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const all = await read($, warnings)
    const w = all[0]
    // On the terminal the question itself carries the details.
    if (!w || e.props.hasSurvey || (e.surface === 'terminal' && !w.isTest)) return next(e)
    const outfit = favoriteOf(options.lieblingskrabbe, await read($, shared))?.outfit ?? LIFEGUARD
    const elements = $.ui.resolve(e)
    const { Box, Text, Button } = elements
    return (
      <Box flexDirection="column">
        <Box flexDirection="row" alignItems="center" gap={1}>
          {e.surface !== 'terminal' && 'Svg' in elements ? <elements.Svg source={figure(STOPPING, outfit, moves)} alt="Eine Krabbe mit Stoppschild" width={90} height={72} isInteractive /> : <Text color={shellOf(outfit.tone).base}>▟█▙</Text>}
          <Box flexDirection="column" flexShrink={1}>
            <Text bold>Halt, schau zuerst hin.</Text>
            {w.losses.slice(0, 3).map((l, i) => (
              <Box key={`verlust:${i}`} flexDirection="column">
                <Text wrap="wrap">{l.title}</Text>
                {l.lines.slice(0, 6).map((line, k) => <Text key={`zeile:${i}:${k}`} dimColor wrap="truncate-end">{line}</Text>)}
              </Box>
            ))}
            {w.losses.length > 3 && <Text dimColor>{`und ${w.losses.length - 3} weitere Gefahren im selben Befehl`}</Text>}
            {all.length > 1 && <Text dimColor>{all.length === 2 ? 'Ein weiterer Befehl wartet.' : `${all.length - 1} weitere Befehle warten.`}</Text>}
            {w.isTest ? <Box flexDirection="row"><Button key="schliessen" onPress={() => unwarn($, w.id)}>{LABELS.close}</Button></Box> : <Text dimColor>Erlauben oder ablehnen kannst du in der Frage von Claude Code.</Text>}
          </Box>
        </Box>
        {await next(e)}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const elements = $.ui.resolve(e)
    const { Box, Text, Button, Code } = elements
    const [list, now, say, busy, code, clock, space] = await Promise.all([read($, stands), read($, view), read($, notice), read($, isBusy), read($, shared), $.clock.now(), read($, room)])
    const outfit = favoriteOf(options.lieblingskrabbe, code)?.outfit ?? LIFEGUARD
    const local = clock + offset
    const running = openIds()
    const standOf = (vault: string, id: string) => list.find(s => s.vault === vault && s.id === id)
    const head = (title: string, sub: string) => (
      <Box flexDirection="row" alignItems="center" gap={1}>
        {e.surface !== 'terminal' && 'Svg' in elements ? <elements.Svg source={figure(SAVING, outfit, moves && busy)} alt="Eine Krabbe mit Rettungsring" width={70} height={56} isInteractive /> : <Text color={shellOf(outfit.tone).base}>▟█▙</Text>}
        <Box flexDirection="column" flexShrink={1}>
          <Text bold wrap="wrap">{title}</Text>
          {sub !== '' && <Text dimColor wrap="wrap">{sub}</Text>}
        </Box>
      </Box>
    )
    const note = say !== '' && <Text key="meldung" color="warning" wrap="wrap">{say}</Text>
    const wait = busy && <Text dimColor>Einen Moment …</Text>
    const paths = (all: readonly string[], ink: string) => (
      <Box flexDirection="column" paddingLeft={1}>
        {all.slice(0, 200).map(path => <Text key={`pfad:${path}`} color={ink} wrap="truncate-start">{path}</Text>)}
        {all.length > 200 && <Text dimColor>{`und ${all.length - 200} weitere`}</Text>}
      </Box>
    )

    if (now.kind === 'plan') {
      const { plan } = now
      const s = standOf(plan.vault, plan.id)
      const parts = planParts(plan)
      const later = plan.later ?? []
      return (
        <Box flexDirection="column" gap={1}>
          {head(plan.only ? `${nameOf(`/${plan.only}`)} zurückholen?` : 'Diesen Stand zurückholen?', s ? `${s.project}, ${timeText(s.at + offset, local)}: ${s.prompt}` : '')}
          {note}
          {parts.map(part => (
            <Box key={part.key} flexDirection="column">
              <Text bold>{part.head}</Text>
              {paths(part.paths, part.key === 'remove' ? INK.gelöscht : part.key === 'create' ? INK.neu : INK.geändert)}
            </Box>
          ))}
          {plan.blocked.length > 0 && (
            <Box flexDirection="column">
              <Text bold>{`Lässt ${countText(plan.blocked.length)} in Ruhe`}</Text>
              {plan.blocked.slice(0, 50).map(b => <Text key={`blockiert:${b.path}`} dimColor wrap="wrap">{`${b.path}: ${b.why}`}</Text>)}
            </Box>
          )}
          {later.length > 0 && (
            <Box flexDirection="column">
              <Text bold>{`Lässt ${countText(later.length)} so, erst nach diesem Zug geändert`}</Text>
              {paths(later, INK.geändert)}
            </Box>
          )}
          {now.isBusy && <Text key="besetzt" color="warning" wrap="wrap">{`${BUSY} Was sie gerade schreibt, kann dabei verloren gehen.`}</Text>}
          {parts.length > 0 && <Text dimColor wrap="wrap">Der jetzige Zustand dieser Dateien wird zuerst gesichert. Auch das Zurückholen lässt sich also rückgängig machen.</Text>}
          <Box flexDirection="row" flexWrap="wrap" gap={1}>
            {parts.length > 0 && <Button key="ja" variant="primary" onPress={() => step($, () => doRestore($, now.isBusy === true))}>{now.isBusy ? LABELS.anyway : LABELS.yes}</Button>}
            {later.length > 0 && <Button key="spaetere" onPress={() => step($, () => askRestore($, plan.vault, plan.id, plan.only, true))}>{LABELS.later}</Button>}
            <Button key="nein" onPress={() => step($, () => showStand($, plan.vault, plan.id, plan.only))}>{LABELS.no}</Button>
          </Box>
          {wait}
        </Box>
      )
    }

    if (now.kind === 'leeren') {
      return (
        <Box flexDirection="column" gap={1}>
          {head(now.count === 1 ? 'Diesen einen Stand löschen?' : `Alle ${now.count} Stände löschen?`, now.isAll ? `aus allen Projekten, ${now.vaults.length === 1 ? '1 Ordner' : `${now.vaults.length} Ordner`}` : [...new Set(list.map(s => s.project))].join(', '))}
          {note}
          {now.isBusy && <Text key="besetzt" color="warning" wrap="wrap">{BUSY}</Text>}
          <Text wrap="wrap">Deine Dateien bleiben, wie sie sind. Zurückholen lässt sich danach nichts mehr, und das Löschen der Stände ist endgültig.</Text>
          <Box flexDirection="row" flexWrap="wrap" gap={1}>
            <Button key="leeren-ja" variant="primary" onPress={() => step($, async () => { const said = await doWipe($, now.vaults, { isAnyway: now.isBusy === true, isAll: now.isAll === true }); await update($, notice, () => said) })}>{now.isBusy ? LABELS.anyway : LABELS.wipeYes}</Button>
            <Button key="nein" onPress={() => update($, view, (): View => ({ kind: 'liste' }))}>{LABELS.no}</Button>
          </Box>
          {wait}
        </Box>
      )
    }

    if (now.kind === 'reste') {
      return (
        <Box flexDirection="column" gap={1}>
          {head(now.count === 1 ? '1 alte Sicherung löschen?' : `${now.count} alte Sicherungen löschen?`, 'von temporären Ordnern, vom System und von Claude Code')}
          {note}
          <Text wrap="wrap">Eine frühere Version hat sie angelegt, heute entstehen dort keine mehr. Die Stände deiner Projekte bleiben. Das Löschen ist endgültig.</Text>
          <Box flexDirection="row" flexWrap="wrap" gap={1}>
            <Button key="reste-ja" variant="primary" onPress={() => step($, async () => { const said = await dropLeftovers($); await update($, notice, () => said) })}>{LABELS.leftoversYes}</Button>
            <Button key="nein" onPress={() => update($, view, (): View => ({ kind: 'liste' }))}>{LABELS.no}</Button>
          </Box>
          {wait}
        </Box>
      )
    }

    if (now.kind === 'stand') {
      const { detail } = now
      const s = standOf(detail.vault, detail.id)
      const count = detail.changes.length
      const isDone = !detail.isSince
      return (
        <Box flexDirection="column" gap={1}>
          {head(s?.prompt ?? 'Stand', s ? `${s.project}, ${timeText(s.at + offset, local)}` : '')}
          {note}
          <Box flexDirection="row" flexWrap="wrap" gap={1}>
            <Button key="zurueck" onPress={() => update($, view, (): View => ({ kind: 'liste' }))}>{LABELS.back}</Button>
            <Button key="alles" variant="primary" onPress={() => step($, () => askRestore($, detail.vault, detail.id, ''))}>{LABELS.all}</Button>
          </Box>
          <Text dimColor wrap="wrap">{isDone ? `${countText(count)} in diesem Zug geändert. Zurückholen bringt den Zustand davor.` : `${countText(count)} seither anders. Der Zug wurde nicht abgeschlossen.`}</Text>
          <Box flexDirection="column">
            {detail.changes.slice(0, MAX_FILES).map(c => {
              const isOpen = c.path === detail.open
              return (
                <Box key={`datei:${c.path}`} flexDirection="column">
                  <Box flexDirection="row" gap={1}>
                    <Text bold color={INK[c.status]}>{MARK[c.status]}</Text>
                    <Button key={`zeigen:${c.path}`} plain onPress={() => step($, () => showStand($, detail.vault, detail.id, isOpen ? '' : c.path))}>{c.path.replace(/[\n\r\t]/g, '␤')}</Button>
                    <Text dimColor>{c.status}</Text>
                  </Box>
                  {isOpen && (
                    <Box flexDirection="column" gap={1} paddingLeft={2} paddingBottom={1}>
                      {detail.diff === '' ? <Text dimColor>Der Inhalt ist gleich, geändert haben sich nur die Rechte, oder die Datei ist leer.</Text> : detail.diff === 'binär' ? <Text dimColor>Keine Textdatei, darum kein Vergleich. Zurückholen geht trotzdem.</Text> : <Code source={detail.diff} format="diff" path={nameOf(`/${c.path}`)} />}
                      {detail.diff.length >= MAX_DIFF && <Text dimColor>Nur der Anfang des Vergleichs.</Text>}
                      <Box flexDirection="row"><Button key={`holen:${c.path}`} onPress={() => step($, () => askRestore($, detail.vault, detail.id, c.path))}>{LABELS.one}</Button></Box>
                    </Box>
                  )}
                </Box>
              )
            })}
            {count > MAX_FILES && <Text dimColor>{`und ${count - MAX_FILES} weitere, sie gehören zum ganzen Stand`}</Text>}
            {count === 0 && <Text dimColor>Seither ist nichts anders.</Text>}
          </Box>
          {s && s.notes.length > 0 && (
            <Box flexDirection="column">
              <Text bold>Nicht dabei</Text>
              {s.notes.map((n, i) => <Text key={`notiz:${i}`} dimColor wrap="wrap">{n}</Text>)}
            </Box>
          )}
          {wait}
        </Box>
      )
    }

    return (
      <Box flexDirection="column" gap={1}>
        {head('Rettungsring', list.length ? `${list.length === 1 ? '1 Stand' : `${list.length} Stände`}, aufbewahrt für ${days === 1 ? '1 Tag' : `${days} Tage`}` : keeps ? 'Noch keine Stände. Der erste entsteht, sobald Claude etwas ändert.' : 'Die Zeitmaschine ist ausgeschaltet.')}
        {note}
        <Box flexDirection="row" flexWrap="wrap" gap={1}>
          <Button key="neu" onPress={() => step($, async () => { await refresh($); await measure($) })}>{LABELS.reload}</Button>
          {list.length > 0 && <Button key="leeren" onPress={() => step($, () => askWipe($))}>{LABELS.wipe}</Button>}
          {space.vaults > 0 && <Button key="aufraeumen" onPress={() => step($, () => askTidy($))}>{LABELS.tidy}</Button>}
          {(space.leftovers ?? 0) > 0 && <Button key="reste" onPress={() => update($, view, (): View => ({ kind: 'reste', count: space.leftovers ?? 0 }))}>{LABELS.leftovers}</Button>}
        </Box>
        {space.vaults > 0 && <Text key="speicher" dimColor wrap="wrap">{`Speicher: ${sizeText(space.kb)} in ${space.vaults === 1 ? '1 Ordner' : `${space.vaults} Ordnern`}, über alle Projekte`}</Text>}
        {list.slice(0, MAX_ROWS).map(s => (
          <Box key={`stand:${s.vault}:${s.id}`} flexDirection="row" alignItems="center" gap={1}>
            <Box flexDirection="column" flexGrow={1} flexShrink={1} overflow="hidden">
              <Text bold wrap="truncate-end">{s.prompt}</Text>
              <Text dimColor wrap="truncate-end">{`${timeText(s.at + offset, local)} · ${s.project} · ${standText(s, running.includes(s.id))}${s.isWhole || s.kind === 'rettung' ? '' : ' · nicht alles gesichert'}`}</Text>
            </Box>
            <Button key={`ansehen:${s.vault}:${s.id}`} onPress={() => step($, () => showStand($, s.vault, s.id))}>{LABELS.look}</Button>
          </Box>
        ))}
        {list.length > MAX_ROWS && <Text dimColor>{`und ${list.length - MAX_ROWS} ältere`}</Text>}
        <Text dimColor wrap="wrap">Dateien mit Schlüsseln, wie .env, werden nie kopiert. Übersprungen werden auch node_modules, Build-Ordner, Caches, Filme, Ton, Archive und alles über 5 MB.</Text>
        {wait}
      </Box>
    )
  })
}
