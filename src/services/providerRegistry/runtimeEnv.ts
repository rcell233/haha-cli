import { attributionHeaderEnvForModel } from '../../server/services/attributionHeaderPolicy.js'
import { MODEL_CONTEXT_WINDOWS_ENV_KEY } from '../../utils/model/modelContextWindows.js'
import { findProviderForModel, getActiveProvider, setActiveModel, setActiveProvider } from './store.js'
import {
  type Provider,
  type ProviderModel,
  resolveActiveModel,
  resolveAuthScheme,
  resolveSmallModel,
} from './types.js'

/**
 * Marker consumed by src/services/api/client.ts to route requests through the
 * in-process OpenAI protocol converter ('openai_chat' | 'openai_responses').
 * Deliberately exported via env so spawned subagents inherit the routing.
 */
export const PROVIDER_API_FORMAT_ENV_KEY = 'HAHA_PROVIDER_API_FORMAT'
export const PROVIDER_ACTIVE_ID_ENV_KEY = 'HAHA_PROVIDER_ACTIVE_ID'

/**
 * Capability tags assumed for models that don't declare any. Mirrors the
 * legacy custom-preset default so behavior is unchanged for migrated configs.
 */
const DEFAULT_MODEL_CAPABILITIES =
  'thinking,effort,adaptive_thinking,xhigh_effort,max_effort'

export const PROVIDER_MANAGED_ENV_KEYS = [
  'HAHA_BASE_URL',
  'HAHA_API_KEY',
  'HAHA_AUTH_TOKEN',
  'HAHA_MODEL',
  'HAHA_SMALL_FAST_MODEL',
  'HAHA_DEFAULT_FABLE_MODEL',
  'HAHA_DEFAULT_HAIKU_MODEL',
  'HAHA_DEFAULT_SONNET_MODEL',
  'HAHA_DEFAULT_OPUS_MODEL',
  'HAHA_DEFAULT_FABLE_MODEL_SUPPORTED_CAPABILITIES',
  'HAHA_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES',
  'HAHA_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES',
  'HAHA_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES',
  'ENABLE_TOOL_SEARCH',
  'HAHA_ATTRIBUTION_HEADER',
  MODEL_CONTEXT_WINDOWS_ENV_KEY,
  PROVIDER_API_FORMAT_ENV_KEY,
  PROVIDER_ACTIVE_ID_ENV_KEY,
] as const

function capabilitiesFor(model: ProviderModel | null): string {
  if (!model) return DEFAULT_MODEL_CAPABILITIES
  if (!model.capabilities) return DEFAULT_MODEL_CAPABILITIES
  return model.capabilities.join(',')
}

/**
 * Build the process env that activates `provider` for this CLI run.
 *
 * The CLI core still resolves models through the alias plumbing
 * (HAHA_MODEL / HAHA_DEFAULT_*_MODEL / HAHA_SMALL_FAST_MODEL), so we map:
 * - main loop + sonnet/opus/fable aliases -> the provider's active model
 * - haiku alias + small-fast -> the provider's small model
 * Arbitrary additional models are surfaced through /model (see
 * getProviderModelOptions) and can be selected per session.
 */
export function buildProviderRuntimeEnv(
  provider: Provider,
): Record<string, string> {
  const active = resolveActiveModel(provider)
  const small = resolveSmallModel(provider)
  if (!active) return {}

  const activeId = active.id
  const smallId = small?.id ?? activeId

  const contextWindows: Record<string, number> = {}
  for (const model of provider.models) {
    if (model.contextWindow) contextWindows[model.id] = model.contextWindow
  }

  const authScheme = resolveAuthScheme(provider)
  const key = provider.apiKey
  const authEnv: Record<string, string> =
    authScheme === 'api_key'
      ? key
        ? { HAHA_API_KEY: key }
        : {}
      : { HAHA_API_KEY: '', ...(key ? { HAHA_AUTH_TOKEN: key } : {}) }

  const activeCaps = capabilitiesFor(active)
  const smallCaps = capabilitiesFor(small)

  return {
    HAHA_BASE_URL: provider.baseUrl,
    ...authEnv,
    HAHA_MODEL: activeId,
    HAHA_SMALL_FAST_MODEL: smallId,
    HAHA_DEFAULT_HAIKU_MODEL: smallId,
    HAHA_DEFAULT_SONNET_MODEL: activeId,
    HAHA_DEFAULT_OPUS_MODEL: activeId,
    HAHA_DEFAULT_FABLE_MODEL: activeId,
    HAHA_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES: smallCaps,
    HAHA_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES: activeCaps,
    HAHA_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES: activeCaps,
    HAHA_DEFAULT_FABLE_MODEL_SUPPORTED_CAPABILITIES: activeCaps,
    ...(Object.keys(contextWindows).length > 0 && {
      [MODEL_CONTEXT_WINDOWS_ENV_KEY]: JSON.stringify(contextWindows),
    }),
    ...(provider.apiFormat === 'anthropic' && { ENABLE_TOOL_SEARCH: 'true' }),
    [PROVIDER_API_FORMAT_ENV_KEY]: provider.apiFormat,
    [PROVIDER_ACTIVE_ID_ENV_KEY]: provider.id,
    ...attributionHeaderEnvForModel(activeId),
  }
}

/**
 * Merge the active provider's env over settings-sourced env. Provider config
 * wins over any HAHA_* routing vars from settings files, and stale managed
 * keys are stripped first so switching providers never leaves residue.
 */
export function mergeActiveProviderRegistryEnv(
  settingsEnv: Record<string, string>,
): Record<string, string> {
  const provider = getActiveProvider()
  if (!provider) return settingsEnv

  const providerEnv = buildProviderRuntimeEnv(provider)
  if (Object.keys(providerEnv).length === 0) return settingsEnv

  const cleaned = { ...settingsEnv }
  for (const managedKey of PROVIDER_MANAGED_ENV_KEYS) {
    delete cleaned[managedKey]
  }
  return { ...cleaned, ...providerEnv }
}

/**
 * Apply the active provider (used for in-session switching): mutates
 * process.env directly, removing stale managed keys first.
 */
export function applyActiveProviderToProcessEnv(): void {
  const provider = getActiveProvider()
  if (!provider) return
  const providerEnv = buildProviderRuntimeEnv(provider)
  if (Object.keys(providerEnv).length === 0) return
  for (const managedKey of PROVIDER_MANAGED_ENV_KEYS) {
    delete process.env[managedKey]
  }
  Object.assign(process.env, providerEnv)
}

/**
 * A /model selection may name a model owned by a non-active provider. Switch
 * the registry to that provider (persisted, with this model as its active
 * model) and re-apply process env so in-session routing follows the choice.
 * Returns the provider switched to, or null when the selection belongs to
 * the active provider or no registry provider at all.
 */
export function switchProviderForModelSelection(
  modelId: string | null,
): Provider | null {
  const owner = findProviderForModel(modelId)
  if (!owner) return null
  const active = getActiveProvider()
  if (active?.id === owner.id) return null
  const normalized = modelId!.replace(/\[1m\]$/i, '')
  setActiveProvider(owner.id)
  if (owner.activeModelId !== normalized) {
    setActiveModel(owner.id, normalized)
  }
  applyActiveProviderToProcessEnv()
  return owner
}
