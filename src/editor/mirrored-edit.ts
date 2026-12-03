/**
 * Marks the transaction that repeats an edit at the second place a link
 * changes — today the partner name of a LaTeX environment being renamed
 * (latex/latex-environment-link.ts). The editor's history joins such a
 * transaction to the edit it mirrors, so one undo takes both places back
 * together instead of leaving them disagreeing.
 */
import { Annotation, type Extension, type Transaction } from "@codemirror/state";
import { history } from "@codemirror/commands";

export const mirroredEdit = Annotation.define<boolean>();

/** The editor's history, taking each mirrored edit back with the edit it mirrors. */
export function historyWithMirroredEdits(): Extension {
  return history({
    joinToEvent: (transaction: Transaction, isAdjacent) => isAdjacent || transaction.annotation(mirroredEdit) === true,
  });
}
