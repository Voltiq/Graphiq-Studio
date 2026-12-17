/*
 * Undo history. Each step knows how to undo and redo itself and what to let go
 * of when it's dropped. `applied` tells `dispose` which side of the step is
 * still in the document: a dropped redo step (applied = false) must not free
 * what the document now shows, a dropped old step (applied = true) must not
 * free its "after".
 */

export interface Step {
  label: string;
  /** A lucide icon name for the History panel. */
  icon: string;
  undo(): void;
  redo(): void;
  dispose(applied: boolean): void;
}

export class History {
  steps: Step[] = [];
  /** How many steps are applied; steps[index] is the next one to redo. */
  index = 0;
  /** Bumps on every change, for the interface. */
  rev = 0;

  push(step: Step) {
    for (const s of this.steps.splice(this.index)) s.dispose(false);
    this.steps.push(step);
    this.index = this.steps.length;
    this.rev++;
  }

  get canUndo() {
    return this.index > 0;
  }

  get canRedo() {
    return this.index < this.steps.length;
  }

  undo(): Step | null {
    if (!this.canUndo) return null;
    const step = this.steps[--this.index];
    step.undo();
    this.rev++;
    return step;
  }

  redo(): Step | null {
    if (!this.canRedo) return null;
    const step = this.steps[this.index++];
    step.redo();
    this.rev++;
    return step;
  }

  /** Moves to the state after `count` steps. */
  goTo(count: number) {
    count = Math.max(0, Math.min(this.steps.length, count));
    while (this.index > count) this.undo();
    while (this.index < count) this.redo();
  }

  /** Makes the last `n` steps one (they must be the last applied), named `label`. */
  joinLast(n: number, label: string, icon: string) {
    if (n < 2 || this.index !== this.steps.length || n > this.steps.length) return;
    const parts = this.steps.splice(this.steps.length - n);
    this.steps.push({
      label,
      icon,
      undo: () => [...parts].reverse().forEach((s) => s.undo()),
      redo: () => parts.forEach((s) => s.redo()),
      dispose: (applied) => parts.forEach((s) => s.dispose(applied)),
    });
    this.index = this.steps.length;
    this.rev++;
  }

  clear() {
    this.steps.forEach((s, i) => s.dispose(i < this.index));
    this.steps = [];
    this.index = 0;
    this.rev++;
  }
}
