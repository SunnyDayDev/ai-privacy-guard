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
