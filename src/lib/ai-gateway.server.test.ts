import { afterEach, describe, expect, it, vi } from "vitest";
import { generateText } from "ai";
import {
  AI_PROVIDER_DISABLED_MESSAGE,
  createTravelAiProvider,
  generateTravelAiText,
  getTravelAiConfigurationStatus,
  isAiProviderEnabled,
} from "./ai-gateway.server";

vi.mock("ai", () => ({ generateText: vi.fn() }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("passerelle IA optionnelle", () => {
  it("est désactivée par défaut et n'appelle rien", async () => {
    vi.stubEnv("AI_PROVIDER_ENABLED", "");
    vi.stubEnv("AI_PROVIDER_API_KEY", "cle-fictive");
    expect(isAiProviderEnabled()).toBe(false);
    expect(getTravelAiConfigurationStatus()).toEqual({
      configured: false,
      reason: AI_PROVIDER_DISABLED_MESSAGE,
    });
    await expect(generateTravelAiText({ prompt: "Bonjour" })).rejects.toThrow(/désactivé/);
    expect(generateText).not.toHaveBeenCalled();
  });

  it("reste désactivée pour toute valeur autre que « true »", () => {
    for (const value of ["false", "1", "yes", "TRUE "]) {
      vi.stubEnv("AI_PROVIDER_ENABLED", value);
      expect(isAiProviderEnabled()).toBe(value.trim().toLowerCase() === "true");
    }
  });

  it("exige une URL https, une clé et un modèle une fois activée", () => {
    vi.stubEnv("AI_PROVIDER_ENABLED", "true");
    vi.stubEnv("AI_PROVIDER_BASE_URL", "http://exemple.test/v1");
    vi.stubEnv("AI_PROVIDER_API_KEY", "cle-fictive");
    vi.stubEnv("AI_PROVIDER_MODEL", "modele-test");
    expect(getTravelAiConfigurationStatus().configured).toBe(false);
    vi.stubEnv("AI_PROVIDER_BASE_URL", "https://exemple.test/v1");
    vi.stubEnv("AI_PROVIDER_API_KEY", "");
    expect(() => createTravelAiProvider()).toThrow(/AI_PROVIDER_API_KEY/);
  });

  it("utilise le fournisseur configuré quand il est explicitement activé", async () => {
    vi.stubEnv("AI_PROVIDER_ENABLED", "true");
    vi.stubEnv("AI_PROVIDER_BASE_URL", "https://exemple.test/v1");
    vi.stubEnv("AI_PROVIDER_API_KEY", "cle-fictive");
    vi.stubEnv("AI_PROVIDER_MODEL", "modele-test");
    vi.mocked(generateText).mockResolvedValueOnce({ text: "Réponse" } as never);
    const result = await generateTravelAiText({ prompt: "Bonjour" });
    expect(result).toMatchObject({
      text: "Réponse",
      providerName: "exemple.test",
      modelId: "modele-test",
    });
  });
});
