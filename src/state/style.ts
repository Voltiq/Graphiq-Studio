/*
 * Layer effects from the menus and the Layers panel: opening the Layer style
 * dialog, showing or hiding effects, and copying a style between layers.
 */

import { styleStep, type Doc, type EffectKind, type Layer, type LayerStyle } from "../engine/document";
import { EFFECT_NAMES } from "../engine/effects";
import { t } from "../lib/i18n";
import { toast } from "../lib/toast";
import { activeDoc } from "./app";
import { openDialog } from "./dialogs";
import { afterEdit, changed, settle } from "./editor";

/** The style copied with Copy layer style. */
let copied: LayerStyle | null = null;

/** Whether a layer can take effects (a group or an adjustment layer can't), saying why not. */
export function canStyle(layer: Layer | undefined, quiet = false): layer is Layer {
  if (!layer) return false;
  if (layer.children || layer.adjust) {
    if (!quiet)
      toast({
        kind: "info",
        title: layer.children ? t("A group can't have effects") : t("An adjustment layer can't have effects"),
        description: t("Pick a layer with pixels, text, a shape or a fill."),
      });
    return false;
  }
  if (layer.lock?.all) {
    if (!quiet) toast({ kind: "info", title: t("“{0}” is locked", layer.name), description: t("Unlock it in the Layers panel to change it.") });
    return false;
  }
  return true;
}

function withLayer(fn: (doc: Doc, layer: Layer) => void, layer?: Layer) {
  const doc = activeDoc();
  settle(doc);
  const l = layer ?? doc?.active;
  if (!doc || !canStyle(l)) return;
  fn(doc, l);
  afterEdit();
  changed();
}

function set(doc: Doc, layer: Layer, style: LayerStyle | undefined, label: string, icon?: string) {
  styleStep(doc, layer, style, label, icon);
}

export const styleCommands = {
  /** Opens the Layer style dialog, at effect `kind` (switched on) when given. */
  open: (kind?: EffectKind, layer?: Layer) =>
    withLayer((doc, l) => {
      if (doc.activeId !== l.id) doc.activeId = l.id;
      doc.maskEditing = false;
      openDialog({ kind: "style", docId: doc.id, layerId: l.id, focus: kind });
    }, layer),
  /** Shows or hides one effect, or all of them. */
  toggle: (kind?: EffectKind, layer?: Layer) =>
    withLayer((doc, l) => {
      const s = l.style;
      if (!s) return;
      if (!kind) return set(doc, l, { ...s, hidden: !s.hidden }, s.hidden ? t("Show effects") : t("Hide effects"), "eye");
      const e = s.effects.find((x) => x.kind === kind);
      if (!e) return;
      set(doc, l, { ...s, effects: s.effects.map((x) => (x === e ? { ...e, enabled: !e.enabled } : x)) }, e.enabled ? t("Hide {0}", t(EFFECT_NAMES[kind]).toLowerCase()) : t("Show {0}", t(EFFECT_NAMES[kind]).toLowerCase()), "eye");
    }, layer),
  /** Deletes one effect. */
  remove: (kind: EffectKind, layer?: Layer) =>
    withLayer((doc, l) => {
      const s = l.style;
      if (!s?.effects.some((e) => e.kind === kind)) return;
      set(doc, l, { ...s, effects: s.effects.filter((e) => e.kind !== kind) }, t("Delete {0}", t(EFFECT_NAMES[kind]).toLowerCase()), "trash-2");
    }, layer),
  /** Takes every effect away (and the fill opacity back to 100 %). */
  clear: (layer?: Layer) =>
    withLayer((doc, l) => {
      if (l.style) set(doc, l, undefined, t("Clear layer style"), "trash-2");
    }, layer),
  copy: (layer?: Layer) => {
    const l = layer ?? activeDoc()?.active;
    if (!l?.style) return void toast({ kind: "info", title: t("No layer style to copy"), description: t("The active layer has no effects.") });
    copied = l.style;
    toast({ kind: "success", title: t("Layer style copied") });
    changed();
  },
  paste: (layer?: Layer) =>
    withLayer((doc, l) => {
      if (copied) set(doc, l, copied, t("Paste layer style"), "clipboard-paste");
    }, layer),
  hasCopy: () => !!copied,
};
