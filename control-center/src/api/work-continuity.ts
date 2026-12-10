export const CONTINUITY_LIMIT = 26000;
const marker = "\n[Fragmento omitido del contexto; el original permanece disponible en el historial.]\n";

function bounded(value: string, limit: number): string {
  if (value.length <= limit) return value;
  if (limit <= marker.length) return "";
  const available = limit - marker.length;
  const head = Math.ceil(available * 0.6);
  return value.slice(0, head) + marker + value.slice(-(available - head));
}

type Thread = { id: string; projectPath: string; objective: string };
type Message = { role: string; roundNumber: number; content: string };

/** Reserve capacity for actual conversation before operational receipts.
 * Never duplicate the original (often a long pasted log) as a message. */
export function composeWorkContinuity(thread: Thread, messages: Message[], evidence: string): string {
  const header = [
    "PROCESO PRINCIPAL: " + thread.id,
    "PROYECTO: " + thread.projectPath,
    "OBJETIVO ORIGINAL (no reemplazar):",
    bounded(thread.objective, 6000),
    "HISTORIAL CONVERSACIONAL PERSISTIDO:"
  ].join("\n");
  const conversationBudget = CONTINUITY_LIMIT - header.length - 2200;
  const selected: string[] = [];
  let remaining = conversationBudget;
  const relevant = messages.filter(message => message.role !== "system" &&
    !(message.role === "user" && message.roundNumber === 1 && message.content === thread.objective));
  for (const message of relevant.slice(-24).reverse()) {
    if (remaining < 300) break;
    const label = "\n[RONDA " + message.roundNumber + " · " + message.role + "]\n";
    const body = bounded(message.content, Math.min(9000, remaining - label.length));
    if (!body) break;
    selected.unshift(label + body);
    remaining -= label.length + body.length;
  }
  const conversation = header + selected.join("");
  return conversation + "\n\n" + bounded(evidence, CONTINUITY_LIMIT - conversation.length - 2);
}
