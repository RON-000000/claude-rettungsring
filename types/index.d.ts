/** One thing a command would destroy. */
export type Loss = { title: string; lines: string[] }
/** A held command: `id` is the tool call's. */
export type Warning = { id: string; losses: Loss[]; isTest: boolean }
/** One state in the list. `files` is undefined while the turn runs or where it never ended. */
export type Stand = { vault: string; id: string; project: string; at: number; prompt: string; kind: 'zug' | 'rettung'; files?: number; isWhole: boolean; notes: string[] }
export type Change = { path: string; status: 'neu' | 'geändert' | 'gelöscht' }
export type Detail = { vault: string; id: string; changes: Change[]; isSince: boolean; open: string; diff: string }
/** What a restore would do, path by path. `token` ties the second press to what was shown. */
export type Plan = { vault: string; id: string; only: string; token: string; create: string[]; overwrite: string[]; remove: string[]; blocked: { path: string; why: string }[] }
export type View = { kind: 'liste' } | { kind: 'stand'; detail: Detail } | { kind: 'plan'; plan: Plan } | { kind: 'leeren'; vaults: string[]; count: number }

declare module 'claude-code' {
  interface PluginState {
    rettungsring: {
      warnings: Shaped<Warning[]>
      stands: Shaped<Stand[]>
      view: Shaped<View>
      notice: string
      isBusy: boolean
      favorite: string
    }
  }
}
