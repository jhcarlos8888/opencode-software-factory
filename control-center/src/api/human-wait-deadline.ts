/** Only unresolved human decisions expire; a bounded grace period protects
 * the response claim while the provider acknowledges an explicit answer. */
export function humanWaitTimeoutMs(raw = process.env.FACTORY_HUMAN_WAIT_TIMEOUT_MS): number {
  if (typeof raw !== "string" || !/^\d+$/.test(raw)) return 300_000;
  const value=Number(raw);
  return Number.isSafeInteger(value) && value>=1000 && value<=3600000 ? value : 300_000;
}
export function humanWaitAction(status: string | undefined, createdAt: string, now: number, timeout: number): "stop" | "wait" | "expire" {
  if (status!=="pending" && status!=="responding") return "stop";
  const start=Date.parse(createdAt);
  if(!Number.isFinite(start)) return "stop";
  if (now-start<timeout) return "wait";
  return status==="responding" && now-start<timeout+30_000 ? "wait" : "expire";
}
