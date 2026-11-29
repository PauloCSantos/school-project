import { signal } from '@angular/core';

export type DraftValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly DraftValue[]
  | { readonly [field: string]: DraftValue };

/** Compares the complete local draft using field values normalized by its consumer. */
export class DraftCloseState {
  private readonly baseline = signal<DraftValue>(undefined);

  captureBaseline(value: DraftValue): void {
    this.baseline.set(structuredClone(value));
  }

  hasChanges(value: DraftValue): boolean {
    return !sameValue(this.baseline(), value);
  }

  clear(): void {
    this.baseline.set(undefined);
  }
}

function sameValue(left: DraftValue, right: DraftValue): boolean {
  if (Object.is(left, right)) return true;
  if (left == null || right == null || typeof left !== 'object' || typeof right !== 'object') {
    return false;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      Array.from(left).every((value, index) => sameValue(value, right[index]))
    );
  }
  const leftFields = new Map(Object.entries(left));
  const rightFields = new Map(Object.entries(right));
  const fields = new Set([...leftFields.keys(), ...rightFields.keys()]);
  return [...fields].every((field) => sameValue(leftFields.get(field), rightFields.get(field)));
}
