/** One thing a command would destroy. */
export type Loss = { title: string; lines: string[] }
/** A held command: `id` is the tool call's. */
export type Warning = { id: string; losses: Loss[]; isTest: boolean }
/** One state in the list. `files` is undefined while the turn runs or where it never ended. */
export type Stand = { vault: string; id: string; project: string; at: number; prompt: string; kind: 'zug' | 'rettung'; files?: number; /** Another session is at work on it. */ isElsewhere?: boolean; isWhole: boolean; notes: string[] }
export type Change = { path: string; status: 'neu' | 'geändert' | 'gelöscht' }
export type Detail = { vault: string; id: string; changes: Change[]; isSince: boolean; open: string; diff: string }
/** What a restore would do, path by path. `token` ties the second press to what was shown. `later` changed only after the turn and stays, unless `isAll`. */
export type Plan = { vault: string; id: string; only: string; token: string; create: string[]; overwrite: string[]; remove: string[]; blocked: { path: string; why: string }[]; later?: string[]; isAll?: boolean }
/** The room all states take, over every project. */
export type Room = { kb: number; vaults: number; /** Of these, throwaway and system folders an earlier version kept. */ leftovers?: number }
export type View = { kind: 'liste' } | { kind: 'stand'; detail: Detail } | { kind: 'plan'; plan: Plan; isBusy?: boolean } | { kind: 'leeren'; vaults: string[]; count: number; isBusy?: boolean; /** Every project, not just this one. */ isAll?: boolean } | { kind: 'reste'; count: number }

declare module 'claude-code' {
  interface PluginState {
    rettungsring: {
      warnings: Shaped<Warning[]>
      stands: Shaped<Stand[]>
      view: Shaped<View>
      notice: string
      isBusy: boolean
      room: Shaped<Room>
      favorite: string
    }
  }
}
