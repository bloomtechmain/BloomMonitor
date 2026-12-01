import { FIX_LABEL, FIXES_BY_TYPE, largerSizes } from "@/lib/fixes";
import { AUTO_KINDS, type AutoPolicy } from "@/lib/fixes/auto";
import type { KindChoice } from "./forms";

/** The automatic fixes a resource can have, with the limit each one needs. */
export function autoChoices(type: string, size: string | null, details: Record<string, unknown>, policies: AutoPolicy[]): KindChoice[] {
  return AUTO_KINDS.filter((k) => FIXES_BY_TYPE[type]?.includes(k)).flatMap((kind): KindChoice[] => {
    const p = policies.find((x) => x.kind === kind);
    const saved = p ? { max: p.max_value, downtime: !!p.allow_downtime, cooldown: p.cooldown_minutes } : undefined;
    const base = { kind, label: FIX_LABEL[kind], saved, downtime: false };
    switch (kind) {
      case "resize-up": {
        const sizes = largerSizes(size ?? "");
        return sizes.length ? [{ ...base, limit: "size", sizes, current: size ?? undefined, downtime: true }] : [];
      }
      case "rds-storage":
        return [{ ...base, limit: "number", unit: "GB", current: details.storageGB ? `${details.storageGB} GB` : undefined }];
      case "ecs-tasks":
        return [{ ...base, limit: "number", unit: "tasks" }];
      case "lambda-concurrency":
        return [{ ...base, limit: "number", unit: "reserved executions" }];
      default:
        return [{ ...base, limit: "none" }];
    }
  });
}
