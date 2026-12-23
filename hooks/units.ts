import type { EngineInterface } from 'claude-code'

import { dirOf, inside, isWide, join, MARKERS, nameOf } from './paths'

/** What is kept as one: a repository, a project folder, a plain folder, or in a wide folder just the files at hand. */
export type Unit = { root: string; kind: 'git' | 'projekt' | 'ordner' | 'einzeln' }
export type Places = { home: string; /** The session's folder, every link followed. */ root: string; /** Where the states are kept. */ base: string; /** Claude's own folder. */ config: string; tmp: string; /** Temp folders this machine and this session name. */ temps: string[] }

/** Where a path really lies; for one that does not exist, its nearest folder decides. */
export async function realPath($: EngineInterface, path: string): Promise<string> {
  const rest: string[] = []
  let at = path
  for (let i = 0; i < 64; i += 1) {
    const stat = await $.fs.stat(at, { resolve: true }).catch(() => undefined)
    if (stat?.realPath) return rest.reduce((dir, name) => join(dir, name), stat.realPath)
    if (at === '/') break
    rest.unshift(nameOf(at))
    at = dirOf(at)
  }
  return path
}

/** As `realPath`, but a link at the very end stays the link: it is what `rm` and an edit of links touch. */
export async function realEntry($: EngineInterface, path: string): Promise<string> {
  const name = nameOf(path)
  return name === '' || name === '.' || name === '..' ? realPath($, path) : join(await realPath($, dirOf(path)), name)
}

export async function placesOf($: EngineInterface): Promise<Places> {
  const [home, own, tmp] = await Promise.all([$.env.get('HOME').catch(() => undefined), $.env.get('CLAUDE_CONFIG_DIR').catch(() => undefined), $.env.get('TMPDIR').catch(() => undefined)])
  const root = (await $.session.root().catch(() => '')) || (await $.session.cwd())
  const scratch = await $.session.info().then(info => info.scratchpadDir, () => undefined)
  const realHome = await realPath($, home || '/')
  const config = await realPath($, own || join(realHome, '.claude'))
  const real = async (dir: string | undefined) => (dir?.startsWith('/') && dir.replace(/\/+$/, '') ? realPath($, dir.replace(/\/+$/, '')) : '')
  const realTmp = await real(tmp)
  return { home: realHome, root: await realPath($, root), base: join(config, 'krabben/rettungsring'), config, tmp: realTmp, temps: [realTmp, await real(scratch)].filter(Boolean) }
}

/** The unit a real path belongs to. The nearest repository comes first, then the nearest project folder. */
export async function unitOf($: EngineInterface, path: string, p: Places): Promise<Unit> {
  const stat = await $.fs.stat(path).catch(() => undefined)
  let start = stat?.kind === 'dir' && !stat.isLink ? path : dirOf(path)
  while (start !== '/' && !(await $.fs.exists(start).catch(() => false))) start = dirOf(start)
  let marked: string | undefined
  for (let at = start; !isWide(at, p.home); at = dirOf(at)) {
    const names = (await $.fs.list(at).catch(() => [])).map(e => e.name)
    if (names.includes('.git')) return { root: at, kind: 'git' }
    if (marked === undefined && names.some(n => MARKERS.has(n.toLowerCase()))) marked = at
  }
  if (marked !== undefined) return { root: marked, kind: 'projekt' }
  if (inside(p.root, start) && !isWide(p.root, p.home)) return { root: p.root, kind: 'ordner' }
  return { root: start, kind: isWide(start, p.home) ? 'einzeln' : 'ordner' }
}
