import { z } from 'zod'

/**
 * Native multi-provider registry (v2).
 *
 * Unlike the legacy cc-haha system (fixed main/fable/haiku/sonnet/opus slots,
 * managed by the desktop app), providers here are first-class CLI citizens:
 * - any number of providers, each with any number of models
 * - stored in <config-home>/providers.json (~/.haha/providers.json)
 * - openai_chat / openai_responses formats are converted in-process by the
 *   CLI itself (no local proxy server involved)
 */

export const ProviderApiFormatSchema = z.enum([
  // Endpoint speaks the Anthropic Messages API natively (passthrough).
  'anthropic',
  // OpenAI Chat Completions (/v1/chat/completions), converted in-process.
  'openai_chat',
  // OpenAI Responses API (/v1/responses), converted in-process.
  'openai_responses',
])
export type ProviderApiFormat = z.infer<typeof ProviderApiFormatSchema>

export const ProviderAuthSchemeSchema = z.enum([
  // x-api-key header (Anthropic-style)
  'api_key',
  // Authorization: Bearer header (OpenAI-style and most gateways)
  'auth_token',
])
export type ProviderAuthScheme = z.infer<typeof ProviderAuthSchemeSchema>

export const ProviderModelSchema = z.object({
  /** Model identifier sent to the API, e.g. "deepseek-chat". */
  id: z.string().min(1),
  /** Optional human-friendly display name shown in pickers. */
  name: z.string().optional(),
  /** Optional context window size in tokens. */
  contextWindow: z.number().int().positive().optional(),
  /** Optional max output tokens. */
  maxOutputTokens: z.number().int().positive().optional(),
  /**
   * Optional capability tags, e.g. ["thinking", "effort"]. When omitted, a
   * conservative default is applied (see runtimeEnv.ts).
   */
  capabilities: z.array(z.string()).optional(),
})
export type ProviderModel = z.infer<typeof ProviderModelSchema>

export const ProviderSchema = z.object({
  /** Stable unique id (uuid or user-chosen slug). */
  id: z.string().min(1),
  /** Display name, e.g. "DeepSeek" or "My LiteLLM". */
  name: z.string().min(1),
  /** API origin, e.g. "https://api.deepseek.com/anthropic". */
  baseUrl: z.string().min(1),
  apiFormat: ProviderApiFormatSchema.default('anthropic'),
  apiKey: z.string().default(''),
  /** Default depends on apiFormat: anthropic->auth_token, openai_*->auth_token. */
  authScheme: ProviderAuthSchemeSchema.optional(),
  /** Any number of models. First entry is the fallback default. */
  models: z.array(ProviderModelSchema).default([]),
  /** Model used for the main agent loop. Falls back to models[0]. */
  activeModelId: z.string().optional(),
  /** Model used for internal small/fast tasks. Falls back to active model. */
  smallModelId: z.string().optional(),
  notes: z.string().optional(),
})
export type Provider = z.infer<typeof ProviderSchema>

export const ProviderRegistrySchema = z.object({
  version: z.literal(2).default(2),
  activeProviderId: z.string().nullable().default(null),
  providers: z.array(ProviderSchema).default([]),
})
export type ProviderRegistry = z.infer<typeof ProviderRegistrySchema>

export function resolveActiveModel(provider: Provider): ProviderModel | null {
  const byId = provider.models.find(m => m.id === provider.activeModelId)
  return byId ?? provider.models[0] ?? null
}

export function resolveSmallModel(provider: Provider): ProviderModel | null {
  const byId = provider.models.find(m => m.id === provider.smallModelId)
  return byId ?? resolveActiveModel(provider)
}

export function resolveAuthScheme(provider: Provider): ProviderAuthScheme {
  return provider.authScheme ?? 'auth_token'
}
