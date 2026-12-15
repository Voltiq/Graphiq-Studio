/* Key combinations as the command list writes them, such as "Ctrl+Shift+N". */

/** "Ctrl+Shift+N" for a key event; letters upper case, the rest as `KeyboardEvent.key`. */
export function comboOf(e: KeyboardEvent): string {
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  let k = e.key;
  if (k === " " || e.code === "Space") k = "Space";
  else if (e.code.startsWith("Numpad") && (k === "+" || k === "-")) k = e.code;
  else if (k.length === 1) k = k.toUpperCase();
  // Shift changes the character on many keys; for the bracket and digit keys use the key itself.
  if (e.code.startsWith("Digit") && (e.altKey || e.ctrlKey)) k = e.code.slice(5);
  if (e.code === "BracketLeft") k = "[";
  if (e.code === "BracketRight") k = "]";
  if (e.code === "Comma") k = ",";
  parts.push(k);
  return parts.join("+");
}

/** Shown in menus and tooltips: as written, with Windows' names. */
export function keyLabel(combo: string): string {
  return combo.replace("PageUp", "PgUp").replace("PageDown", "PgDn").replace("NumpadAdd", "Num +").replace("NumpadSubtract", "Num −").replace("Delete", "Del");
}
