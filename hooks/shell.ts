import { resolve } from './paths'

/**
 * Reads a shell line into the commands it would run, as far as that can be told without running it.
 * What cannot be told is marked as unknown, never guessed. A convenience, not a security barrier.
 */
export type Word = {
  /** The value; for an unknown word its spelling. */
  text: string
  /** Holds a variable or a substitution whose value is not known. */
  isUnknown: boolean
  /** Set where the shell would expand it: specials from quotes are escaped in it. */
  pattern?: string
  /** The value of `mktemp`, a folder this very line makes. */
  isFresh?: boolean
}
/** Where a command runs. `needs` are folders a `cd` went to without checking that it worked. */
export type Place = { path: string | undefined; needs: string[] }
export type Cmd = { words: Word[]; at: Place; writes: Word[]; stdin?: string; /** A file read in with `<`. */ reads?: Word; from?: Cmd; isRemote: boolean; isNegated?: boolean }
export type Read = { cmds: Cmd[]; isBroken: boolean }
export type Known = { cwd: string | undefined; vars: Record<string, string | undefined>; /** The root of the repository `cwd` lies in, where it was looked up. */ top?: string }

type Var = { text: string; isFresh: boolean }
type Env = { at: Place; vars: Map<string, Var>; made: Set<string>; isRemote: boolean; isStrict: boolean }

const START = new Set(['if', 'then', 'elif', 'else', 'while', 'until', 'do', '!', '{', 'time', 'coproc'])
const END = new Set(['fi', 'done', '}', 'esac'])
const MAX_DEPTH = 8
const escapeAll = (text: string) => text.replace(/[\\*?[\]{},]/g, c => `\\${c}`)
const plain = (pattern: string) => pattern.replace(/\\(.)/gs, '$1')
const word = (text: string): Word => ({ text, isUnknown: false })

/** `a{b,c}` as two patterns; a range such as `{1..5}` gives undefined. */
export function braces(pattern: string): string[] | undefined {
  let depth = 0
  let start = -1
  const cuts: number[] = []
  for (let i = 0; i < pattern.length; i += 1) {
    const c = pattern[i]
    if (c === '\\') i += 1
    else if (c === '{') {
      if (depth === 0) { start = i; cuts.length = 0 }
      depth += 1
    } else if (c === ',' && depth === 1) cuts.push(i)
    else if (c === '}' && depth > 0) {
      depth -= 1
      if (depth > 0) continue
      const inner = pattern.slice(start + 1, i)
      if (!cuts.length) {
        if (inner.includes('..')) return undefined
        continue
      }
      const out: string[] = []
      let from = start + 1
      for (const cut of [...cuts, i]) {
        const rest = braces(pattern.slice(0, start) + pattern.slice(from, cut) + pattern.slice(i + 1))
        if (!rest) return undefined
        out.push(...rest)
        from = cut + 1
      }
      return out.slice(0, 200)
    }
  }
  return [pattern]
}

class Reader {
  i = 0
  out: Cmd[] = []
  /** The heredocs of the line being read: the line's end, and where the text goes on after them. */
  here: { lineEnd: number; end: number } | undefined
  constructor(readonly src: string, readonly known: Known, readonly depth: number) {}

  /** Whether a name gets its value in one place of the text only, so that place can be believed. */
  isOnce(name: string): boolean {
    return this.settings(name) === 1 && !this.isSetOtherwise(name) && !this.loops(name)
  }
  /** How often `name=` stands in the text. */
  settings(name: string): number { return (this.src.match(new RegExp(`(^|[^\\w$])${name}\\+?=`, 'g')) ?? []).length }
  /** How often a loop gives the name its values. */
  loops(name: string): number { return (this.src.match(new RegExp(`\\b(for|select)\\s+${name}\\b`, 'g')) ?? []).length }
  /** A command that writes into the variables it is given; merely using the name there, `$name`, is none of that. */
  isSetOtherwise(name: string): boolean { return new RegExp(`\\b(read|unset|mapfile|readarray|getopts|printf\\s+-v)\\b[^;&|\\n]*(^|[^\\w\${])${name}\\b`).test(this.src) }

  valueOf(name: string, env: Env): Var | undefined {
    const own = env.vars.get(name)
    if (own) return own
    if (env.isRemote || new RegExp(`(^|[^\\w$])${name}\\+?=`).test(this.src)) return undefined
    if (name === 'PWD') return env.at.path === undefined || env.at.needs.length ? undefined : { text: env.at.path, isFresh: false }
    const text = Object.hasOwn(this.known.vars, name) ? this.known.vars[name] : undefined
    return text ? { text, isFresh: false } : undefined
  }

  sub(src: string, env: Env, at: Place = env.at, isRemote = env.isRemote): void {
    if (this.depth >= MAX_DEPTH) throw new Error('too deep')
    const inner = new Reader(src, this.known, this.depth + 1)
    inner.list({ at: { path: at.path, needs: [...at.needs] }, vars: new Map(), made: env.made, isRemote, isStrict: false }, '')
    this.out.push(...inner.out)
  }

  blanks(): void {
    for (;;) {
      const c = this.src[this.i]
      if (c === ' ' || c === '\t' || c === '\r') this.i += 1
      else if (c === '\\' && this.src[this.i + 1] === '\n') this.i += 2
      else return
    }
  }

  /** `$...` at the cursor; undefined where the value is not known. */
  dollar(env: Env): Var | undefined {
    const next = this.src[this.i + 1] ?? ''
    if (next === '(') {
      if (this.src[this.i + 2] === '(') {
        this.i = this.closing(this.i + 1, '(', ')')
        return undefined
      }
      this.i += 2
      const [start, at] = [this.i, env.at]
      const before = this.out.length
      this.list(copy(env), ')')
      const made = this.out.slice(before)
      const inner = this.src.slice(start, this.i - 1).trim()
      const isPlain = !env.isRemote && at.path !== undefined && !at.needs.length
      if (inner === 'pwd' && isPlain) return { text: at.path as string, isFresh: false }
      if (/^git rev-parse --show-toplevel( 2> ?\/dev\/null)?$/.test(inner) && isPlain && at.path === this.known.cwd && this.known.top && !/GIT_(DIR|WORK_TREE)/.test(this.src)) return { text: this.known.top, isFresh: false }
      const isFresh = made.length === 1 && made[0]?.words[0]?.text === 'mktemp' && !made[0].words.some(w => w.isUnknown || /^-\w*u/.test(w.text))
      return isFresh ? { text: '', isFresh } : undefined
    }
    if (next === '{') {
      const end = this.closing(this.i + 1, '{', '}')
      const inner = this.src.slice(this.i + 2, end - 1)
      this.i = end
      for (const m of inner.matchAll(/\$\(([^()]*)\)/g)) this.sub(m[1] ?? '', env)
      const m = /^([A-Za-z_]\w*)(:?\?.*)?$/s.exec(inner)
      return m ? this.valueOf(m[1] as string, env) : undefined
    }
    const m = /^[A-Za-z_]\w*/.exec(this.src.slice(this.i + 1, this.i + 200))
    if (m) {
      this.i += 1 + m[0].length
      return this.valueOf(m[0], env)
    }
    this.i += /[\d@*#?$!-]/.test(next) ? 2 : 1
    return /[\d@*#?$!-]/.test(next) ? undefined : { text: '$', isFresh: false }
  }

  /** The place after the bracket that closes the one at `from`. */
  closing(from: number, open: string, close: string): number {
    let depth = 0
    for (let i = from; i < this.src.length; i += 1) {
      const c = this.src[i]
      if (c === '\\') i += 1
      else if (c === "'" && open !== '{') {
        i = this.src.indexOf("'", i + 1)
        if (i < 0) break
      } else if (c === '"' && open !== '{') {
        for (i += 1; i < this.src.length && this.src[i] !== '"'; i += 1) if (this.src[i] === '\\') i += 1
      } else if (c === open) depth += 1
      else if (c === close && (depth -= 1) === 0) return i + 1
    }
    throw new Error('open bracket')
  }

  backtick(env: Env): void {
    let text = ''
    this.i += 1
    for (;; this.i += 1) {
      const c = this.src[this.i]
      if (c === undefined) throw new Error('open backtick')
      if (c === '`') break
      if (c === '\\' && /[`$\\]/.test(this.src[this.i + 1] ?? '')) this.i += 1
      text += this.src[this.i]
    }
    this.i += 1
    this.sub(text, env)
  }

  /** The next word, as the one or more it expands to by its braces. */
  word(env: Env): Word[] {
    const start = this.i
    let pattern = ''
    let isUnknown = false
    let isFresh = false
    let hasMore = false
    let isGlob = false
    let hasBrace = false
    const take = (v: Var | undefined, isQuoted: boolean) => {
      if (!v) { isUnknown = true; return }
      if (v.isFresh) { if (isFresh || pattern) isUnknown = true; isFresh = true; return }
      // An unquoted value with blanks or stars is taken apart again by the shell.
      if (!isQuoted && /[\s*?[]/.test(v.text)) isUnknown = true
      pattern += escapeAll(v.text)
      hasMore ||= v.text !== ''
    }
    for (;;) {
      const c = this.src[this.i]
      if (c === undefined || /[ \t\r\n;&|)<>]/.test(c)) {
        if ((c === '<' || c === '>') && this.src[this.i + 1] === '(') {
          this.i += 2
          this.list(copy(env), ')')
          isUnknown = true
          continue
        }
        break
      }
      if (c === '(') {
        // An array, `x=(a b)`: its words matter to nobody here.
        if (!this.src.slice(start, this.i).endsWith('=')) break
        this.i = this.closing(this.i, '(', ')')
        isUnknown = true
      } else if (c === '\\') {
        const next = this.src[this.i + 1]
        this.i += 2
        if (next !== undefined && next !== '\n') { pattern += escapeAll(next); hasMore = true }
      } else if (c === "'") {
        const end = this.src.indexOf("'", this.i + 1)
        if (end < 0) throw new Error('open quote')
        pattern += escapeAll(this.src.slice(this.i + 1, end))
        hasMore = true
        this.i = end + 1
      } else if (c === '$' && this.src[this.i + 1] === "'") {
        let text = ''
        for (this.i += 2; ; this.i += 1) {
          const d = this.src[this.i]
          if (d === undefined) throw new Error('open quote')
          if (d === "'") break
          if (d !== '\\') { text += d; continue }
          this.i += 1
          const e = this.src[this.i] ?? ''
          if (/[0-7xuUc]/.test(e)) isUnknown = true
          text += { n: '\n', t: '\t', r: '\r' }[e] ?? e
        }
        this.i += 1
        pattern += escapeAll(text)
        hasMore = true
      } else if (c === '"' || (c === '$' && this.src[this.i + 1] === '"')) {
        this.i += c === '$' ? 2 : 1
        hasMore ||= this.src[this.i] !== '$'
        for (;;) {
          const d = this.src[this.i]
          if (d === undefined) throw new Error('open quote')
          if (d === '"') break
          if (d === '\\' && /["\\$`\n]/.test(this.src[this.i + 1] ?? '')) {
            const next = this.src[this.i + 1] as string
            if (next !== '\n') pattern += escapeAll(next)
            this.i += 2
          } else if (d === '$') take(this.dollar(env), true)
          else if (d === '`') { this.backtick(env); isUnknown = true } else { pattern += escapeAll(d); this.i += 1; hasMore = true }
        }
        this.i += 1
      } else if (c === '$') take(this.dollar(env), false)
      else if (c === '`') { this.backtick(env); isUnknown = true } else if (c === '~' && this.i === start) {
        const name = /^~[\w.+-]*/.exec(this.src.slice(this.i, this.i + 80))?.[0] ?? '~'
        this.i += name.length
        const home = name === '~' ? this.valueOf('HOME', env) : undefined
        if (home) pattern += escapeAll(home.text)
        else isUnknown = true
        hasMore = true
      } else {
        if (c === '*' || c === '?' || c === '[') isGlob = true
        if (c === '{') hasBrace = true
        pattern += c
        hasMore = true
        this.i += 1
      }
    }
    const raw = this.src.slice(start, this.i)
    // Something in the new folder is as new as the folder.
    const isBelow = pattern.startsWith('/') && !isGlob && !hasBrace && !pattern.split('/').includes('..')
    if (isFresh && !isUnknown && (!hasMore || isBelow)) return [{ text: raw, isUnknown: false, isFresh: true }]
    if (isUnknown || isFresh) return [{ text: raw, isUnknown: true }]
    const all = hasBrace ? braces(pattern) : [pattern]
    if (!all) return [{ text: raw, isUnknown: true }]
    return all.map(p => ({ text: plain(p), isUnknown: false, ...(isGlob ? { pattern: p } : {}) }))
  }

  /** Takes a heredoc's text out of the lines below the one being read. */
  heredoc(mark: string, isTabbed: boolean): string {
    const isMore = this.here !== undefined && this.here.lineEnd >= this.i
    const found = this.src.indexOf('\n', this.i)
    const lineEnd = isMore ? (this.here as { lineEnd: number }).lineEnd : found < 0 ? this.src.length : found
    let at = isMore ? (this.here as { end: number }).end : lineEnd + 1
    const lines: string[] = []
    while (at < this.src.length) {
      const end = this.src.indexOf('\n', at)
      const line = this.src.slice(at, end < 0 ? this.src.length : end)
      at = end < 0 ? this.src.length : end + 1
      const shown = isTabbed ? line.replace(/^\t+/, '') : line
      if (shown === mark) break
      lines.push(shown)
    }
    this.here = { lineEnd, end: at }
    return `${lines.join('\n')}\n`
  }

  /** Skips to the end of a `case` pattern, or takes the `esac`. Tells whether the case goes on. */
  casePattern(): boolean {
    while (/[\s;]/.test(this.src[this.i] ?? '')) this.i += 1
    if (/^esac\b/.test(this.src.slice(this.i, this.i + 5))) {
      this.i += 4
      return false
    }
    if (this.src[this.i] === '(') this.i += 1
    for (; this.i < this.src.length; this.i += 1) {
      const c = this.src[this.i]
      if (c === '\\') this.i += 1
      else if (c === "'" || c === '"') {
        this.i = this.src.indexOf(c, this.i + 1)
        if (this.i < 0) break
      } else if (c === ')') {
        this.i += 1
        return true
      }
    }
    throw new Error('open case')
  }

  /** Reads commands up to `until`, or to the end of the text. */
  list(env: Env, until: '' | ')' | 'done'): void {
    let cmd: Cmd | undefined
    let from: Cmd | undefined
    let join: ';' | '&&' | '||' = ';'
    let nesting = 0
    let cases = 0
    let isPiped = false
    // Folders that a `cd` of this chain went to: sure only while the chain is one of `&&`.
    let pending: string[] = []
    let isAfterOr = false
    let lineStart = { ...env.at, needs: [...env.at.needs] }
    let pipeStart = lineStart
    const begin = (): Cmd => (cmd ??= { words: [], at: { path: env.at.path, needs: [...env.at.needs] }, writes: [], isRemote: env.isRemote, ...(from ? { from } : {}) })
    const settle = () => {
      if (env.isStrict) pending = []
      env.at = { path: env.at.path, needs: [...new Set([...env.at.needs, ...pending])] }
      pending = []
    }
    const finish = (sep: string) => {
      const done = cmd
      cmd = undefined
      if (done?.words.length) {
        // `cd x || exit` leaves the folder as sure as `&&` does.
        const isWayOut = isAfterOr && ['exit', 'return', 'die'].includes(done.words[0]?.text ?? '')
        if (isAfterOr && !isWayOut) settle()
        isAfterOr = false
        this.settleCommand(done, env, { isTop: until === '' && nesting === 0 && this.depth === 0 && !isPiped && sep !== '|' && sep !== '&' && join === ';', isMaybe: join === '||' }, pending)
        if (isWayOut) pending = []
      } else if (done?.writes.length) this.out.push(done)
      if (sep === '|') { from = done; isPiped = true } else {
        from = undefined
        if (isPiped) env.at = { path: pipeStart.path, needs: [...pipeStart.needs] }
        isPiped = false
      }
      if (sep === '||') isAfterOr = true
      if (sep === ';') { settle(); isAfterOr = false }
      if (sep === '&') { env.at = { path: lineStart.path, needs: [...lineStart.needs] }; pending = [] }
      if (sep === ';' || sep === '&') lineStart = { path: env.at.path, needs: [...env.at.needs] }
      if (sep !== '|') pipeStart = { path: env.at.path, needs: [...env.at.needs] }
      if (sep !== '|') join = sep === '&&' || sep === '||' ? sep : ';'
    }
    for (;;) {
      this.blanks()
      const c = this.src[this.i]
      const two = this.src.slice(this.i, this.i + 2)
      if (c === undefined) {
        finish(';')
        if (until) throw new Error('open bracket')
        return
      }
      if (c === '\n') {
        this.i = this.here?.lineEnd === this.i ? this.here.end : this.i + 1
        // A line break after an operator goes on with the same chain.
        if (cmd || !(join !== ';' || from)) finish(';')
      } else if (c === '#') {
        while (this.i < this.src.length && this.src[this.i] !== '\n') this.i += 1
      } else if (two === ';;' || two === ';&') {
        finish(';')
        this.i += 2
        if (cases > 0 && !this.casePattern()) { cases -= 1; nesting -= 1 }
      } else if (c === ';') { this.i += 1; finish(';') } else if (two === '&&') { this.i += 2; finish('&&') } else if (two === '||') { this.i += 2; finish('||') } else if (c === '|') { this.i += two === '|&' ? 2 : 1; finish('|') } else if (two === '&>') this.redirect(env, begin())
      else if (c === '&') { this.i += 1; finish('&') } else if (c === ')') {
        this.i += 1
        if (until === ')') { finish(';'); return }
      } else if (c === '(') {
        if (two === '((') { this.i = this.closing(this.i, '(', ')'); continue }
        if (cmd && this.src[this.i + 1] === ')') { this.i += 2; cmd = undefined; continue }
        this.i += 1
        const inner = copy(env)
        this.list(inner, ')')
      } else if (c === '<' || c === '>') this.redirect(env, begin())
      else {
        const start = this.i
        const words = this.word(env)
        if (this.i === start) { this.i += 1; continue }
        const raw = this.src.slice(start, this.i)
        if (/^\d+$/.test(raw) && /[<>]/.test(this.src[this.i] ?? '')) { this.redirect(env, begin()); continue }
        if (!cmd?.words.length) {
          if (START.has(raw)) { if (raw !== '!' && raw !== 'time' && raw !== 'elif' && raw !== 'then' && raw !== 'else' && raw !== 'do') nesting += 1; cmd = undefined; continue }
          if (raw === 'done' && until === 'done' && nesting === 0) { finish(';'); return }
          if (END.has(raw)) { nesting = Math.max(0, nesting - 1); if (raw === 'esac') cases = Math.max(0, cases - 1); continue }
          if (raw === 'for' && this.eachWord(env)) continue
          if (raw === 'for' || raw === 'select' || raw === 'function') {
            nesting += raw === 'function' ? 0 : 1
            while (this.i < this.src.length && !(raw === 'function' ? /[({\n]/ : /[;\n]/).test(this.src[this.i] as string)) { if (/[ \t]/.test(this.src[this.i] as string)) this.i += 1; else if (!this.step(env)) this.i += 1 }
            continue
          }
          if (raw === 'case') {
            this.blanks()
            this.word(env)
            const m = /^\s*in\b/.exec(this.src.slice(this.i))
            if (!m) throw new Error('case without in')
            this.i += m[0].length
            nesting += 1
            if (this.casePattern()) cases += 1
            else nesting -= 1
            continue
          }
          if (raw === '[[') {
            const end = this.src.indexOf(']]', this.i)
            if (end < 0) throw new Error('open test')
            this.i = end + 2
            begin().words.push(word('[['))
            continue
          }
        }
        begin().words.push(...words)
      }
    }
  }

  /** How many rounds of loops were read already, so that loops in loops come to an end. */
  rounds = 0
  /** Reads `for x in a b; do …; done` once per word, where the words are plain. Otherwise takes nothing and says so. */
  eachWord(env: Env): boolean {
    const start = this.i
    const made = this.out.length
    const giveUp = () => { this.i = start; this.out.length = made; return false }
    const head = /^[ \t]+([A-Za-z_]\w*)[ \t]+in[ \t]/.exec(this.src.slice(this.i, this.i + 200))
    const name = head?.[1]
    if (!head || !name || this.settings(name) || this.loops(name) !== 1 || this.isSetOtherwise(name)) return false
    this.i += head[0].length
    const words: Word[] = []
    for (this.blanks(); !/[;\n]/.test(this.src[this.i] ?? ';'); this.blanks()) {
      const at = this.i
      words.push(...this.word(env))
      if (this.i === at) return giveUp()
    }
    const go = /^[;\n]\s*do(?=\s)/.exec(this.src.slice(this.i))
    if (!go || !words.length || words.length > 20 || words.some(w => w.isUnknown || w.isFresh || w.pattern !== undefined) || this.rounds + words.length > 200 || (this.here && this.here.lineEnd >= this.i)) return giveUp()
    this.rounds += words.length
    const body = this.i + go[0].length
    const { here } = this
    for (const w of words) {
      this.i = body
      this.here = here
      env.vars.set(name, { text: w.text, isFresh: false })
      this.list(env, 'done')
    }
    env.vars.delete(name)
    return true
  }

  step(env: Env): boolean {
    const at = this.i
    this.word(env)
    return this.i > at
  }

  redirect(env: Env, cmd: Cmd): void {
    const m = /^(&>>?|<<<|<<-?|<>|<&|>&|>>|>\||<|>)/.exec(this.src.slice(this.i, this.i + 3))
    const op = m?.[0] ?? '<'
    this.i += op.length
    this.blanks()
    if (op === '<<' || op === '<<-') {
      const start = this.i
      // The mark is read by its spelling: nothing in it is expanded.
      while (this.i < this.src.length && !/[\s;&|<>()]/.test(this.src[this.i] as string)) this.i += 1
      cmd.stdin = this.heredoc(this.src.slice(start, this.i).replace(/["'\\]/g, ''), op === '<<-')
      return
    }
    const target = this.word(env)[0]
    if (!target) return
    if (op === '<<<') cmd.stdin = `${target.text}\n`
    else if (op === '<') cmd.reads = target
    else if (op.includes('>') && !/^(\d+|-|\/dev\/(null|stdout|stderr|tty))$/.test(target.text)) cmd.writes.push(target)
  }

  /** Takes `name=value` words for what they say, where nothing else in the text sets the name. */
  assign(words: readonly Word[], env: Env): void {
    for (const w of words) {
      const m = /^([A-Za-z_]\w*)=(.*)$/s.exec(w.text)
      if (!m || !this.isOnce(m[1] as string)) continue
      if (!w.isUnknown && !w.isFresh && w.pattern === undefined) env.vars.set(m[1] as string, { text: m[2] as string, isFresh: false })
      else if (/^\w+="?\$\(mktemp\b[^()|;&]*\)"?$/.test(w.text) && !/ -\w*u/.test(w.text)) env.vars.set(m[1] as string, { text: '', isFresh: true })
    }
  }

  /** Notes what a finished command does to the ones after it, and unpacks one that runs others. */
  settleCommand(cmd: Cmd, env: Env, how: { isTop: boolean; isMaybe: boolean }, pending: string[]): void {
    let n = 0
    while (n < cmd.words.length && /^[A-Za-z_]\w*\+?=/.test(cmd.words[n]?.text ?? '')) n += 1
    if (n === cmd.words.length) {
      if (how.isTop) this.assign(cmd.words, env)
      return
    }
    cmd.words = cmd.words.slice(n)
    const name = cmd.words[0]?.text
    if (how.isTop && ['export', 'declare', 'local', 'readonly', 'typeset'].includes(name ?? '') && cmd.words.every(w => !w.text.startsWith('-') || /^-[xrg]+$/.test(w.text))) this.assign(cmd.words.slice(1), env)
    if (name === 'set' && cmd.words.some(w => /^-\w*e/.test(w.text)) && how.isTop) env.isStrict = true
    if (name === 'mkdir') for (const w of cmd.words.slice(1)) if (!w.isUnknown && !w.text.startsWith('-') && env.at.path !== undefined) env.made.add(resolve(env.at.path, w.text))
    if (name === 'cd' || name === 'pushd' || name === 'popd') {
      const to = cmd.words.slice(1).find(w => !/^-[LPe]+$/.test(w.text) && w.text !== '--')
      const target = name === 'popd' ? undefined : to ? (to.isUnknown || to.isFresh || to.pattern !== undefined || to.text === '-' ? undefined : to.text) : this.valueOf('HOME', env)?.text
      const path = target === undefined || how.isMaybe || (env.at.path === undefined && !target.startsWith('/')) ? undefined : resolve(env.at.path ?? '/', target)
      env.at = { path, needs: env.at.needs }
      if (path !== undefined && !env.made.has(path)) pending.push(path)
      return
    }
    this.unpack(cmd, env)
  }

  /** Puts a command on the list, and in its stead what `sudo`, `bash -c`, `ssh` and the like run. */
  unpack(cmd: Cmd, env: Env): void {
    const words = [...cmd.words]
    const rest = (drop: number) => words.splice(0, drop)
    const flags = (withValue: RegExp) => {
      while (words[0]?.text.startsWith('-') && words[0].text !== '--') rest(withValue.test(words[0].text) ? 2 : 1)
      if (words[0]?.text === '--') rest(1)
    }
    for (let guard = 0; guard < 12 && words.length; guard += 1) {
      const name = baseName(words[0]?.text ?? '')
      if (name === 'sudo' || name === 'doas') { rest(1); flags(/^-[ugpCDhrRTU]$/) } else if (name === 'env') {
        rest(1)
        while (words[0] && (words[0].text.startsWith('-') || /^\w+=/.test(words[0].text))) rest(/^-[uCS]$/.test(words[0].text) ? 2 : 1)
      } else if (name === 'command' || name === 'exec' || name === 'builtin' || name === 'nohup' || name === 'caffeinate' || name === 'time' || name === 'setsid' || name === 'stdbuf' || name === 'nice' || name === 'ionice') {
        if (name === 'command' && /^-[vV]/.test(words[1]?.text ?? '')) break
        rest(1)
        flags(/^-(n|c|a|t|i|o|e)$/)
      } else if (name === 'timeout' || name === 'gtimeout') { rest(1); flags(/^-[ks]$/); rest(1) } else break
    }
    const name = baseName(words[0]?.text ?? '')
    const done: Cmd = { ...cmd, words }
    if (!words.length) return
    if (['bash', 'sh', 'zsh', 'dash', 'ksh'].includes(name)) {
      const c = words.findIndex((w, i) => i > 0 && /^-[a-z]*c[a-z]*$/.test(w.text))
      const script = c > 0 ? words[c + 1] : undefined
      if (script && !script.isUnknown) return this.sub(script.text, env, cmd.at, cmd.isRemote)
      if (c < 0 && cmd.stdin !== undefined && !words.slice(1).some(w => !w.text.startsWith('-'))) return this.sub(cmd.stdin, env, cmd.at, cmd.isRemote)
    }
    if (name === 'eval' && !words.some(w => w.isUnknown)) return this.sub(words.slice(1).map(w => w.text).join(' '), env, cmd.at, cmd.isRemote)
    if (name === 'ssh') {
      rest(1)
      flags(/^-[bcDEeFIiJLlmOopQRSWw]$/)
      rest(1)
      const text = words.length ? words.map(w => w.text).join(' ') : cmd.stdin
      if (text) return this.sub(text, env, { path: undefined, needs: [] }, true)
    }
    if (['docker', 'podman', 'kubectl', 'docker-compose'].includes(name)) {
      const run = words.findIndex(w => w.text === 'exec' || w.text === 'run')
      const at = words.findIndex((w, i) => run > 0 && i > run && /^(ba|z|da)?sh$|^(psql|mysql|mariadb|rm|dropdb)$/.test(baseName(w.text)))
      if (at > 0) return this.unpack({ ...cmd, words: words.slice(at), at: { path: undefined, needs: [] }, isRemote: true }, { ...env, isRemote: true })
    }
    this.out.push(done)
  }
}

const copy = (env: Env): Env => ({ ...env, at: { path: env.at.path, needs: [...env.at.needs] }, vars: new Map(env.vars) })
export const baseName = (text: string) => text.slice(text.lastIndexOf('/') + 1)

export function readShell(src: string, known: Known): Read {
  const reader = new Reader(src, known, 0)
  try {
    reader.list({ at: { path: known.cwd, needs: [] }, vars: new Map(), made: new Set(), isRemote: false, isStrict: false }, '')
    return { cmds: reader.out, isBroken: false }
  } catch {
    return { cmds: reader.out, isBroken: true }
  }
}
