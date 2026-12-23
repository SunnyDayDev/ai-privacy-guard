import type { Finding } from "./guard.ts";

export type Detector = "rules" | "model" | "configured";
export const modes: Record<string, string> = {
  configured: "CLI defaults",
  rules: "Rules only",
  model: "Model only",
  screen: "Model + strong rules",
  confirm: "Rules → model confirms matches",
  reverse: "Model → rules confirm matches",
  both: "Rules + model · either flags",
  off: "Off",
};
export const fallbacks: Record<string, string> = {
  stop: "Stop on incomplete scan",
  rules: "Use rules if the model fails",
};
const overlap = (a: Finding, b: Finding) => a.start < b.end && b.start < a.end;

export async function evaluate(
  mode: string,
  fallback: string,
  keepStrong: boolean,
  check: (d: Detector) => Promise<Finding[]>,
) {
  const result = (hits: Finding[], fallback = false) => ({ hits, fallback });
  if (mode === "off") return result([]);
  if (mode === "rules" || mode === "configured")
    return result(await check(mode));
  if (!["confirm", "reverse", "both", "model", "screen"].includes(mode))
    throw new Error("Unknown policy");
  let rules: Finding[] | undefined;
  if (mode === "confirm" || mode === "both") {
    rules = await check("rules");
    if (
      mode === "confirm" &&
      (!rules.length ||
        (keepStrong && rules.every((h) => h.decision === "block")))
    )
      return result(rules);
  }
  let model: Finding[];
  try {
    model = await check("model");
  } catch {
    if (fallback !== "rules") throw new Error("Model unavailable");
    return result(rules ?? (await check("rules")), true);
  }
  if (mode === "model" || (mode === "reverse" && !model.length && !keepStrong))
    return result(model);
  rules ??= await check("rules");
  if (mode === "both" || mode === "screen") {
    const kept =
      mode === "screen" ? rules.filter((r) => r.decision === "block") : rules;
    return result([
      ...kept,
      ...model.filter((m) => !kept.some((r) => overlap(r, m))),
    ]);
  }
  return result(
    rules.filter(
      (r) =>
        (keepStrong && r.decision === "block") ||
        model.some((m) => overlap(r, m)),
    ),
  );
}
