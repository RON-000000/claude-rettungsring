# Rettungsring

![Stand aussuchen, Plan ansehen, zurückholen](docs/rettungsring.svg)
![Die Bremse zeigt, was ein Befehl löschen würde](docs/rettungsring-bremse.svg)

Eine Krabbe passt auf deine Dateien auf, während Claude Code arbeitet. Sie merkt sich, wie alles vor einer Änderung aussah, und hält Befehle an, die etwas zerstören.

## Zeitmaschine

Bevor Claude in einem Zug etwas ändert, sichert die Mod den Stand des Projekts. Danach weiss sie, was sich geändert hat, egal ob durch Bearbeiten, Schreiben oder einen Befehl in der Shell.

`/rettung` öffnet die Liste der Stände, der neuste zuoberst: Zeit, Anfang deiner Nachricht und Zahl der geänderten Dateien. In einem Stand siehst du jede Datei mit Vergleich und kannst eine einzelne oder den ganzen Stand zurückholen.

- **Zweimal drücken:** Vor dem Zurückholen steht da, was überschrieben, gelöscht und neu angelegt wird. Erst der zweite Knopf tut es. Hat sich inzwischen etwas geändert, kommt zuerst der neue Plan.
- **Rückgängig machen:** Der jetzige Zustand der betroffenen Dateien wird vorher gesichert und steht danach zuoberst in der Liste.
- **Dein Git bleibt unberührt:** Keine Commits, Stashes, Branches oder Einstellungen in deinem Repository. Die Stände liegen in einem eigenen Ordner bei Claude Code.

`/rettung leeren` löscht die Stände dieses Projekts, nach einer Bestätigung. Ohne Fenster bestätigst du mit `/rettung leeren ja`. Deine Dateien bleiben dabei, wie sie sind.

## Bremse

Vor einem Befehl, der etwas zerstört, zeigt eine Krabbe mit Stoppschild, was verloren ginge. Entscheiden kannst nur du, in der gewohnten Frage von Claude Code, auch im Auto-Modus. Kann niemand gefragt werden, etwa bei `claude -p`, wird der Befehl abgelehnt und Claude erfährt den Grund.

Sie meldet sich bei:

- `rm -r`: welche Dateien, wie viele, wie gross
- `find -delete` und `find -exec rm`
- `git push --force`, gelöschten Branches auf dem Server und `--mirror`
- `git reset --hard`, `git clean -f`, `git checkout` und `git restore`, wenn dabei etwas verloren geht, das nicht committet ist
- `git branch -D` bei Arbeit, die sonst nirgends liegt, und `git stash drop` oder `clear`
- `supabase db reset`, `prisma migrate reset`, `drizzle-kit push` sowie `DROP` und `TRUNCATE` in psql und ähnlichen Programmen

Das gilt auch in Ketten, nach `cd`, in `bash -c` und über `ssh`. Was sich vorher nicht bestimmen lässt, zum Beispiel eine unbekannte Variable, steht als unbekannt da. Ohne Frage durch geht das Löschen von `node_modules`, Build-Ordnern, Caches und temporären Ordnern, solange darin nichts liegt, das in Git ist.

Die Bremse macht Regeln nur strenger. Sie erlaubt nie etwas, das Claude Code sonst fragen oder ablehnen würde. `/rettung test` zeigt sie zur Probe.

## Einstellungen

| Einstellung | Standard | |
| --- | --- | --- |
| Zeitmaschine | an | Stände sichern |
| Bremse | an | gefährliche Befehle anhalten |
| Tage aufbewahren | 7 | ältere Stände verschwinden beim Start, höchstens 50 pro Projekt bleiben |
| Bewegung | an | aus: die Krabbe steht still |
| Lieblingskrabbe | leer | Code nur für diese Mod |

## Installieren

```bash
claude plugin install rettungsring --marketplace RON-000000/claude-rettungsring
```

In der Desktop-App geht es auch über + neben dem Eingabefeld, dann Plugins, «Add marketplace» mit `RON-000000/claude-rettungsring` und «Add plugin».

Git muss installiert sein. Gebaut und ausprobiert ist die Mod auf macOS.

## Lieblingskrabbe

Im [Krabben-Studio](https://claude.ai/artifact/U2SLPkFUeryKgRmyCkurtN) hat jede Krabbe einen Code. Eine gewählte Lieblingskrabbe gilt in allen Krabben-Mods: mit `/krabben <Code>` in Krabbenteam oder «Überall verwenden» im Konfigurator der Kulissen. Gespeichert wird sie in `~/.claude/krabbe.json`. Ohne Lieblingskrabbe hält eine mit Südwester den Rettungsring.

## Daten

**Liest:** die Dateien des Projekts, in dem Claude etwas ändert, den Anfang deiner Nachricht, die Befehle, die Claude ausführen will, und mit rein lesenden Git-Befehlen den Zustand deines Repositorys.

**Schreibt:** Kopien der Dateien in `~/.claude/krabben/rettungsring` (oder in `$CLAUDE_CONFIG_DIR`), pro Projekt ein Ordner, den nur dein Benutzerkonto lesen kann. Dazu den Anfang deiner Nachricht, ohne Wörter, die wie Schlüssel aussehen. In dein Projekt schreibt sie nur, wenn du etwas zurückholst.

**Sendet:** nichts. Keine KI-Aufrufe, kein Netz. Nur wenn die Bremse anhält, steht der Grund auch im Chat, damit Claude ihn kennt.

Dateien, die meist Schlüssel enthalten, werden nie kopiert: `.env` und Verwandte, `.pem`, `.key`, SSH-Schlüssel, `.npmrc`, `.netrc`, `credentials` und `secrets.json`. Sie lassen sich darum auch nicht zurückholen. Steht ein Schlüssel in einer gewöhnlichen Datei, wird diese kopiert wie jede andere.

## Grenzen

Der Rettungsring ist ein Netz für Missgeschicke und ersetzt kein Backup. Die Bremse ist eine Hilfe und keine Sicherheitsgrenze.

**Was gesichert wird**

- Eine Einheit ist das Git-Repository, sonst der Projektordner, sonst der Ordner der Sitzung. In sehr allgemeinen Ordnern wie dem Benutzerordner oder dem Schreibtisch werden nur die Dateien gesichert, die Claude bearbeitet oder im Befehl nennt.
- Grenzen pro Einheit: 8000 Dateien, 200 MB, 5 MB pro Datei. Darüber fällt in Git-Repositorys zuerst weg, was Git ignoriert, sonst bleiben nur die Dateien, die Claude bearbeitet oder im Befehl nennt. Der Stand sagt das unter «Nicht dabei».
- Übersprungen werden `node_modules`, Build-Ordner, Caches, Filme, Ton und Archive. Bearbeitet Claude eine solche Datei direkt, wird sie bis 25 MB doch gesichert.
- Verschachtelte Repositorys und Submodule sind eigene Einheiten. Sie werden gesichert, wenn Claude dort arbeitet oder der Befehl sie nennt.
- Nicht erfasst sind Änderungen durch Skripte an Orten, die im Befehl nicht stehen, durch Prozesse im Hintergrund nach dem Ende des Zugs und durch MCP-Werkzeuge.
- Ein Stand zeigt alles, was während des Zugs geändert wurde, auch von dir oder einer zweiten Sitzung.
- Leere Ordner, Dateirechte ausser «ausführbar» und «nur für mich», erweiterte Attribute und Hardlinks merkt sie sich nicht. Zurückgeholte Dateien haben ein neues Änderungsdatum.
- Symlinks werden als Link gesichert, ihr Ziel nie.
- Git selbst holt sie nicht zurück: Commits, Branches und der Index bleiben, wie sie sind.
- Während Claude arbeitet, lässt sich nichts zurückholen.

**Was die Bremse nicht sieht**

- Löschen in Python, Node oder einem anderen Programm, in Skriptdateien, hinter `npm run` und in eigenen Shell-Aliassen
- `rm` ohne `-r`, Überschreiben mit `>` oder `mv` und PowerShell
- Löschen durch MCP-Werkzeuge

## Tempo

Gemessen auf einem Mac mit 5000 Dateien und 20 MB: Das erste Sichern dauert rund 2 Sekunden und beginnt im Hintergrund, sobald du etwas sendest. Danach wartet Claude pro Zug etwa 0.2 Sekunden auf die erste Änderung. Eine Prüfung der Bremse dauert im Schnitt unter 0.05 Sekunden, bei sehr grossen Ordnern bis zu 4.

## Herkunft

Eigene Umsetzung. Die Figur ist selbst gezeichnet und eng an das Maskottchen von Claude Code angelehnt, das Anthropic gehört. Das Projekt steht in keiner Verbindung zu Anthropic. Lizenz des Codes: MIT
