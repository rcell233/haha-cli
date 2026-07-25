import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { getClaudeConfigHomeDir } from '../../utils/envUtils.js'
import {
  type Provider,
  type ProviderModel,
  type ProviderRegistry,
  ProviderRegistrySchema,
} from './types.js'

export function getProviderRegistryPath(): string {
  return join(getClaudeConfigHomeDir(), 'providers.json')
}

let cachedRegistry: { registry: ProviderRegistry; mtimeMs: number } | null =
  null

function readRegistryFile(path: string): ProviderRegistry | null {
  try {
    const raw = fs.readFileSync(path, 'utf-8')
    const parsed = ProviderRegistrySchema.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/**
 * Load the registry. Reads through a small mtime-keyed cache so hot paths
 * (env building, model options) can call this freely.
 */
export function loadProviderRegistry(): ProviderRegistry {
  const path = getProviderRegistryPath()
  let mtimeMs = -1
  try {
    mtimeMs = fs.statSync(path).mtimeMs
  } catch {
    // File missing — fall through to migration attempt below.
  }

  if (cachedRegistry && cachedRegistry.mtimeMs === mtimeMs && mtimeMs !== -1) {
    return cachedRegistry.registry
  }

  let registry = mtimeMs === -1 ? null : readRegistryFile(path)
  if (!registry) {
    registry = migrateFromLegacy() ?? ProviderRegistrySchema.parse({})
    if (registry.providers.length > 0) {
      saveProviderRegistry(registry)
    }
  }
  cachedRegistry = { registry, mtimeMs }
  return registry
}

export function saveProviderRegistry(registry: ProviderRegistry): void {
  const path = getProviderRegistryPath()
  fs.mkdirSync(join(path, '..'), { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(registry, null, 2)}\n`, {
    mode: 0o600,
  })
  fs.renameSync(tmp, path)
  let mtimeMs = -1
  try {
    mtimeMs = fs.statSync(path).mtimeMs
  } catch {
    // Keep cache invalid if stat fails.
  }
  cachedRegistry = { registry, mtimeMs }
}

export function clearProviderRegistryCache(): void {
  cachedRegistry = null
}

export function getActiveProvider(): Provider | null {
  const registry = loadProviderRegistry()
  if (!registry.activeProviderId) return null
  return (
    registry.providers.find(p => p.id === registry.activeProviderId) ?? null
  )
}

export function upsertProvider(provider: Provider): ProviderRegistry {
  const registry = loadProviderRegistry()
  const idx = registry.providers.findIndex(p => p.id === provider.id)
  const providers = [...registry.providers]
  if (idx === -1) {
    providers.push(provider)
  } else {
    providers[idx] = provider
  }
  const next: ProviderRegistry = { ...registry, providers }
  saveProviderRegistry(next)
  return next
}

export function deleteProvider(id: string): ProviderRegistry {
  const registry = loadProviderRegistry()
  const next: ProviderRegistry = {
    ...registry,
    providers: registry.providers.filter(p => p.id !== id),
    activeProviderId:
      registry.activeProviderId === id ? null : registry.activeProviderId,
  }
  saveProviderRegistry(next)
  return next
}

export function setActiveProvider(id: string | null): ProviderRegistry {
  const registry = loadProviderRegistry()
  if (id !== null && !registry.providers.some(p => p.id === id)) {
    return registry
  }
  const next: ProviderRegistry = { ...registry, activeProviderId: id }
  saveProviderRegistry(next)
  return next
}

export function setActiveModel(
  providerId: string,
  modelId: string,
): ProviderRegistry {
  const registry = loadProviderRegistry()
  const providers = registry.providers.map(p =>
    p.id === providerId ? { ...p, activeModelId: modelId } : p,
  )
  const next: ProviderRegistry = { ...registry, providers }
  saveProviderRegistry(next)
  return next
}

export function newProviderId(): string {
  return randomUUID()
}

/**
 * Find the registry provider that owns a model id (exact match on the
 * provider's declared model list). Returns null when no provider declares it.
 */
export function findProviderForModel(modelId: string | null): Provider | null {
  if (!modelId) return null
  const normalized = modelId.replace(/\[1m\]$/i, '')
  return (
    loadProviderRegistry().providers.find(p =>
      p.models.some(m => m.id === normalized),
    ) ?? null
  )
}

/**
 * Persist a /model selection when it names one of the active provider's
 * models, so the choice survives across sessions. No-op otherwise.
 */
export function persistActiveModelSelection(modelId: string | null): void {
  if (!modelId) return
  const registry = loadProviderRegistry()
  const provider = registry.providers.find(
    p => p.id === registry.activeProviderId,
  )
  if (!provider) return
  const normalized = modelId.replace(/\[1m\]$/i, '')
  if (!provider.models.some(model => model.id === normalized)) return
  if (provider.activeModelId === normalized) return
  setActiveModel(provider.id, normalized)
}

// ---------------------------------------------------------------------------
// Migration from the legacy desktop-managed cc-haha provider index
// (fixed main/fable/haiku/sonnet/opus slots) into the v2 model-list schema.
// ---------------------------------------------------------------------------

interface LegacySavedProvider {
  id: string
  presetId?: string
  name: string
  apiKey: string
  authStrategy?: string
  baseUrl: string
  apiFormat?: string
  runtimeKind?: string
  models: Record<string, string | undefined>
  modelContextWindows?: Record<string, number>
  notes?: string
}

function legacyIndexCandidates(): string[] {
  return [
    join(getClaudeConfigHomeDir(), 'cc-haha', 'providers.json'),
    // Original Claude-shared location used before config isolation.
    join(homedir(), '.claude', 'cc-haha', 'providers.json'),
  ]
}

function convertLegacyProvider(legacy: LegacySavedProvider): Provider | null {
  if (!legacy?.id || !legacy?.baseUrl || !legacy?.models) return null
  // OAuth runtime kinds (ChatGPT/Codex, Grok) keep their own dedicated auth
  // flows and are not representable as plain keyed providers.
  if (legacy.runtimeKind && legacy.runtimeKind !== 'anthropic_compatible') {
    return null
  }

  const slotOrder = ['main', 'fable', 'sonnet', 'opus', 'haiku'] as const
  const seen = new Set<string>()
  const models: ProviderModel[] = []
  for (const slot of slotOrder) {
    const id = legacy.models[slot]?.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    models.push({
      id,
      ...(legacy.modelContextWindows?.[id]
        ? { contextWindow: legacy.modelContextWindows[id] }
        : {}),
    })
  }
  if (models.length === 0) return null

  const apiFormat =
    legacy.apiFormat === 'openai_chat' || legacy.apiFormat === 'openai_responses'
      ? legacy.apiFormat
      : 'anthropic'

  const smallCandidate = legacy.models.haiku?.trim()
  return {
    id: legacy.id,
    name: legacy.name || legacy.presetId || legacy.id,
    baseUrl: legacy.baseUrl,
    apiFormat,
    apiKey: legacy.apiKey ?? '',
    authScheme: legacy.authStrategy === 'api_key' ? 'api_key' : 'auth_token',
    models,
    activeModelId: legacy.models.main?.trim() || models[0]!.id,
    ...(smallCandidate ? { smallModelId: smallCandidate } : {}),
    ...(legacy.notes ? { notes: legacy.notes } : {}),
  }
}

function migrateFromLegacy(): ProviderRegistry | null {
  for (const candidate of legacyIndexCandidates()) {
    let parsed: unknown
    try {
      parsed = JSON.parse(fs.readFileSync(candidate, 'utf-8'))
    } catch {
      continue
    }
    const legacy = parsed as {
      activeId?: string | null
      providers?: LegacySavedProvider[]
    }
    if (!Array.isArray(legacy.providers)) continue

    const providers = legacy.providers
      .map(convertLegacyProvider)
      .filter((p): p is Provider => p !== null)
    if (providers.length === 0) continue

    const activeProviderId =
      legacy.activeId && providers.some(p => p.id === legacy.activeId)
        ? legacy.activeId
        : null
    return { version: 2, activeProviderId, providers }
  }
  return null
}
