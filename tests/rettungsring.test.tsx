import { expect, mock, test } from 'claude-code/testing'

import { dryRsync, findingsOf, isReadOnly, sqlLosses } from '../hooks/brake'
import { foreignOf, isPrivate, isWide, resolve, under } from '../hooks/paths'
import { dirtyOf, fixedOf, joinPlace, sizeText, someOf } from '../hooks/probe'
import { readShell } from '../hooks/shell'
import { firstWords, touchOf } from '../hooks/turns'
import { dropForeign, hashOf, sortOut } from '../hooks/vault'
import { planParts, reasonText, timeText } from '../hooks/words'

const known = { cwd: '/h/p', vars: { HOME: '/h' } }
const kinds = (src: string) => findingsOf(readShell(src, known), src, joinPlace).map(f => f.kind)
const rm = (src: string) => findingsOf(readShell(src, known), src, joinPlace).flatMap(f => (f.kind === 'rm' ? f.targets.map(t => (t.isUnknown ? `?${t.text}` : f.at.path === undefined ? `??${t.text}` : resolve(f.at.path, t.text))) : []))

test('rm -r is found wherever the shell would run it', () => {
  for (const src of ['rm -rf src', 'rm -fr src/', 'rm -r -f ./src', 'rm --recursive src', '/bin/rm -Rf src', '\\rm -rf src', 'sudo -u x rm -rf src', 'env A=1 rm -rf src', 'A=1 rm -rf src', 'timeout 5 rm -rf src', 'nohup rm -rf src &', 'true && rm -rf src', 'false || rm -rf src', '(rm -rf src)', '{ rm -rf src; }', 'if true; then rm -rf src; fi', 'case x in a) rm -rf src;; esac', 'f() { rm -rf src; }; f', "bash -c 'rm -rf src'", 'bash <<EOF\nrm -rf src\nEOF', 'eval "rm -rf src"', 'echo "$(rm -rf src)"', 'echo `rm -rf src`', 'D=src; rm -rf "$D"', 'cat <<X\ntext\nX\nrm -rf src', 'echo a \\\n && rm -rf src']) expect([src, rm(src)]).toEqual([src, ['/h/p/src']])
})

test('folders and names are worked out, and what is unknown is named, not guessed', () => {
  expect(rm('cd src && rm -rf teil')).toEqual(['/h/p/src/teil'])
  expect(rm("bash -c 'cd .. && rm -rf p'")).toEqual(['/h/p'])
  expect(rm('(cd src && ls); rm -rf teil')).toEqual(['/h/p/teil'])
  expect(rm('rm -rf ~ $HOME/x "${HOME}/a b" /')).toEqual(['/h', '/h/x', '/h/a b', '/'])
  expect(rm('rm -rf {a,b}/c')).toEqual(['/h/p/a/c', '/h/p/b/c'])
  expect(rm('rm -rf "$ZIEL"/x')).toEqual(['?"$ZIEL"/x'])
  expect(rm('cd "$ZIEL" && rm -rf x')).toEqual(['??x'])
  expect(rm('T=$(mktemp -d); rm -rf "$T"')).toEqual([])
  // A cd that may have failed is remembered, so that the folder is looked up first.
  expect(readShell('cd weg; rm -rf x', known).cmds.at(-1)?.at.needs).toEqual(['/h/p/weg'])
})

test('words in quotes, heredocs, messages and comments are no commands', () => {
  for (const src of ['echo "rm -rf src"', "git commit -m 'rm -rf src; DROP TABLE x'", "git commit -m \"$(cat <<'EOF'\nrm -rf src\ngit reset --hard\nEOF\n)\"", 'cat > x.sh <<EOF\nrm -rf src\nEOF', 'grep -r "rm -rf" .', '# rm -rf src', 'ls # git push --force', 'gh pr create --body "git push --force"', 'git log --grep="reset --hard"', 'rm datei.txt', 'npm run build', 'git push', 'git stash', 'git reset --soft HEAD~1', 'psql -c "select \'drop table x\'"', 'git push --force --dry-run']) expect([src, kinds(src)]).toEqual([src, []])
})

test('git, databases and find', () => {
  const cases: [string, string][] = [['git push -f', 'push'], ['git push origin +main', 'push'], ['git push origin :alt', 'push'], ['git -C x push --force-with-lease', 'push'], ['git reset --hard HEAD~2', 'reset'], ['git clean -xfd', 'clean'], ['git checkout .', 'discard'], ['git restore src', 'discard'], ['git switch -f main', 'discard'], ['git branch -D alt', 'branch'], ['git stash clear', 'stash'], ['npx supabase db reset', 'db'], ['pnpm prisma migrate reset', 'db'], ['bunx drizzle-kit push', 'db'], ['psql -c "TRUNCATE kunden"', 'db'], ['echo "drop table x" | psql', 'db'], ['psql < weg.sql', 'sqlfile'], ['find . -name x -delete', 'find'], ['find . -exec rm {} +', 'find'], ['ls | xargs rm -rf', 'piped'], ['rm -rf "src', 'unread']]
  for (const [src, kind] of cases) expect([src, kinds(src)[0]]).toEqual([src, kind])
  expect(findingsOf(readShell('ssh srv "rm -rf /x"', known), '', joinPlace)[0]?.isRemote).toBe(true)
  expect(sqlLosses("-- drop table a\nselect 'truncate b'; /* drop schema c */")).toEqual([])
})

test('only a line that surely changes nothing goes without a state', () => {
  for (const src of ['ls -la', 'git status && git diff | head', 'grep -r x . 2>/dev/null', 'cat a | wc -l', 'find . -name x']) expect([src, isReadOnly(readShell(src, known))]).toEqual([src, true])
  for (const src of ['echo x > a', 'python3 x.py', 'ls && touch a', 'find . -delete', 'sed -i s/a/b/ x', 'npm test', 'cat "a', 'git checkout x', 'sort -o a a']) expect([src, isReadOnly(readShell(src, known))]).toEqual([src, false])
})

test('paths, keys and lists', () => {
  expect(['.env', 'a/.env.local', 'x/id_rsa', 'k.pem', '.npmrc', 'secrets.json'].every(isPrivate)).toBe(true)
  expect(['.env.example', 'env.ts', 'keys.ts'].some(isPrivate)).toBe(false)
  expect(isWide('/h', '/h') && isWide('/', '/h') && isWide('/h/Desktop', '/h') && !isWide('/h/Desktop/p', '/h')).toBe(true)
  expect(under(['Über/x'])('über/X/tief')).toBe(true)
  expect(under(['a/b'])('a/bc')).toBe(false)
  expect(dirtyOf(' M a\0R  neu\0alt\0?? u\0 D weg\0MM ö b\0')).toEqual(['a', 'neu', 'ö b'])
  expect(someOf(['a', 'b', 'c', 'd', 'e', 'f'])).toEqual(['a', 'b', 'c', 'd', 'und 2 weitere'])
  expect([sizeText(3), sizeText(2048), sizeText(3 * 1048576)]).toEqual(['3 KB', '2.0 MB', '3.0 GB'])
  const l = sortOut('./a\0./gross.bin\0./gross.bin\0./.env\0./film.mp4\0./.git\0./innen/.git\0./innen/x\0./sub/package.json\0./sub/y\0', { isPlain: true, skipped: [] })
  expect([l.files, l.big, l.secrets, l.heavy, l.nested, l.projects]).toEqual([['a'], ['gross.bin'], 1, 1, 2, ['innen', 'sub']])
  expect([...l.blind].sort()).toEqual(['gross.bin', 'innen', 'sub'])
})

test('texts', () => {
  expect(firstWords('Bau  das\num')).toBe('Bau das um')
  expect(firstWords('Nimm sk-ant-abcdefghijk1234567890 bitte')).toBe('Nimm … bitte')
  expect(firstWords('<system-reminder>\nHeute ist <b>Montag</b>\n</system-reminder>\nBau das <div>um</div>')).toBe('Bau das <div>um</div>')
  expect(firstWords('Schau: <pasted_content id="ab12">\nFehler 7\n</pasted_content id="ab12">')).toBe('Schau: Fehler 7')
  expect(firstWords('')).toBe('Ohne Nachricht')
  expect(firstWords('x '.repeat(100)).length <= 80).toBe(true)
  const day = 86_400_000
  expect([timeText(day * 10 + 3_600_000, day * 10 + 7_200_000), timeText(day * 9, day * 10), timeText(day * 3, day * 10)]).toEqual(['heute 01:00', 'gestern 00:00', '4.1. 00:00'])
  expect(touchOf('Edit', { file_path: '/a' })).toEqual({ files: ['/a'] })
  expect(touchOf('Read', { file_path: '/a' })).toBe(undefined)
  expect(reasonText([{ title: 'Löscht 2 Dateien', lines: ['src'] }], true)).toBe('Rettungsring: Löscht 2 Dateien: src.')
  expect(planParts({ vault: '', id: '', only: '', token: '', create: [], overwrite: ['a'], remove: ['b', 'c'], blocked: [] }).map(p => p.head)).toEqual(['Überschreibt 1 Datei', 'Löscht 2 Dateien, die es damals nicht gab'])
})

/**
 * A small world beneath the mod: a disk in memory, and as much of git as the store asks for.
 * The store against the real git is tried out by hand; here it is about the way through the hooks.
 */
type Host = { core?: string; isPlaced?: boolean; isBroken?: boolean; isLost?: boolean; home?: string; tmp?: string; config?: string; root?: string; /** How long making one store takes. */ slowMs?: number; /** What `du` says of all stores together. */ roomKb?: () => number; /** Files besides the project's own. */ files?: string[]; /** Answers of the person's own git, or of rsync. */ says?: (argv: string[], cwd: string) => string | undefined }
type Note = { tree: string; note: string }
const hex = (text: string) => `${[...text].map(c => c.charCodeAt(0).toString(16).padStart(2, '0')).join('')}00`
const unhex = (sha: string) => (sha.match(/../g) ?? []).slice(0, -1).map(h => String.fromCharCode(Number.parseInt(h, 16))).join('')
const zero = (text = '') => text.split('\0').filter(Boolean)
function host(on: any, opts: Host = {}) {
  const clock = mock.clock(on, { now: 1_766_500_000_000 })
  mock.store(on)
  mock.env(on, { ...(opts.home === '' ? {} : { HOME: opts.home ?? '/h' }), ...(opts.config ? { CLAUDE_CONFIG_DIR: opts.config } : {}), TMPDIR: opts.tmp ?? '/var/folders/x/T/' })
  const disk = new Map<string, string>([['/h/p/package.json', '{}'], ['/h/p/a.txt', 'alt'], ['/h/p/src/b.txt', 'b'], ['/h/p/.env', 'KEY=1'], ['/h/p/dist/o.js', 'o'], ...(opts.files ?? []).map((p): [string, string] => [p, 'x'])])
  const log = { runs: [] as string[][], toasts: [] as string[], ran: 0 }
  const index = new Map<string, Map<string, string>>()
  const trees = new Map<string, Map<string, string>>()
  // Every store has refs of its own; `refs` shows those of all together.
  const stores = new Map<string, Map<string, Note>>()
  const allRefs = () => new Map([...stores.values()].flatMap(s => [...s]))
  const objects = new Map<string, Note>()
  const treeId = (m: Map<string, string>) => { const id = `t${JSON.stringify([...m].sort())}`; trees.set(id, new Map(m)); return id }
  const treeAt = (refs: Map<string, Note>, name: string) => trees.get(name) ?? trees.get(refs.get(name.replace('^{tree}', ''))?.tree ?? '') ?? new Map<string, string>()
  const keep = (note: Note, kind: string) => { const id = `${kind}${objects.size}`; objects.set(id, note); return id }
  const git = (argv: string[], file: string, stdin: string): string => {
    const root = argv[argv.indexOf('--work-tree') + 1] as string
    const a = argv.slice(argv.indexOf('--work-tree') + 2)
    const dir = argv[argv.indexOf('--git-dir') + 1] as string
    const refs = stores.get(dir) ?? new Map<string, Note>()
    stores.set(dir, refs)
    const ix = index.get(file) ?? new Map<string, string>()
    index.set(file, ix)
    switch (a[0]) {
      case 'ls-files': return [...ix].map(([p, s]) => `100644 ${s} 0\t${p}\0`).join('')
      case 'read-tree': index.set(file, a[1] === '--empty' ? new Map() : new Map(treeAt(refs, a[1] as string))); return ''
      case 'update-index':
        if (a.includes('--force-remove')) for (const p of zero(stdin)) ix.delete(p)
        else if (a.includes('--index-info')) for (const l of zero(stdin)) { const m = /^\d+ (\S+)\t(.*)$/s.exec(l) as RegExpExecArray; ix.set(m[2] as string, m[1] as string) }
        else for (const p of zero(stdin)) { const text = disk.get(`${root}/${p}`); if (text === undefined) ix.delete(p); else ix.set(p, hex(text)) }
        return ''
      case 'write-tree': return treeId(ix)
      case 'commit-tree': return keep({ tree: a[1] as string, note: stdin }, 'c')
      case 'hash-object': return keep({ tree: '', note: stdin }, 'b')
      case 'update-ref':
        if (a[1] === '--stdin') for (const l of stdin.split('\n')) refs.delete(l.replace('delete ', ''))
        else refs.set(a[1] as string, objects.get(a[2] as string) as Note)
        return ''
      case 'for-each-ref': return [...refs].filter(([r]) => !r.endsWith('/blind')).map(([r, c]) => `${r}\0${c.note}\0\n`).join('')
      case 'cat-file': return refs.get(a[2] as string)?.note ?? ''
      case 'ls-tree': return [...treeAt(refs, a.at(-1) as string)].map(([p, s]) => `100644 blob ${s}\t${p}\0`).join('')
      case 'diff-tree': {
        const [x, y] = [treeAt(refs, a.at(-2) as string), treeAt(refs, a.at(-1) as string)]
        return [...new Set([...x.keys(), ...y.keys()])].filter(p => x.get(p) !== y.get(p)).map(p => `${!x.has(p) ? 'A' : !y.has(p) ? 'D' : 'M'}\0${p}\0`).join('')
      }
      case 'checkout-index': for (const p of zero(stdin)) disk.set(`${root}/${p}`, unhex(ix.get(p) as string)); return ''
    }
    return a.includes('diff') ? 'diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-alt\n+neu\n' : ''
  }
  const below = (dir: string) => [...disk.keys()].filter(p => p.startsWith(dir === '/' ? '/' : `${dir}/`))
  on('process.run', async (_: unknown, e: any) => {
    const argv = [...e.argv] as string[]
    const init = e.init ?? e
    const cwd = init.cwd ?? '/h/p'
    log.runs.push(argv)
    const out = (stdout: string, exitCode = 0) => ({ value: { exitCode, stdout, stderr: exitCode ? 'kaputt' : '', isStdoutTruncated: false } })
    if (argv[0] === 'date') return out('+0100\n')
    if (argv.includes('init') && opts.slowMs) await clock.advance(opts.slowMs)
    const said = argv.includes('--work-tree') ? undefined : opts.says?.(argv, cwd)
    if (said !== undefined) return out(said)
    if (argv.includes('--work-tree')) return opts.isBroken ? out('', 1) : out(git(argv, init.env?.GIT_INDEX_FILE ?? '', init.stdin ?? ''))
    if (argv[0] === 'du' && argv[1] === '-sk') return out(`${opts.roomKb?.() ?? 8}\t${argv[2]}\n`)
    if (argv[0] === 'du') return out('8\ttotal\n')
    if (argv[0] === 'find' && argv.includes('-perm')) return out('')
    if (argv[0] === 'find' && argv.includes('.git')) {
      const tops = argv.slice(1, argv.indexOf('-xdev'))
      const all = below(cwd).map(p => `./${p.slice(cwd.length + 1)}`.replace(/\/\.git\/.*$/, '/.git')).filter(p => !p.includes('/dist/') && tops.some(t => t === '.' || p === t || p.startsWith(`${t}/`)))
      return out([...new Set(all)].map(p => `${p}\0`).join(''))
    }
    if (argv[0] === 'find') return out(argv.slice(1, argv.indexOf('!')).flatMap(p => (disk.has(p) ? [p] : below(p))).map(p => `${p}\0`).join(''))
    if (argv[0] === 'rm') {
      for (const p of argv.slice(3)) if (p.startsWith('./')) disk.delete(`${cwd}/${p.slice(2)}`)
      if (argv[1] === '-f') for (const p of argv.slice(3)) disk.delete(p)
      if (argv[1] === '-rf') { stores.delete(argv[3] as string); for (const p of below(argv[3] as string)) disk.delete(p) }
      return out('')
    }
    return argv.includes('rev-parse') ? out('', 128) : out('')
  })
  const miss = (path: string): never => { throw new Error(`ENOENT ${path}`) }
  const isDir = (path: string) => path === '/' || below(path).length > 0
  on('fs.stat', (_: unknown, e: { path: string }) => ({ value: disk.has(e.path) ? { kind: 'file', size: 3, mtimeMs: 0, isLink: false, realPath: e.path } : isDir(e.path) ? { kind: 'dir', size: 0, mtimeMs: 0, isLink: false, realPath: e.path } : miss(e.path) }))
  on('fs.exists', (_: unknown, e: { path: string }) => ({ value: disk.has(e.path) || isDir(e.path) }))
  on('fs.read', (_: unknown, e: { path: string }) => ({ value: disk.get(e.path) ?? miss(e.path) }))
  on('fs.write', (_: unknown, e: any) => { disk.set(e.path, String(e.text ?? e.data ?? e.content)); return { value: undefined } })
  on('fs.list', (_: unknown, e: { path: string }) => ({ value: [...new Set(below(e.path).map(p => p.slice(e.path === '/' ? 1 : e.path.length + 1).split('/')[0] as string))].map(name => ({ name, kind: disk.has(`${e.path}/${name}`) ? 'file' : 'dir', size: 1, mtimeMs: 0, isLink: false })) }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('session.root', () => ({ value: opts.root ?? '/h/p' }))
  on('session.info', () => ({ value: { transcriptPath: '', scratchpadDir: '/tmp/ablage' } }))
  on('session.cwd', () => { if (opts.isLost) throw new Error('weg'); return { value: opts.root ?? '/h/p' } })
  on('session.id', () => ({ value: 'sitzung-1' }))
  on('session.surfaces', () => ({ value: opts.isPlaced === false ? [] : ['desktop'] }))
  on('command.register', () => ({ value: { command: 'rettung' } }))
  on('ui.open', () => ({ value: { isPlaced: opts.isPlaced !== false } }))
  on('ui.toast', (_: unknown, e: { text: string }) => { log.toasts.push(e.text); return { value: undefined } })
  on('ui.log', () => ({ value: undefined }))
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  on('turn.complete', (_: unknown, e: { answer: string }) => ({ text: e.answer }))
  on('tool.check', () => ({ decision: opts.core ?? 'allow', reason: 'Kern' }))
  on('ui.render', ($: any, e: any) => { const { Text } = $.ui.resolve(e); return <Text>engine</Text> })
  let work: () => void | Promise<void> = () => undefined
  on('tool.call', async () => { log.ran += 1; await work(); return { result: {} } })
  return { clock, disk, log, stores, get refs() { return allRefs() }, does: (f: typeof work) => { work = f } }
}
type World = ReturnType<typeof host>
const BAND = { plugin: 'rettungsring', component: 'AbovePrompt', props: { hasSurvey: false, isWorking: false, bodyColumns: 90 } }
const PANE = { plugin: 'rettungsring', component: 'Pane', requestId: 'rettungsring', props: { title: 'Rettungsring', isFocused: false, bodyColumns: 40, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} } }
const start = ($: any) => $.session.start({ cwd: '/h/p', surface: 'desktop', isInteractive: true })
const check = ($: any, command: string, more: object = { approver: 'person', tool_use_id: 't1' }) => $.tool.check({ tool: 'Bash', input: { command }, ...more })
const sees = async ($: any, target: object, text: RegExp, surface = 'desktop') => {
  const ui = await $.ui.mount({ ...target, surface })
  const found = (await ui.find({ type: 'Text', text })) !== undefined
  await ui.unmount()
  return found
}
const press = async ($: any, key: string, target: object = PANE) => {
  const ui = await $.ui.mount({ ...target, surface: 'desktop' })
  await ui.press({ key })
  await ui.unmount()
}
const idOf = (h: World, kind: string) => [...h.refs].filter(([r, c]) => r.endsWith('/vor') && JSON.parse(c.note).kind === kind).map(([r]) => r.split('/')[2] as string)[0] as string
const vaultDir = (h: World) => ([...h.disk.keys()].find(p => p.endsWith('/ort.json')) as string).replace('/ort.json', '')
const turn = async ($: any, h: World, command: string, change: () => void) => {
  await $.turn.start({ text: 'Räum auf', turnId: 'z' })
  h.does(change)
  await $.tool.call({ tool: 'Bash', command, tool_use_id: 'w' })
  await $.turn.complete({ turnId: 'z', answer: 'Fertig', reason: 'completed' })
  await h.clock.advance(1000)
}

test('the brake asks the person and tells what would be lost', async ($: any, on) => {
  host(on)
  await start($)
  const verdict = await check($, 'cd /h/p && rm -rf src')
  expect(verdict.decision).toBe('ask')
  expect(verdict.reason).toContain('Löscht 1 Datei, 8 KB: src')
  expect(await sees($, BAND, /Halt, schau zuerst hin/)).toBe(true)
  expect(await sees($, BAND, /^Löscht 1 Datei, 8 KB$/)).toBe(true)
  // On the terminal the details stand above the app's own question, so the band stays free.
  expect(await sees($, BAND, /Halt/, 'terminal')).toBe(false)
  const ask = { plugin: 'rettungsring', component: 'Ask', requestId: 'site:ask:t1', props: { tool: 'Bash', input: { command: 'x' }, tool_use_id: 't1' } }
  expect(await sees($, ask, /Löscht 1 Datei/, 'terminal')).toBe(true)
  const ui = await $.ui.mount({ ...ask, surface: 'terminal' })
  expect(await ui.keepsBeneath()).toBe(true)
  await ui.unmount()
})

test('a target inside another counts once, and the whole project is named', async ($: any, on) => {
  host(on)
  await start($)
  expect((await check($, 'rm -rf src src/b.txt')).reason).toContain('Löscht 1 Datei, 8 KB: src')
  const all = (await check($, 'rm -rf src .')).reason as string
  expect(all).toContain('Löscht 5 Dateien, 8 KB: das ganze Projekt, in dem Claude arbeitet')
  expect(all.includes('src')).toBe(false)
})

test('a check that fails asks, and never lets through', async ($: any, on) => {
  host(on, { isLost: true })
  await start($)
  expect((await check($, 'rm -rf src')).decision).toBe('ask')
})

test('switched off, the brake leaves every verdict as it is', { options: { bremse: 'aus' } }, async ($: any, on) => {
  const opts: Host = {}
  host(on, opts)
  await start($)
  for (const core of ['allow', 'ask', 'deny']) {
    opts.core = core
    expect(await check($, 'rm -rf src')).toEqual({ decision: core, reason: 'Kern' })
  }
})

test('switched off, the time machine runs no git and keeps nothing', { options: { zeitmaschine: 'aus' } }, async ($: any, on) => {
  const h = host(on)
  await start($)
  await turn($, h, 'python3 x.py', () => { h.disk.set('/h/p/a.txt', 'neu') })
  await h.clock.advance(60_000)
  expect(h.log.ran).toBe(1)
  expect([h.refs.size, h.log.runs.filter(a => a.includes('git')).length]).toEqual([0, 0])
})

const expiry = (tage: unknown, days: number, isKept: boolean) => test(`states kept for ${JSON.stringify(tage)} days, looked at after ${days}`, { options: { tage } as never }, async ($: any, on) => {
  const h = host(on)
  await start($)
  await turn($, h, 'python3 x.py', () => { h.disk.set('/h/p/a.txt', 'neu') })
  await h.clock.advance(60_000)
  expect(h.refs.size > 0).toBe(true)
  await h.clock.advance(days * 86_400_000)
  await start($)
  await h.clock.advance(60_000)
  expect(h.refs.size > 0).toBe(isKept)
})
expiry(7, 6, true)
expiry(7, 8, false)
expiry(2, 3, false)
// A setting that makes no sense never empties the store at the start.
expiry(0, 0.5, true)
expiry(-5, 0.5, true)

test('the terminal gets a small crab of characters, the desktop the drawn one', async ($: any, on) => {
  host(on)
  await start($)
  await $.command.run({ command: 'rettung', args: 'test' })
  await $.command.run({ command: 'rettung', args: '' })
  for (const target of [BAND, PANE]) {
    expect(await sees($, target, /▟█▙/, 'terminal')).toBe(true)
    const ui = await $.ui.mount({ ...target, surface: 'terminal' })
    expect(await ui.find({ type: 'Svg' })).toBe(undefined)
    await ui.unmount()
    expect(await sees($, target, /▟█▙/)).toBe(false)
  }
})

test('without motion everything is still drawn', { options: { bewegung: 'aus' } }, async ($: any, on) => {
  host(on)
  await start($)
  await $.command.run({ command: 'rettung', args: 'test' })
  await $.command.run({ command: 'rettung', args: '' })
  for (const target of [BAND, PANE]) {
    const ui = await $.ui.mount({ ...target, surface: 'desktop' })
    const svg = JSON.stringify(await ui.find({ type: 'Svg' }))
    expect(svg.length > 200).toBe(true)
    expect(/animat|@keyframes/.test(svg)).toBe(false)
    await ui.unmount()
  }
})

test('the warning goes as soon as the allowed command runs', async ($: any, on) => {
  host(on)
  on('tool.run', () => ({ result: {} }))
  await start($)
  await check($, 'rm -rf src')
  expect(await sees($, BAND, /Halt/)).toBe(true)
  await $.tool.run({ tool: 'Bash', command: 'rm -rf src', tool_use_id: 't1' })
  expect(await sees($, BAND, /Halt/)).toBe(false)
})

test('the brake only ever makes things stricter', async ($: any, on) => {
  const opts: Host = {}
  host(on, opts)
  await start($)
  for (const core of ['allow', 'ask', 'deny']) {
    opts.core = core
    expect((await check($, 'ls -la')).decision).toBe(core)
    expect((await check($, 'rm -rf dist')).decision).toBe(core)
    expect((await check($, 'rm -rf src')).decision).toBe(core === 'deny' ? 'deny' : 'ask')
  }
  expect((await check($, 'ls -la')).reason).toBe('Kern')
})

test('with nobody to ask the command is refused and the model told why', async ($: any, on) => {
  host(on)
  await start($)
  const verdict = await check($, 'rm -rf src', { tool_use_id: 't2' })
  expect(verdict.decision).toBe('deny')
  expect(verdict.reason).toContain('niemand gefragt werden kann')
  expect(await sees($, BAND, /Halt/)).toBe(false)
})

test('the warning goes once the call has ended, and the sample can be closed', async ($: any, on) => {
  const h = host(on)
  await start($)
  await check($, 'rm -rf src', { approver: 'person', tool_use_id: 't3' })
  expect(await sees($, BAND, /Halt/)).toBe(true)
  // The kit asks the check itself, with nobody there: the call never reaches the tool.
  await $.tool.call({ tool: 'Bash', command: 'rm -rf src', tool_use_id: 't3' })
  await h.clock.advance(10)
  expect(h.log.ran).toBe(0)
  expect(await sees($, BAND, /Halt/)).toBe(false)
  await $.command.run({ command: 'rettung', args: 'test' })
  for (const surface of ['desktop', 'terminal']) expect(await sees($, BAND, /Löscht 128 Dateien/, surface)).toBe(true)
  await press($, 'schliessen', BAND)
  expect(await sees($, BAND, /Halt/)).toBe(false)
})

test('a turn is kept, shown, brought back after a second press, and that can be undone', async ($: any, on) => {
  const h = host(on)
  await start($)
  await turn($, h, 'python3 x.py', () => { h.disk.set('/h/p/a.txt', 'neu'); h.disk.delete('/h/p/src/b.txt'); h.disk.set('/h/p/c.txt', 'c'); h.disk.set('/h/p/.env', 'KEY=2') })
  expect((await $.command.run({ command: 'rettung', args: '' })).text).toBe('Der Rettungsring ist offen.')
  for (const surface of ['desktop', 'terminal']) {
    expect(await sees($, PANE, /^Räum auf$/, surface)).toBe(true)
    expect(await sees($, PANE, /p · 3 Dateien geändert$/, surface)).toBe(true)
  }
  const dir = vaultDir(h)
  await press($, `ansehen:${dir}:${idOf(h, 'zug')}`)
  expect(await sees($, PANE, /^3 Dateien in diesem Zug geändert/)).toBe(true)
  expect(await sees($, PANE, /mit Schlüsseln, wie \.env, wird nie kopiert/)).toBe(true)
  await press($, 'zeigen:a.txt')
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Code' })).toBeDefined()
  await ui.unmount()
  await press($, 'alles')
  expect(await sees($, PANE, /^Überschreibt 1 Datei$/)).toBe(true)
  expect(await sees($, PANE, /^Löscht 1 Datei, die es damals nicht gab$/)).toBe(true)
  expect(await sees($, PANE, /^Legt 1 Datei wieder an$/)).toBe(true)
  // Nothing happens before the second press.
  expect(h.disk.get('/h/p/a.txt')).toBe('neu')
  await press($, 'ja')
  expect([h.disk.get('/h/p/a.txt'), h.disk.get('/h/p/src/b.txt'), h.disk.has('/h/p/c.txt'), h.disk.get('/h/p/.env'), h.disk.get('/h/p/dist/o.js')]).toEqual(['alt', 'b', false, 'KEY=2', 'o'])
  expect(await sees($, PANE, /^3 Dateien zurückgeholt\. Der Stand von vorher steht zuoberst/)).toBe(true)
  await h.clock.advance(1000)
  await press($, `ansehen:${dir}:${idOf(h, 'rettung')}`)
  await press($, 'alles')
  await press($, 'ja')
  expect([h.disk.get('/h/p/a.txt'), h.disk.has('/h/p/src/b.txt'), h.disk.get('/h/p/c.txt')]).toEqual(['neu', false, 'c'])
  expect([...h.refs.values()].some(c => c.tree.includes(hex('KEY=')))).toBe(false)
})

test('one file alone, a changed disk asks again, and a running turn is waited for', async ($: any, on) => {
  const h = host(on)
  await start($)
  await turn($, h, 'python3 x.py', () => { h.disk.set('/h/p/a.txt', 'neu'); h.disk.set('/h/p/c.txt', 'c') })
  await $.command.run({ command: 'rettung', args: '' })
  const [dir, id] = [vaultDir(h), idOf(h, 'zug')]
  await press($, `ansehen:${dir}:${id}`)
  await press($, 'zeigen:a.txt')
  await press($, 'holen:a.txt')
  h.disk.set('/h/p/a.txt', 'von Hand')
  await press($, 'ja')
  expect(h.disk.get('/h/p/a.txt')).toBe('von Hand')
  expect(await sees($, PANE, /Das hier ist der neue Plan/)).toBe(true)
  await press($, 'ja')
  expect([h.disk.get('/h/p/a.txt'), h.disk.get('/h/p/c.txt')]).toEqual(['alt', 'c'])
  await press($, `ansehen:${dir}:${id}`)
  await $.turn.start({ text: 'Weiter', turnId: 'z2' })
  await press($, 'alles')
  expect(await sees($, PANE, /Claude arbeitet gerade/)).toBe(true)
})

test('a turn that only reads or changes nothing leaves no state', async ($: any, on) => {
  const h = host(on)
  await start($)
  await turn($, h, 'git status', () => undefined)
  await turn($, h, 'python3 x.py', () => undefined)
  expect(h.refs.size).toBe(0)
})

test('emptying asks first, in the pane and without one', async ($: any, on) => {
  const opts: Host = {}
  const h = host(on, opts)
  await start($)
  expect((await $.command.run({ command: 'rettung', args: 'leeren' })).text).toBe('Hier gibt es keine Stände zu löschen.')
  await turn($, h, 'python3 x.py', () => { h.disk.set('/h/p/a.txt', 'neu') })
  expect((await $.command.run({ command: 'rettung', args: 'leeren' })).text).toContain('im Rettungsring')
  expect(h.refs.size > 0).toBe(true)
  await press($, 'nein')
  expect(h.refs.size > 0).toBe(true)
  opts.isPlaced = false
  expect((await $.command.run({ command: 'rettung', args: '' })).text).toContain('p · Räum auf · 1 Datei geändert')
  expect((await $.command.run({ command: 'rettung', args: 'leeren' })).text).toContain('/rettung leeren ja')
  expect((await $.command.run({ command: 'rettung', args: 'leeren ja' })).text).toBe('Alle Stände dieses Projekts sind gelöscht.')
  expect([h.refs.size, h.disk.get('/h/p/a.txt')]).toEqual([0, 'neu'])
  const wiped = h.log.runs.filter(a => a[0] === 'rm' && a[1] === '-rf').map(a => a[3] as string)
  expect(wiped.length === 1 && /^\/h\/\.claude\/krabben\/rettungsring\/[0-9a-f]{16}$/.test(wiped[0] as string)).toBe(true)
})

test('a store that fails never holds up a tool, and says so once', async ($: any, on) => {
  const h = host(on, { isBroken: true })
  await start($)
  await turn($, h, 'python3 x.py', () => undefined)
  await turn($, h, 'python3 y.py', () => undefined)
  expect(h.log.ran).toBe(2)
  expect(h.log.toasts.length).toBe(1)
})

const places = { home: '/h', root: '/h/p', config: '/h/.claude', temps: [] as string[] }
test('throwaway folders and those of the system get no store, the own folder and the clouds do', () => {
  const kindOf = (path: string, more: object = {}) => foreignOf(path, { ...places, ...more })
  for (const path of ['/tmp/a', '/private/tmp/x/y', '/private/var/folders/q/T/z', '/var/tmp/a']) expect([path, kindOf(path)]).toEqual([path, 'temp'])
  for (const path of ['/System/Library/x', '/Library/a', '/Applications/B.app', '/usr/local/x', '/opt/werkzeug/x', '/etc/hosts', '/h/Library/Caches/a', '/h/.claude/projects/x', '/h/.claude/krabben/y']) expect([path, kindOf(path)]).toEqual([path, 'system'])
  for (const path of ['/h/q/a', '/h/Library/Mobile Documents/com/a', '/h/Library/CloudStorage/x/a', '/System/Volumes/Data/h/q/a', '/h/.claude/settings.json', '/tmpfoo/a', '/h/Libraryx']) expect([path, kindOf(path)]).toEqual([path, undefined])
  // The session's own folder comes first, even where it lies in a throwaway one.
  expect([kindOf('/private/tmp/app/src', { root: '/private/tmp/app' }), kindOf('/private/tmp/b', { root: '/private/tmp/app' })]).toEqual([undefined, 'temp'])
  expect(kindOf('/h/ablage/x', { temps: ['/h/ablage'] })).toBe('temp')
  // An odd setting never makes everything a throwaway folder.
  for (const temps of [[''], ['/'], ['/h'], ['tmp'], ['/h/Documents']]) for (const path of ['/h/q/a', '/h/Documents/a']) expect([temps, kindOf(path, { temps })]).toEqual([temps, undefined])
  expect(kindOf('/h/q/a', { root: '', home: '/', config: '' })).toBe(undefined)
})

test('a variable is only unknown where something else sets it', () => {
  const targets = (src: string) => findingsOf(readShell(src, { ...known, top: '/h/p' }), src, joinPlace).flatMap(f => (f.kind === 'rm' ? f.targets.map(t => `${t.isUnknown ? '?' : ''}${f.at.path === '/h/p' ? '' : `${f.at.path}:`}${t.text}`) : []))
  const cases: [string, string[]][] = [
    ['S=dist\nrm -rf $S/out\nfor f in $S/*.png; do echo $f; done', ['dist/out']],
    ['export D=dist; rm -rf $D', ['dist']], ['readonly D=dist; rm -rf $D', ['dist']],
    ['for d in dist build; do rm -rf "$d"; done', ['dist', 'build']],
    ['for a in x y; do for b in 1 2; do rm -rf $a/$b; done; done', ['x/1', 'x/2', 'y/1', 'y/2']],
    ['for d in a b\ndo\n  if [ -d $d ]; then rm -rf $d; fi\ndone; rm -rf c', ['a', 'b', 'c']],
    ['T=$(mktemp -d); mkdir -p $T/a; rm -rf "$T/a"', []],
    ['cd "$(git rev-parse --show-toplevel)" && rm -rf dist', ['dist']], ['rm -rf "$(pwd)/a"', ['/h/p/a']],
    // What may have changed stays unknown.
    ['S=dist; read -r S; rm -rf $S', ['?$S']], ['S=a; for S in $X; do rm -rf $S; done', ['?$S']], ['S=a; unset S; rm -rf "$S"', ['?"$S"']], ['S=a; printf -v S x; rm -rf $S', ['?$S']],
    ['for d in *; do rm -rf $d; done', ['?$d']], ['for d in a $X; do rm -rf $d; done', ['?$d']], ['for d in a b; do d=c; rm -rf $d; done', ['?$d']], ['for d in a b; do echo; done; rm -rf $d', ['?$d']],
    ['T=$(mktemp -d); rm -rf "$T/../a"', ['?"$T/../a"']], ['T=$(mktemp -d); rm -rf "x$T/a"', ['?"x$T/a"']], ['T=$(mktemp -d); rm -rf "$T$X"', ['?"$T$X"']],
    ['declare -i D=dist; rm -rf $D', ['?$D']],
    ['cd x && rm -rf "$(git rev-parse --show-toplevel)/a"', ['?/h/p/x:"$(git rev-parse --show-toplevel)/a"']],
  ]
  for (const [src, want] of cases) expect([src, targets(src)]).toEqual([src, want])
})

test('worktrees, git rm, rsync and find before a pipe are noticed', () => {
  for (const [src, kind] of [['git worktree remove --force ../wt', 'worktree'], ['git worktree remove -f ../wt', 'worktree'], ['git rm -rf docs', 'discard'], ['rsync -a --delete dist/ docs/', 'rsync'], ['rsync -a --delete-after dist/ srv:docs', 'rsync'], ['find dist -type f | xargs rm -f', 'find'], ['find dist | grep a | xargs rm', 'piped']] as const) expect([src, kinds(src)]).toEqual([src, [kind]])
  for (const src of ['git worktree remove ../wt', 'git worktree list', 'git rm -r docs', 'git rm -rf --cached docs', 'rsync -a dist/ docs/', 'rsync -an --delete dist/ docs/']) expect([src, kinds(src)]).toEqual([src, []])
  const listing = (src: string) => findingsOf(readShell(src, known), src, joinPlace).flatMap(f => (f.kind === 'find' ? [f.args?.join(' ')] : []))
  expect(listing("find a -name x -o -name y | xargs rm")).toEqual(['a ( -name x -o -name y ) -print0'])
  expect(listing('find a -name x -prune -o -type f -print0 | xargs -0 rm')).toEqual(['a -name x -prune -o -type f -print0'])
})

const reasonOf = async ($: any, command: string) => { const v = await check($, command); return v.decision === 'ask' ? v.reason as string : v.decision as string }
test('a repository in a throwaway folder is only stopped for with work that lies nowhere else', async ($: any, on) => {
  const state = { status: '', remote: 'origin\n', ahead: '0\n' }
  host(on, { files: ['/tmp/klon/.git/HEAD', '/tmp/klon/a.ts', '/tmp/lose/a.ts'], says: argv => (argv.includes('status') ? state.status : argv.includes('remote') ? state.remote : argv.includes('rev-list') ? state.ahead : undefined) })
  await start($)
  expect(await reasonOf($, 'rm -rf /tmp/lose')).toBe('allow')
  expect(await reasonOf($, 'rm -rf /tmp/klon')).toBe('allow')
  state.status = '?? neu.ts\0'
  expect(await reasonOf($, 'rm -rf /tmp/klon')).toContain('/tmp/klon')
  Object.assign(state, { status: '', ahead: '2\n' })
  expect(await reasonOf($, 'rm -rf /tmp/klon')).toContain('/tmp/klon')
  // Without a server there is none that commits could be missing on.
  state.remote = ''
  expect(await reasonOf($, 'rm -rf /tmp/klon')).toBe('allow')
})

test('a worktree is stopped for with new files and keys, rsync with what it would delete', async ($: any, on) => {
  const state = { status: '', ignored: '', gone: '' }
  host(on, { files: ['/h/wt/.git', '/h/wt/neu.txt', '/h/p/docs/alt.md'], says: argv => (argv[0] === 'rsync' ? state.gone : argv.includes('list') ? 'worktree /h/p\nHEAD 1\n\nworktree /h/wt\n' : argv.includes('--ignored') ? state.ignored : argv.includes('status') ? state.status : argv.includes('--is-inside-work-tree') ? 'true\n' : undefined) })
  await start($)
  expect(await reasonOf($, 'git worktree remove --force ../wt')).toBe('allow')
  Object.assign(state, { status: '?? neu.txt\0 M a.txt\0', ignored: '!! .env\0!! log.txt\0' })
  expect(await reasonOf($, 'git worktree remove --force ../wt')).toContain('Löscht einen Worktree mit 3 Dateien, die nicht committet sind: .env, neu.txt, a.txt')
  expect(await reasonOf($, 'rsync -a --delete dist/ docs/')).toBe('allow')
  state.gone = '*deleting   alt.md\n>f+++++++ b.md\n'
  expect(await reasonOf($, 'rsync -a --delete dist/ docs/')).toContain('docs/alt.md')
  expect(await reasonOf($, 'rsync -a --delete dist/ srv:docs/')).toContain('auf einem anderen Rechner')
})

test('rsync told to be quiet, or to print in its own way, is not taken for one that deletes nothing', () => {
  const dry = (src: string) => findingsOf(readShell(src, known), src, joinPlace).flatMap(f => (f.kind === 'rsync' ? [dryRsync(f.args)] : []))[0]
  expect(dry('rsync -aq --delete dist/ docs/')).toEqual(['--dry-run', '--itemize-changes', '-a', '--delete', 'dist/', 'docs/'])
  expect(dry('rsync -q -a --quiet --delete dist/ docs/')).toEqual(['--dry-run', '--itemize-changes', '-a', '--delete', 'dist/', 'docs/'])
  for (const flag of ['--out-format=%n', '--log-format=%n', '--info=del0']) expect(dry(`rsync -a ${flag} --delete dist/ docs/`)).toBe(undefined)
})

test('a clone deeper in a temp folder is asked about where it holds work of its own', async ($: any, on) => {
  const state = { remote: 'origin\n', ahead: '1\n' }
  host(on, { files: ['/tmp/arbeit/klon/.git/HEAD', '/tmp/arbeit/klon/a.ts'], says: argv => (argv[0] === 'find' && argv.includes('-maxdepth') ? '/tmp/arbeit/klon/.git\0' : argv.includes('status') ? '' : argv.includes('remote') ? state.remote : argv.includes('rev-list') ? state.ahead : undefined) })
  await start($)
  expect(await reasonOf($, 'rm -rf /tmp/arbeit')).toContain('Löscht')
  state.ahead = '0\n'
  expect(await reasonOf($, 'rm -rf /tmp/arbeit')).toBe('allow')
  // A repository made for a try, with no server, is thrown away without a question.
  Object.assign(state, { remote: '', ahead: '1\n' })
  expect(await reasonOf($, 'rm -rf /tmp/arbeit')).toBe('allow')
})

const vaultRoots = (h: World) => [...h.disk].filter(([p]) => p.endsWith('/ort.json')).map(([, text]) => JSON.parse(text).root as string).sort()
const keptIn = (h: World) => [...h.refs].filter(([r]) => r.endsWith('/vor')).flatMap(([, c]) => [...c.tree.matchAll(/\["([^"]+)","/g)].map(m => m[1] as string)).sort()
const during = async ($: any, h: World, tool: object) => { let seen: string[] = []; await $.turn.start({ text: 'Los', turnId: 'z' }); h.does(() => { seen = vaultRoots(h) }); await $.tool.call({ tool_use_id: 'w', ...tool }); return seen }
const bash = (command: string) => ({ tool: 'Bash', command })
const far = ['/tmp/ablage/live/a.png', '/h/bilder/x.png', '/h/bilder/y.png', '/h/bilder/alt/z.png', '/Library/Fonts/f.txt', '/h/.claude/projects/s/notiz.md']

for (const [command, roots] of [
  ['python3 x.py /tmp/ablage/live/a.png /Library/Fonts/f.txt', ['/h/p']], ['cd /tmp/ablage/live && node x.mjs', ['/h/p']],
  ['cp /h/bilder/x.png b.png', ['/h/p']], ['open /h/bilder', ['/h/p']], ['sips -Z 9 /h/bilder/x.png --out /tmp/ablage/k.png', ['/h/p']],
  ['python3 x.py /h/bilder/x.png', ['/h/bilder', '/h/p']], ['python3 x.py /h/bilder /h/bilder/alt', ['/h/bilder', '/h/p']],
] as [string, string[]][]) test(`folders that get a store: ${command}`, async ($: any, on) => {
  const h = host(on, { files: far })
  await start($)
  expect(await during($, h, bash(command))).toEqual(roots)
})

test('a folder elsewhere is kept whole where a command runs in it or names it, else only the file', async ($: any, on) => {
  const h = host(on, { files: far })
  await start($)
  await during($, h, bash('python3 x.py /h/bilder/x.png'))
  expect(keptIn(h)).toEqual(['a.txt', 'package.json', 'src/b.txt', 'x.png'])
  // The same turn goes on in the folder itself: what was kept in part becomes whole.
  await $.tool.call({ ...bash('cd /h/bilder && node y.mjs'), tool_use_id: 'w2' })
  expect(keptIn(h)).toEqual(['a.txt', 'alt/z.png', 'package.json', 'src/b.txt', 'x.png', 'y.png'])
  await $.turn.complete({ turnId: 'z', answer: 'Fertig', reason: 'completed' })
  // Nothing changed: the store elsewhere goes at once, the one of the project is ready for the next turn.
  expect(vaultRoots(h)).toEqual(['/h/p'])
})

test('an edited file of Claude or the system is kept alone, a throwaway one never', async ($: any, on) => {
  const h = host(on, { files: far })
  await start($)
  await during($, h, { tool: 'Edit', file_path: '/tmp/ablage/live/a.png', old_string: 'x', new_string: 'y' })
  expect(h.refs.size).toBe(0)
  await during($, h, { tool: 'Edit', file_path: '/h/.claude/projects/s/notiz.md', old_string: 'x', new_string: 'y' })
  expect([vaultRoots(h), keptIn(h)]).toEqual([['/h/.claude/projects/s', '/h/p'], ['notiz.md']])
})

test('a pattern that hits more than is kept by name keeps its folder, or says what stays out', async ($: any, on) => {
  const names = Array.from({ length: 130 }, (_, i) => `n${i}.txt`)
  const h = host(on, { files: [...names.map(n => `/h/bilder/${n}`), ...names.map(n => `/h/Desktop/${n}`)] })
  await start($)
  await during($, h, bash('rm /h/bilder/*.txt'))
  expect(keptIn(h).filter(p => p.endsWith('.txt') && p.startsWith('n')).length).toBe(130)
  expect(h.log.toasts).toEqual([])
  // The desktop is never kept whole.
  await during($, h, bash('rm /h/Desktop/*.txt'))
  expect(h.log.toasts).toEqual(['Rettungsring: 1 Ordner in diesem Befehl ist nicht gesichert.'])
})

test('a pattern that cannot be worked out keeps its folder', async ($: any, on) => {
  const h = host(on, { files: far })
  await start($)
  await during($, h, bash('rm /h/bilder/[xy].png'))
  expect(keptIn(h)).toEqual(['a.txt', 'alt/z.png', 'package.json', 'src/b.txt', 'x.png', 'y.png'])
})

test('a pattern starts from the folder before its first star', () => {
  for (const [pattern, dir] of [['*.txt', '.'], ['/*', '/'], ['a/b*/c', 'a/'], ['/x/a\\ b/[ab]', '/x/a b/'], ['../n?', '../']]) expect([pattern, fixedOf(pattern as string)]).toEqual([pattern, dir])
})

test('a session that stands in the temp folder itself is kept as well', async ($: any, on) => {
  const h = host(on, { root: '/private/tmp', files: ['/private/tmp/notiz.md'] })
  await start($)
  await during($, h, { tool: 'Edit', file_path: '/private/tmp/notiz.md', old_string: 'x', new_string: 'y' })
  expect(keptIn(h)).toEqual(['notiz.md'])
})

const seed = async (h: World, root: string, more: object = {}, name?: string) => { const dir = `/h/.claude/krabben/rettungsring/${name ?? (await hashOf(root))}`; h.disk.set(`${dir}/ort.json`, JSON.stringify({ root, kind: 'ordner', ...more })); return dir }
const olds = ['/private/tmp/ablage/live', '/System/Library/Bilder', '/h/.claude/projects/s', '/h/q', '/h/Library/Mobile Documents/com/brief', '/h/weg']
const wipes = (h: World) => h.log.runs.filter(a => a[0] === 'rm' && a[1] === '-rf').map(a => a[3] as string)
for (const [name, opts, gone] of [
  ['takes the old throwaway and system ones, never a project', {}, olds.slice(0, 3)],
  ['takes nothing without a home', { home: '', config: '/h/.claude' }, []], ['takes nothing where the home is the root', { home: '/', config: '/h/.claude' }, []], ['takes nothing where the home itself is a throwaway folder', { home: '/tmp/h', config: '/h/.claude' }, []],
  ['trusts no odd TMPDIR', { tmp: '/' }, olds.slice(0, 3)], ['trusts no TMPDIR around projects', { tmp: '/h/q' }, olds.slice(0, 3)],
] as [string, Host, string[]][]) test(`the button for old throwaway states ${name}`, async ($: any, on) => {
  const h = host(on, opts)
  for (const root of olds) h.stores.set(await seed(h, root), new Map([[`refs/states/${root.length}/vor`, { tree: '', note: JSON.stringify({ v: 1, at: 1_766_500_000_000, prompt: 'x', kind: 'zug', session: 'a', mode: 'ganz', hasHoles: false, absent: [], tight: [], notes: [] }) }]]))
  // Made by today's rules, for a session that itself stood there; one with another name than its folder; one in use.
  await seed(h, '/private/tmp/sitzung', { v: 2 })
  h.stores.set(await seed(h, '/private/tmp/sitzung', { v: 2 }), new Map(h.refs))
  h.stores.set(await seed(h, '/private/tmp/falsch', {}, '0123456789abcdef'), new Map(h.refs))
  const busy = await seed(h, '/private/tmp/offen')
  h.disk.set(`${busy}/offen-andere.json`, JSON.stringify({ id: 'x', at: 1_766_500_000_000 }))
  await start($)
  await h.clock.advance(16_000)
  // Nothing goes by itself: it takes the button and a yes.
  expect(wipes(h)).toEqual([])
  await $.command.run({ command: 'rettung', args: '' } as any)
  await h.clock.advance(100)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(Boolean(await ui.find({ key: 'reste' }))).toBe(gone.length > 0)
  if (gone.length) {
    await ui.press({ key: 'reste' })
    expect(wipes(h)).toEqual([])
    await ui.press({ key: 'reste-ja' })
    await h.clock.advance(100)
  }
  await ui.unmount()
  expect(wipes(h).sort()).toEqual((await Promise.all(gone.map(async root => `/h/.claude/krabben/rettungsring/${await hashOf(root)}`))).sort())
})

test('nothing is removed on a wrong or empty base path', async () => {
  const removed: string[] = []
  const $ = { process: { run: async (argv: string[]) => { removed.push(argv.join(' ')); return { exitCode: 0, stdout: '', stderr: '' } } }, fs: { list: async () => [] } } as any
  const root = '/private/tmp/alt'
  const base = '/h/.claude/krabben/rettungsring'
  const good = { ...places, base, tmp: '' }
  const name = await hashOf(root)
  const drop = async (p: object, dir = `${base}/${name}`, at = root) => dropForeign($, { dir, root: at, kind: 'ordner', isOld: true }, { ...good, ...p }, 1_766_500_000_000)
  for (const [p, dir, at] of [
    [{ base: '' }], [{ base: '' }, name], [{ base: '/' }, `/${name}`], [{ base: '/h/q' }, `/h/q/${name}`], [{ base: '/h/.claude/krabben' }, `/h/.claude/krabben/${name}`],
    [{ config: '' }], [{ config: '/', base: '/krabben/rettungsring' }, `/krabben/rettungsring/${name}`], [{ home: '' }], [{ home: '/' }],
    [{}, `/h/anders/krabben/rettungsring/${name}`], [{}, `${base}/tiefer/${name}`], [{}, base], [{}, `${base}/0123456789abcdef`],
    [{}, `${base}/${await hashOf('tmp/alt')}`, 'tmp/alt'], [{}, `${base}/${await hashOf('')}`, ''], [{}, `${base}/${await hashOf('/tmp/../h/q')}`, '/tmp/../h/q'], [{}, `${base}/${await hashOf('/h/q')}`, '/h/q'],
  ] as [object, string?, string?][]) expect([p, dir, at, await drop(p, dir, at)]).toEqual([p, dir, at, false])
  expect(removed).toEqual([])
  expect(await drop({})).toBe(true)
  expect(removed).toEqual([`rm -rf -- ${base}/${name}`])
})

test('all stores together keep to a limit: empty ones and old states go, the newest of each folder stays', async ($: any, on) => {
  let h: World
  h = host(on, { roomKb: () => 3 * 1024 * 1024 })
  const day = 86_400_000
  const state = (n: number) => [`refs/states/s${n}/vor`, { tree: '', note: JSON.stringify({ v: 1, at: 1_766_500_000_000 - n * day, prompt: 'x', kind: 'zug', session: 'a', mode: 'ganz', hasHoles: false, absent: [], tight: [], notes: [] }) }] as [string, Note]
  const dir = await seed(h, '/h/q', { v: 2 })
  h.stores.set(dir, new Map([state(0.5), state(0.6), state(3), state(4)]))
  const other = await seed(h, '/h/r', { v: 2 })
  h.stores.set(other, new Map([state(5)]))
  await start($)
  await h.clock.advance(16_000)
  expect([...(h.stores.get(dir) ?? new Map()).keys(), ...(h.stores.get(other) ?? new Map()).keys()].map(r => r.split('/')[2])).toEqual(['s0.5', 's0.6', 's5'])
})

test('a repository in a folder that is deleted or moved gets a state of its own', async ($: any, on) => {
  const files = ['/h/w/kunde/notiz.txt', '/h/w/kunde/site/.git/HEAD', '/h/w/kunde/site/a.ts', '/h/w/fern/.git/HEAD', '/h/w/fern/b.ts']
  const h = host(on, { root: '/h/w', files })
  await start($)
  expect(await during($, h, bash('python3 x.py kunde'))).toEqual(['/h/w'])
  expect(await during($, h, bash('mv kunde kunde-alt'))).toEqual(['/h/w', '/h/w/kunde/site'])
  expect(keptIn(h)).toEqual(['a.ts', 'kunde/notiz.txt'])
})

test('a repository in a folder that goes and is over the limit is kept, and the rest is said to stay out', async ($: any, on) => {
  const files = ['/h/w/kunde/site/.git/HEAD', '/h/w/kunde/site/a.ts', ...Array.from({ length: 50 }, (_, i) => `/h/w/kunde/lose/n${i}`)]
  const h = host(on, { root: '/h/w', files, says: argv => (argv[0] === 'sh' && argv[2]?.includes('%z') ? '999999999\n' : undefined) })
  await start($)
  expect(await during($, h, bash('mv kunde alt'))).toEqual(['/h/w', '/h/w/kunde/site'])
  expect(keptIn(h)).toEqual(['a.ts'])
  expect(h.log.toasts).toEqual(['Rettungsring: 1 Ordner in diesem Befehl ist nicht gesichert.'])
})

const many = Array.from({ length: 11 }, (_, i) => `/h/w/k${i}`)
test('a command over many projects keeps them all', async ($: any, on) => {
  const h = host(on, { files: many.flatMap(d => [`${d}/package.json`, `${d}/i.html`]) })
  await start($)
  expect((await during($, h, bash(`sed -i s/a/b/ ${many.map(d => `${d}/i.html`).join(' ')}`))).length).toBe(12)
  expect(h.log.toasts).toEqual([])
})

test('where time runs out the named files are kept, and what stays out is said once', async ($: any, on) => {
  const h = host(on, { slowMs: 2500, files: many.flatMap(d => [`${d}/package.json`, `${d}/i.html`]) })
  await start($)
  const command = `sed -i s/a/b/ ${many.map(d => `${d}/i.html`).join(' ')}`
  expect((await during($, h, bash(command))).length).toBe(8)
  expect(keptIn(h).filter(p => p === 'i.html').length).toBe(7)
  expect(keptIn(h).filter(p => p === 'package.json').length).toBe(5)
  expect(h.log.toasts).toEqual(['Rettungsring: 4 Ordner in diesem Befehl sind nicht gesichert.'])
  expect([...h.refs.values()].some(c => c.note.includes('Im selben Befehl nicht gesichert: k'))).toBe(true)
})

test('what a turn made is kept right before an allowed command destroys it', async ($: any, on) => {
  const h = host(on)
  on('tool.run', () => ({ result: {} }))
  await start($)
  await $.turn.start({ text: 'Räum auf', turnId: 'z' })
  await $.tool.call({ tool: 'Write', file_path: '/h/p/src/neu.ts', content: 'viel Arbeit', tool_use_id: 'w1' })
  h.disk.set('/h/p/src/neu.ts', 'viel Arbeit')
  expect((await check($, 'rm -rf src', { approver: 'person', tool_use_id: 'w2' })).decision).toBe('ask')
  await $.tool.run({ tool: 'Bash', command: 'rm -rf src', tool_use_id: 'w2' })
  h.disk.delete('/h/p/src/neu.ts')
  h.disk.delete('/h/p/src/b.txt')
  await $.turn.complete({ turnId: 'z', answer: 'Fertig', reason: 'completed' })
  await $.command.run({ command: 'rettung', args: '' })
  expect(await sees($, PANE, /^Vor: rm -rf src$/)).toBe(true)
  expect(await sees($, PANE, /^Räum auf$/)).toBe(true)
  const id = [...h.refs].filter(([r, c]) => r.endsWith('/vor') && c.note.includes('Vor: rm')).map(([r]) => r.split('/')[2])[0]
  await press($, `ansehen:${vaultDir(h)}:${id}`)
  await press($, 'alles')
  await press($, 'ja')
  expect([h.disk.get('/h/p/src/neu.ts'), h.disk.get('/h/p/src/b.txt')]).toEqual(['viel Arbeit', 'b'])
})

test('what changed after the turn stays, unless it is asked for', async ($: any, on) => {
  const h = host(on)
  await start($)
  await turn($, h, 'python3 x.py', () => { h.disk.set('/h/p/a.txt', 'neu') })
  h.disk.set('/h/p/src/b.txt', 'später')
  h.disk.set('/h/p/später.txt', 's')
  await $.command.run({ command: 'rettung', args: '' })
  await press($, `ansehen:${vaultDir(h)}:${idOf(h, 'zug')}`)
  await press($, 'alles')
  expect(await sees($, PANE, /^Überschreibt 1 Datei$/)).toBe(true)
  expect(await sees($, PANE, /^Lässt 2 Dateien so, erst nach diesem Zug geändert$/)).toBe(true)
  await press($, 'spaetere')
  expect(await sees($, PANE, /^Überschreibt 2 Dateien$/)).toBe(true)
  await press($, 'nein')
  await press($, 'alles')
  await press($, 'ja')
  expect([h.disk.get('/h/p/a.txt'), h.disk.get('/h/p/src/b.txt'), h.disk.get('/h/p/später.txt')]).toEqual(['alt', 'später', 's'])
})

const buttonText = async ($: any, key: string) => {
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const found = JSON.stringify(await ui.find({ type: 'Button', key }) ?? '')
  await ui.unmount()
  return found
}
test('another session at work in the folder is told of, and stale signs of one are not', async ($: any, on) => {
  const h = host(on)
  await start($)
  await turn($, h, 'python3 x.py', () => { h.disk.set('/h/p/a.txt', 'neu') })
  const dir = vaultDir(h)
  expect([...h.disk.keys()].some(p => p.includes('/offen-'))).toBe(false)
  const now = 1_766_500_000_000
  h.disk.set(`${dir}/offen-andere.json`, JSON.stringify({ id: 'x', at: now }))
  await $.command.run({ command: 'rettung', args: '' })
  await press($, `ansehen:${dir}:${idOf(h, 'zug')}`)
  await press($, 'alles')
  expect(await sees($, PANE, /^Eine andere Sitzung arbeitet gerade in diesem Ordner\./)).toBe(true)
  expect(await buttonText($, 'ja')).toContain('Trotzdem')
  expect((await $.command.run({ command: 'rettung', args: 'leeren ja' })).text).toContain('Es wurde nichts gelöscht')
  expect(h.refs.size > 0).toBe(true)
  await h.clock.advance(200_000)
  expect((await $.command.run({ command: 'rettung', args: 'leeren ja' })).text).toBe('Alle Stände dieses Projekts sind gelöscht.')
})

test('one that begins after the plan was shown stops the first press', async ($: any, on) => {
  const h = host(on)
  await start($)
  await turn($, h, 'python3 x.py', () => { h.disk.set('/h/p/a.txt', 'neu') })
  await $.command.run({ command: 'rettung', args: '' })
  await press($, `ansehen:${vaultDir(h)}:${idOf(h, 'zug')}`)
  await press($, 'alles')
  h.disk.set(`${vaultDir(h)}/offen-andere.json`, JSON.stringify({ id: 'x', at: 1_766_500_000_000 }))
  await press($, 'ja')
  expect(h.disk.get('/h/p/a.txt')).toBe('neu')
  await press($, 'ja')
  expect(h.disk.get('/h/p/a.txt')).toBe('alt')
})

test('a running turn says so once a minute, however long it takes', async ($: any, on) => {
  const h = host(on)
  await start($)
  await during($, h, bash('python3 x.py'))
  const at = () => JSON.parse([...h.disk].find(([p]) => p.includes('/offen-'))?.[1] ?? '{}').at as number
  const first = at()
  await h.clock.advance(600_000)
  expect(at() - first >= 540_000).toBe(true)
})

test('the pane tells the room of all projects and clears it after a second press', async ($: any, on) => {
  const h = host(on, { roomKb: () => 1536 })
  await seed(h, '/h/q', { v: 2 })
  const busy = `${await seed(h, '/h/r', { v: 2 })}/offen-andere.json`
  h.disk.set(busy, JSON.stringify({ id: 'x', at: 1_766_500_000_000 }))
  await start($)
  await turn($, h, 'python3 x.py', () => { h.disk.set('/h/p/a.txt', 'neu') })
  await $.command.run({ command: 'rettung', args: '' })
  await press($, 'neu')
  expect(await sees($, PANE, /^Speicher: 1\.5 MB in 3 Ordnern, über alle Projekte$/)).toBe(true)
  await press($, 'aufraeumen')
  expect(vaultRoots(h)).toEqual(['/h/p', '/h/q', '/h/r'])
  await press($, 'leeren-ja')
  expect(vaultRoots(h)).toEqual(['/h/r'])
  expect(await sees($, PANE, /^Aufgeräumt, bis auf 1 Ordner, in dem gerade eine andere Sitzung arbeitet\.$/)).toBe(true)
  h.disk.delete(busy)
  await press($, 'neu')
  await press($, 'aufraeumen')
  await press($, 'leeren-ja')
  expect([vaultRoots(h), h.disk.get('/h/p/a.txt')]).toEqual([[], 'neu'])
})
