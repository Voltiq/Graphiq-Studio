import { useSyncExternalStore } from "react";
import { CircleAlert, CircleCheck, Info, TriangleAlert, X } from "lucide-react";
import { dismiss, getToasts, subscribeToasts } from "../lib/toast";
import { t } from "../lib/i18n";
import { IconButton } from "./ui/Button";
import { Button } from "./ui/Button";

const ICONS = { success: CircleCheck, error: CircleAlert, warning: TriangleAlert, info: Info };

export function Toasts() {
  const toasts = useSyncExternalStore(subscribeToasts, getToasts);
  return (
    <div className="toast-stack">
      {toasts.map((item) => {
        const Icon = ICONS[item.kind];
        return (
          <div key={item.id} className={`toast toast-${item.kind}`} role={item.kind === "error" ? "alert" : "status"}>
            <Icon className="toast-icon" size={18} aria-hidden="true" />
            <div className="toast-content">
              <div className="toast-title">{item.title}</div>
              {item.description && <div className="toast-description">{item.description}</div>}
              {item.action && (
                <div className="toast-actions">
                  <Button
                    spacing="compact"
                    onClick={() => {
                      item.action?.run();
                      dismiss(item.id);
                    }}
                  >
                    {item.action.label}
                  </Button>
                </div>
              )}
            </div>
            <IconButton icon={X} label={t("Dismiss")} spacing="compact" onClick={() => dismiss(item.id)} />
          </div>
        );
      })}
    </div>
  );
}
