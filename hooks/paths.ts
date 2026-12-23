/** Folders whose content can be made again, so it is neither kept nor asked about. */
export const REMADE = ['node_modules', 'bower_components', 'dist', 'build', '.next', '.nuxt', '.output', '.svelte-kit', '.astro', '.turbo', '.vercel', '.parcel-cache', '.vite', '.cache', '.expo', '.gradle', '.dart_tool', 'DerivedData', 'coverage', '.nyc_output', '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache', '.tox', '.venv', 'venv', '.terraform'] as const
/** Folders for throwaway things. */
export const THROWAWAY = ['tmp', '.tmp', 'temp', 'scratch', 'scratchpad'] as const
/** Pruned from every listing: made again, build output of Rust and Java, or full of keys. */
export const PRUNED = [...REMADE, 'target', 'Pods', '.ssh', '.aws', '.gnupg'] as const
const HEAVY = /\.(mp4|m4v|mov|mkv|avi|webm|wmv|mp3|m4a|wav|aiff?|flac|ogg|zip|gz|tgz|bz2|xz|zst|7z|rar|tar|dmg|iso|img|pkg|r3d|braw|safetensors|gguf|ckpt|onnx)$/i
/** Files that say that a folder is a project. */
export const MARKERS = new Set(['package.json', 'pyproject.toml', 'requirements.txt', 'setup.py', 'cargo.toml', 'go.mod', 'composer.json', 'gemfile', 'deno.json', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'package.swift', 'pubspec.yaml', 'cmakelists.txt', 'makefile', 'tsconfig.json', 'claude.md', '.claude-plugin'])

export const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1)
export const dirOf = (path: string): string => path.slice(0, path.lastIndexOf('/')) || '/'
export const join = (dir: string, name: string): string => (dir.endsWith('/') ? dir + name : `${dir}/${name}`)
export const inside = (root: string, path: string): boolean => path === root || path.startsWith(root.endsWith('/') ? root : `${root}/`)
/** A path seen from its root; '' for the root itself. */
export const relative = (root: string, path: string): string => (path === root ? '' : path.slice(root.endsWith('/') ? root.length : root.length + 1))

/** An absolute path with `.` and `..` worked out by their spelling. */
export function resolve(cwd: string, path: string): string {
  const out: string[] = []
  for (const part of (path.startsWith('/') ? path : `${cwd}/${path}`).split('/')) {
    if (part === '..') out.pop()
    else if (part && part !== '.') out.push(part)
  }
  return `/${out.join('/')}`
}

/** Files that usually hold keys. The same rule as in Krabbenexplorer. */
export const isPrivate = (path: string): boolean => {
  const name = nameOf(path).toLowerCase()
  if (/\.(example|sample|template|dist)$/.test(name)) return false
  return /^\.env(\.|$)/.test(name) || /\.(pem|key|p12|pfx|keystore|jks|kdbx)$/.test(name) || /^id_(rsa|dsa|ecdsa|ed25519)$/.test(name) || /^(\.npmrc|\.netrc|\.pgpass|credentials|secrets?\.(json|ya?ml|toml))$/.test(name)
}
export const isHeavy = (path: string): boolean => HEAVY.test(path)
const pruned = new Set<string>(PRUNED)
/** Whether a path from the root on lies in a folder that is never listed. */
export const isPruned = (rel: string): boolean => rel.split('/').some(part => pruned.has(part))

/** One spelling for names a Mac takes for the same: letter case and composed umlauts. */
export const fold = (path: string): string => path.normalize('NFC').toLowerCase()

/** Asks whether a path is one of these or lies below one. */
export function under(tops: readonly string[]): (path: string) => boolean {
  const all = new Set(tops.map(fold))
  if (!all.size) return () => false
  return path => {
    let at = fold(path)
    for (;;) {
      if (all.has(at)) return true
      const cut = at.lastIndexOf('/')
      if (cut < 0) return false
      at = at.slice(0, cut)
    }
  }
}

/** Folders too wide to be one project: there only the files at hand are kept. */
export function isWide(path: string, home: string): boolean {
  if (path === '/' || inside(path, home)) return true
  if (['Desktop', 'Documents', 'Downloads', 'Library', 'Movies', 'Music', 'Pictures', '.claude', '.config'].some(n => path === join(home, n))) return true
  return /^(\/private)?(\/tmp|\/var|\/var\/folders|\/var\/tmp|\/etc|\/usr|\/opt|\/Users|\/home|\/Volumes(\/[^/]+)?|\/Applications|\/Library|\/System)$/.test(path)
}

const TEMPS = ['/tmp', '/private/tmp', '/var/tmp', '/private/var/tmp', '/var/folders', '/private/var/folders']
const SYSTEM = ['/System', '/Library', '/Applications', '/usr', '/opt', '/etc', '/private/etc', '/bin', '/sbin']
// The person's own files, although they lie in a folder of the system.
const CLOUDS = ['Mobile Documents', 'CloudStorage']
const OWN = ['projects', 'debug', 'krabben', 'plugins', 'shell-snapshots', 'todos', 'file-history']

/**
 * Places where a state is of little use: throwaway folders, and what belongs to the system or to Claude Code
 * itself. `root` is the session's own folder, which is always worth it; '' asks without one.
 */
export function foreignOf(path: string, p: { home: string; root: string; config: string; temps: readonly string[] }): 'temp' | 'system' | undefined {
  if ((!isWide(p.root || '/', p.home) || TEMPS.includes(p.root)) && inside(p.root, path)) return undefined
  // On a Mac this is the same disk under a second name.
  const at = path.replace(/^\/System\/Volumes\/Data(?=\/)/, '')
  // An odd setting must never make everything a temp folder: a wide one, or one around the home, does not count.
  const temps = [...TEMPS, ...p.temps.filter(t => t.startsWith('/') && !isWide(t, p.home))]
  if (temps.some(t => inside(t, at))) return 'temp'
  const library = join(p.home, 'Library')
  if (CLOUDS.some(name => inside(join(library, name), at))) return undefined
  const own = [join(p.home, '.claude'), p.config].filter(dir => dir.startsWith('/')).flatMap(dir => OWN.map(name => join(dir, name)))
  return [...SYSTEM, library, ...own].some(t => inside(t, at)) ? 'system' : undefined
}
