import type { Change, Loss, Plan, Stand } from '../types'

const two = (n: number) => String(n).padStart(2, '0')
/** `local` and `now` are epochs shifted by the person's offset, so UTC getters read local time. */
export function timeText(local: number, now: number): string {
  const d = new Date(local)
  const clock = `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`
  const days = Math.floor(now / 86_400_000) - Math.floor(local / 86_400_000)
  return days === 0 ? `heute ${clock}` : days === 1 ? `gestern ${clock}` : `${d.getUTCDate()}.${d.getUTCMonth() + 1}. ${clock}`
}
export const BUSY = 'Eine andere Sitzung arbeitet gerade in diesem Ordner.'
export const countText = (n: number) => (n === 1 ? '1 Datei' : `${n} Dateien`)

export const LABELS = {
  look: 'Ansehen', back: 'Zurück zur Liste', all: 'Ganzen Stand zurückholen', one: 'Diese Datei zurückholen', yes: 'Ja, zurückholen', anyway: 'Trotzdem', later: 'Auch spätere Änderungen', no: 'Abbrechen',
  reload: 'Neu laden', wipe: 'Alle Stände löschen', wipeYes: 'Ja, alle löschen', close: 'Schliessen', tidy: 'Alles aufräumen', leftovers: 'Alte Temp-Stände löschen', leftoversYes: 'Ja, löschen',
} as const

export function standText(s: Stand, isOpen: boolean): string {
  if (s.isElsewhere) return 'läuft in einer anderen Sitzung'
  if (s.files === undefined) return isOpen ? 'läuft gerade' : 'nicht abgeschlossen'
  return s.kind === 'rettung' ? `${countText(s.files)} zurückgeholt` : `${countText(s.files)} geändert`
}

/** The parts of a plan as a person reads them, each with its paths. */
export function planParts(plan: Plan): { head: string; paths: string[]; key: 'overwrite' | 'remove' | 'create' }[] {
  return [
    { key: 'overwrite' as const, head: `Überschreibt ${countText(plan.overwrite.length)}`, paths: plan.overwrite },
    { key: 'remove' as const, head: `Löscht ${countText(plan.remove.length)}, die es damals nicht gab`, paths: plan.remove },
    { key: 'create' as const, head: `Legt ${countText(plan.create.length)} wieder an`, paths: plan.create },
  ].filter(part => part.paths.length > 0)
}

export const MARK: Record<Change['status'], string> = { neu: '+', geändert: '~', gelöscht: '−' }

/** One text for the app's own question, and for the model where nobody can be asked. */
export function reasonText(losses: readonly Loss[], hasPerson: boolean): string {
  const what = losses.map(l => `${l.title}${l.lines.length ? `: ${l.lines.join(', ')}` : ''}.`).join(' ')
  return hasPerson ? `Rettungsring: ${what}` : `Rettungsring hat diesen Befehl angehalten, weil niemand gefragt werden kann. ${what} Wähle einen Weg, der nichts zerstört, oder lass die Person den Befehl selbst ausführen.`
}
