import { Brush, PaintBucket, SquareDashed } from "lucide-react";
import { t } from "../lib/i18n";
import { activeDoc, useApp } from "../state/app";
import { activePath, pathCommands, pen, penTool, savePen } from "../state/paths";
import { Button } from "./ui/Button";
import { Checkbox } from "./ui/Controls";

/** The pen tool's options: what to do with the path, and how it's drawn. */
export function PenOptions() {
  useApp();
  const p = activePath(activeDoc());
  const drawing = !!pen.drawing;
  const hint = drawing
    ? t("Click to add corners, drag for curves (Shift: 45°, Alt: one handle). Click the first anchor to close; Enter or Esc leaves it open.")
    : t("Click and drag to draw. Ctrl+drag moves anchors and handles, Alt+click makes a corner, a click on the path adds an anchor, Delete removes one.");
  return (
    <div className="text-opts">
      <Button spacing="compact" appearance="subtle" iconBefore={SquareDashed} shortcut="Ctrl+Enter" disabled={!p} onClick={() => pathCommands.toSelection()}>
        {t("Selection")}
      </Button>
      <Button spacing="compact" appearance="subtle" iconBefore={PaintBucket} tooltip={t("Fill the path with the primary colour")} disabled={!p} onClick={pathCommands.fill}>
        {t("Fill")}
      </Button>
      <Button spacing="compact" appearance="subtle" iconBefore={Brush} tooltip={t("Paint along the path with the paintbrush")} disabled={!p} onClick={pathCommands.stroke}>
        {t("Stroke")}
      </Button>
      <Checkbox checked={penTool.simulatePressure} onChange={(v) => savePen({ simulatePressure: v })}>
        {t("Simulate pressure")}
      </Checkbox>
      <span className="vsep" aria-hidden="true" />
      <span className="opt-hint">{hint}</span>
    </div>
  );
}
