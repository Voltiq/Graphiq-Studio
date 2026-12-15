/* Lucide icons by name, for commands and history steps that store a name rather than a component. */

import {
  ArrowDown, ArrowLeftRight, ArrowUp, ArrowUpDown, Brush, Copy, Download, Eraser, Eye, FilePlus, FlipHorizontal2, FlipVertical2, FolderOpen, Hand, Image,
  Info, Keyboard, Layers, LayersPlus, LogOut, Maximize, Merge, Pencil, Pipette, Plus, RedoDot, Redo2, RefreshCw, RotateCcw, RotateCw, Save, Scan, Settings,
  SlidersHorizontal, Trash2, Undo2, X, ZoomIn, ZoomOut, type LucideIcon,
} from "lucide-react";

const ICONS: Record<string, LucideIcon> = {
  "arrow-down": ArrowDown,
  "arrow-left-right": ArrowLeftRight,
  "arrow-up": ArrowUp,
  "arrow-up-down": ArrowUpDown,
  brush: Brush,
  copy: Copy,
  download: Download,
  eraser: Eraser,
  eye: Eye,
  "file-plus": FilePlus,
  "flip-horizontal-2": FlipHorizontal2,
  "flip-vertical-2": FlipVertical2,
  "folder-open": FolderOpen,
  hand: Hand,
  image: Image,
  info: Info,
  keyboard: Keyboard,
  layers: Layers,
  "layers-plus": LayersPlus,
  "log-out": LogOut,
  maximize: Maximize,
  merge: Merge,
  pencil: Pencil,
  pipette: Pipette,
  plus: Plus,
  "redo-dot": RedoDot,
  "redo-2": Redo2,
  "refresh-cw": RefreshCw,
  "rotate-ccw": RotateCcw,
  "rotate-cw": RotateCw,
  save: Save,
  scan: Scan,
  settings: Settings,
  "sliders-horizontal": SlidersHorizontal,
  "trash-2": Trash2,
  "undo-2": Undo2,
  x: X,
  "zoom-in": ZoomIn,
  "zoom-out": ZoomOut,
};

export function icon(name: string | undefined): LucideIcon | undefined {
  return name ? ICONS[name] : undefined;
}
