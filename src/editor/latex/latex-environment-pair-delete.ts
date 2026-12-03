import { Annotation, Transaction, type ChangeSet, type Extension } from "@codemirror/state";
import { Decoration, ViewPlugin, type DecorationSet, type EditorView, type ViewUpdate } from "@codemirror/view";
import { environmentEvents, environmentPartnerEvent, type EnvironmentEvent } from "./latex-environments";

const DOOMED = Decoration.mark({ class: "cm-env-name-doomed" });

/** One blink's on and off, and how many blinks a doomed delimiter gets. */
const BLINK_MS = 300;
const BLINKS = 4;

/** The transaction that carries out a doomed deletion, made by this plugin. */
const pairDeleteDoom = Annotation.define<boolean>();

type Pending = { from: number; to: number; timer: number };

/**
 * Deletes the other half of a pair whose one delimiter was just deleted: a
 * whole `\\begin{…}` (or `\\end{…}`) leaving the document while its partner
 * stays dooms the partner, which blinks four times over a little more than a
 * second and then goes too. Any further edit calls the countdown off, and the
 * removal joins the edit that doomed it, so one undo takes both delimiters
 * back together.
 */
class EnvironmentPairDelete {
  decorations: DecorationSet = Decoration.none;
  private pending: Pending[] = [];
  private destroyed = false;

  constructor(private readonly view: EditorView) {}

  update(update: ViewUpdate) {
    if (update.docChanged) {
      if (update.transactions.some((transaction) => transaction.annotation(pairDeleteDoom) === true)) {
        this.follow(update.changes);
      } else {
        this.cancel();
        this.doom(update);
      }
    }
    this.decorations = marks(this.pending);
  }

  destroy() {
    this.destroyed = true;
    this.cancel();
  }

  /** Moves the remaining countdowns over the text a doomed deletion took. */
  private follow(changes: ChangeSet) {
    for (const entry of this.pending) {
      entry.from = changes.mapPos(entry.from, -1);
      entry.to = changes.mapPos(entry.to, 1);
    }
  }

  private cancel() {
    for (const entry of this.pending) window.clearTimeout(entry.timer);
    this.pending = [];
  }

  /** Dooms the partners of whole delimiters this update removed. */
  private doom(update: ViewUpdate) {
    if (!update.transactions.some((transaction) => transaction.isUserEvent("delete"))) return;
    const start = update.startState;
    const delimiters: EnvironmentEvent[] = [];
    update.changes.iterChangedRanges((fromA, toA) => {
      if (toA <= fromA) return;
      const first = start.doc.lineAt(fromA);
      const last = start.doc.lineAt(toA);
      for (const event of environmentEvents(start.doc.sliceString(first.from, last.to))) {
        const from = first.from + event.from;
        const to = first.from + event.to;
        if (from < toA && to > fromA && !delimiters.some((seen) => seen.from === from)) {
          delimiters.push({ ...event, from, to });
        }
      }
    });
    if (!delimiters.length) return;
    const text = start.doc.toString();
    for (const deleted of delimiters) {
      if (!removedWhole(update, deleted)) continue;
      const partner = environmentPartnerEvent(text, deleted.from);
      if (!partner) continue;
      const from = update.changes.mapPos(partner.from, -1);
      const to = update.changes.mapPos(partner.to, 1);
      if (update.state.doc.sliceString(from, to) !== text.slice(partner.from, partner.to)) continue;
      if (this.pending.some((entry) => entry.from === from && entry.to === to)) continue;
      this.doomAfter(from, to);
    }
  }

  private doomAfter(from: number, to: number) {
    const entry: Pending = { from, to, timer: 0 };
    entry.timer = window.setTimeout(() => this.remove(entry), BLINK_MS * BLINKS);
    this.pending.push(entry);
  }

  private remove(entry: Pending) {
    const index = this.pending.indexOf(entry);
    if (this.destroyed || index < 0) return;
    this.pending.splice(index, 1);
    this.decorations = marks(this.pending);
    this.view.dispatch({
      changes: { from: entry.from, to: entry.to },
      annotations: [pairDeleteDoom.of(true), Transaction.userEvent.of("input.type.compose")],
    });
  }
}

/** Whether this update removed the whole delimiter and nothing but whitespace around it. */
function removedWhole(update: ViewUpdate, delimiter: EnvironmentEvent): boolean {
  const changes = update.changes;
  if (changes.mapPos(delimiter.from, -1) !== changes.mapPos(delimiter.to, 1)) return false;
  let whitespace = true;
  changes.iterChangedRanges((fromA, toA) => {
    if (toA <= delimiter.from || fromA >= delimiter.to) return;
    if (fromA < delimiter.from && /\S/.test(update.startState.doc.sliceString(fromA, delimiter.from))) whitespace = false;
    if (toA > delimiter.to && /\S/.test(update.startState.doc.sliceString(delimiter.to, toA))) whitespace = false;
  });
  return whitespace;
}

function marks(pending: readonly Pending[]): DecorationSet {
  return pending.length
    ? Decoration.set(pending.map((entry) => DOOMED.range(entry.from, entry.to)), true)
    : Decoration.none;
}

export function environmentPairDelete(): Extension {
  return ViewPlugin.fromClass(EnvironmentPairDelete, { decorations: (plugin) => plugin.decorations });
}
