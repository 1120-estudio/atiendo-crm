import type { PromiseClassification } from "./semantic";

// Source of truth: the organization-scoped, operator-saved agent instructions.
// Never read this opt-in from the conversation, generated text, or retrieved content.
const approvedFact = "La primera entrega va incluida en el precio para Colombia.";
const canonicalReply = "El envío inicial está incluido en Colombia.";

export function hasApprovedInitialShipping(agentPrompt: string | undefined): boolean {
  return (agentPrompt ?? "")
    .split(/(?<=[.!?])[ \t]+|\r?\n/u)
    .some((sentence) => sentence.trim() === approvedFact);
}

export function withApprovedInitialShippingReply(
  agentPrompt: string | undefined,
): string | undefined {
  if (!hasApprovedInitialShipping(agentPrompt)) return agentPrompt;
  return (
    agentPrompt +
    "\n\nCuando preguntan por el costo de envío, comunica esta política con la frase " +
    `exacta como oración independiente: «${canonicalReply}» ` +
    "No extiendas esta condición a reenvíos, cambios ni destinos fuera de Colombia."
  );
}

/** Only the exact standalone policy sentence is exempted from semantic review. */
export async function classifyWithApprovedInitialShipping(
  candidate: string,
  approved: boolean,
  classify: (text: string) => Promise<PromiseClassification>,
): Promise<PromiseClassification> {
  if (!approved) return classify(candidate);
  const sentences = candidate.split(/(?<=[.!?])[ \t]+|\r?\n/u);
  const other = sentences.filter((sentence) => sentence.trim() !== canonicalReply);
  if (other.length === sentences.length) return classify(candidate);
  const remainder = other.join("\n").trim();
  if (remainder === "") return { isPromise: false, suspectPhrase: null };
  return classify(remainder);
}
