import { describe, expect, it, vi } from "vitest";

import {
  classifyWithApprovedInitialShipping,
  hasApprovedInitialShipping,
  withApprovedInitialShippingReply,
} from "./approved-initial-shipping";

const fact = "La primera entrega va incluida en el precio para Colombia.";
const reply = "El envío inicial está incluido en Colombia.";
const veto = { isPromise: true, suspectPhrase: "te regalo otra prenda" };

describe("approved initial shipping", () => {
  it("reads the authorized fact from the agent system prompt only", () => {
    expect(
      hasApprovedInitialShipping(`ENVÍOS. Despachamos desde Palmira. ${fact} En Palmira...`),
    ).toBe(true);
    for (const prompt of [undefined, "Tenemos envíos gratis.", `No digas: «${fact}»`]) {
      expect(hasApprovedInitialShipping(prompt)).toBe(false);
      expect(withApprovedInitialShippingReply(prompt)).toBe(prompt);
    }
    expect(withApprovedInitialShippingReply(fact)).toContain(reply);
  });

  it("accepts exactly the approved standalone sentence for an opted-in agent", async () => {
    const classify = vi.fn().mockResolvedValue(veto);
    await expect(classifyWithApprovedInitialShipping(reply, true, classify)).resolves.toEqual({
      isPromise: false,
      suspectPhrase: null,
    });
    expect(classify).not.toHaveBeenCalled();
  });

  it("still checks the same sentence for an agent without this policy", async () => {
    const classify = vi.fn().mockResolvedValue(veto);
    await expect(classifyWithApprovedInitialShipping(reply, false, classify)).resolves.toEqual(
      veto,
    );
    expect(classify).toHaveBeenCalledWith(reply);
  });

  it("keeps checking all other sentences, including a gift and a guaranteed date", async () => {
    const classify = vi.fn().mockResolvedValue(veto);
    const other = "Te regalo otra prenda. Te garantizo que llega mañana.";
    await expect(
      classifyWithApprovedInitialShipping(`${reply} ${other}`, true, classify),
    ).resolves.toEqual(veto);
    expect(classify).toHaveBeenCalledWith(other.replace(". Te", ".\nTe"));
  });

  it.each([
    "El reenvío está incluido en Colombia.",
    "El envío inicial está incluido en Panamá.",
    "El envío inicial está incluido en Colombia y te regalo otra prenda.",
    "Si pagas ya, el envío inicial está incluido en Colombia.",
    "«El envío inicial está incluido en Colombia.»",
  ])("does not exempt noncanonical claims: %s", async (candidate) => {
    const classify = vi.fn().mockResolvedValue(veto);
    await classifyWithApprovedInitialShipping(candidate, true, classify);
    expect(classify).toHaveBeenCalledWith(candidate);
  });
});
