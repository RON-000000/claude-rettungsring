import type { Outfit, Pose } from './figure'

/** Who keeps watch where nobody has a favorite. */
export const LIFEGUARD: Outfit = { tone: 'meer', hat: 'suedwester', face: 'keins', sky: 'keiner' }
export const SAVING: Pose = 'retten'
export const STOPPING: Pose = 'stoppen'
export const INK = { neu: 'diffAddedWord', geändert: 'warning', gelöscht: 'diffRemovedWord' } as const
