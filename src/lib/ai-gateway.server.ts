import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { generateText } from "ai";

// Passerelle IA optionnelle, DÉSACTIVÉE par défaut (AI_PROVIDER_ENABLED=false).
//
// GlobeLink fonctionne sans IA : la recherche et le planificateur sont à
// règles (src/lib/search, src/lib/planner). Ce module permet de rebrancher
// plus tard un fournisseur payant compatible avec l'API OpenAI, sans réécrire
// les appels existants. Aucun fournisseur, aucune URL ni aucun modèle n'est
// codé en dur : tout vient de la configuration serveur, et rien n'est appelé
// tant que AI_PROVIDER_ENABLED ne vaut pas « true ».
//
//   AI_PROVIDER_ENABLED=true
//   AI_PROVIDER_BASE_URL=https://…/v1   (https obligatoire)
//   AI_PROVIDER_API_KEY=…               (secret serveur uniquement)
//   AI_PROVIDER_MODEL=…

export type TravelAiConfigurationStatus =
  | { configured: true; providerName: string; modelId: string }
  | { configured: false; reason: string };

type TravelAiRequestContext = { deadlineAt: number };

type GenerateOptions = {
  system?: string;
  prompt: string;
  temperature?: number;
  maxOutputTokens?: number;
  thinkingLevel?: "minimal" | "low" | "medium" | "high";
  requestContext?: TravelAiRequestContext;
};

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_OUTPUT_TOKENS = 8_192;

export const AI_PROVIDER_DISABLED_MESSAGE =
  "Le fournisseur d'IA est désactivé (AI_PROVIDER_ENABLED=false). GlobeLink utilise la recherche et le planificateur à règles.";

function serverValue(name: string) {
  const value = typeof process !== "undefined" ? process.env[name] : undefined;
  const trimmed = value?.trim() ?? "";
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  )
    return trimmed.slice(1, -1).trim();
  return trimmed;
}

/** Vrai uniquement si AI_PROVIDER_ENABLED vaut explicitement « true ». */
export function isAiProviderEnabled() {
  return serverValue("AI_PROVIDER_ENABLED").toLowerCase() === "true";
}

function providerSettings() {
  if (!isAiProviderEnabled()) return { error: AI_PROVIDER_DISABLED_MESSAGE } as const;
  const rawUrl = serverValue("AI_PROVIDER_BASE_URL");
  const apiKey = serverValue("AI_PROVIDER_API_KEY");
  const modelId = serverValue("AI_PROVIDER_MODEL");
  let baseURL: URL;
  try {
    baseURL = new URL(rawUrl);
  } catch {
    return { error: "AI_PROVIDER_BASE_URL manque ou n'est pas une URL valide." } as const;
  }
  if (baseURL.protocol !== "https:" || baseURL.username || baseURL.password)
    return { error: "AI_PROVIDER_BASE_URL doit être une URL https sans identifiants." } as const;
  if (!apiKey) return { error: "AI_PROVIDER_API_KEY manque côté serveur." } as const;
  if (!modelId) return { error: "AI_PROVIDER_MODEL manque côté serveur." } as const;
  return { baseURL: baseURL.toString(), apiKey, modelId, providerName: baseURL.hostname } as const;
}

/** Contexte partagé par les générations d'une même requête (délai global). */
export function createTravelAiRequestContext(timeoutMs = 240_000): TravelAiRequestContext {
  return { deadlineAt: Date.now() + timeoutMs };
}

export function getTravelAiConfigurationStatus(): TravelAiConfigurationStatus {
  const settings = providerSettings();
  if ("error" in settings) return { configured: false, reason: settings.error as string };
  return { configured: true, providerName: settings.providerName, modelId: settings.modelId };
}

export function createTravelAiProvider() {
  const settings = providerSettings();
  if ("error" in settings) throw new Error(settings.error);
  const provider = createOpenAICompatible({
    name: "globelink-ai-provider",
    baseURL: settings.baseURL,
    apiKey: settings.apiKey,
  });
  return { provider, modelId: settings.modelId, providerName: settings.providerName } as const;
}

export async function generateTravelAiText(options: GenerateOptions) {
  const ai = createTravelAiProvider();
  const deadline = options.requestContext?.deadlineAt ?? Date.now() + DEFAULT_TIMEOUT_MS;
  const timeoutMs = Math.min(DEFAULT_TIMEOUT_MS, deadline - Date.now());
  if (timeoutMs <= 0) throw new Error("Délai de génération dépassé.");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const { text } = await generateText({
      model: ai.provider(ai.modelId),
      system: options.system,
      prompt: options.prompt,
      temperature: options.temperature,
      maxOutputTokens: Math.min(options.maxOutputTokens ?? 2_048, MAX_OUTPUT_TOKENS),
      maxRetries: 0,
      abortSignal: controller.signal,
    });
    if (!text.trim()) throw new Error("Le fournisseur d'IA a renvoyé une réponse vide.");
    return { text, providerName: ai.providerName, modelId: ai.modelId };
  } finally {
    clearTimeout(timer);
  }
}
