import { randomUUID } from 'node:crypto'
import { anthropicToOpenaiChat } from '../../server/proxy/transform/anthropicToOpenaiChat.js'
import { anthropicToOpenaiResponses } from '../../server/proxy/transform/anthropicToOpenaiResponses.js'
import type { AnthropicRequest } from '../../server/proxy/transform/types.js'
import { resolveOpenAICompatEndpoint } from './openaiCompatFetch.js'
import { type Provider, resolveActiveModel, resolveAuthScheme } from './types.js'

export interface ProviderTestResult {
  ok: boolean
  message: string
}

/**
 * Fire a minimal non-streaming completion at the provider to verify base URL,
 * auth, and model id in one round trip. Uses the same request shapes as the
 * real in-process conversion path.
 */
export async function testProviderConnection(
  provider: Provider,
  modelId?: string,
): Promise<ProviderTestResult> {
  const model = modelId ?? resolveActiveModel(provider)?.id
  if (!model) {
    return { ok: false, message: 'No model configured' }
  }

  const anthropicBody: AnthropicRequest = {
    model,
    max_tokens: 16,
    messages: [{ role: 'user', content: 'Reply with the single word: pong' }],
    stream: false,
  }

  let url: string
  let body: unknown
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }

  if (provider.apiFormat === 'anthropic') {
    url = `${provider.baseUrl.replace(/\/+$/, '')}/v1/messages`
    body = anthropicBody
    if (resolveAuthScheme(provider) === 'api_key') {
      headers['x-api-key'] = provider.apiKey
      headers['anthropic-version'] = '2023-06-01'
    } else {
      headers['Authorization'] = `Bearer ${provider.apiKey}`
      headers['anthropic-version'] = '2023-06-01'
    }
  } else {
    url = resolveOpenAICompatEndpoint(provider.baseUrl, provider.apiFormat)
    body =
      provider.apiFormat === 'openai_chat'
        ? anthropicToOpenaiChat(anthropicBody, {})
        : anthropicToOpenaiResponses(anthropicBody, { cacheKey: randomUUID() })
    if (provider.apiKey) {
      headers['Authorization'] = `Bearer ${provider.apiKey}`
    }
  }

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    })
    const text = await response.text().catch(() => '')
    if (!response.ok) {
      return {
        ok: false,
        message: `HTTP ${response.status}: ${text.slice(0, 200) || response.statusText}`,
      }
    }
    // Some routers report errors as HTTP 200 with an error JSON body.
    const embeddedError = extractEmbeddedError(text)
    if (embeddedError) {
      return { ok: false, message: embeddedError.slice(0, 200) }
    }
    return { ok: true, message: `Connected (HTTP ${response.status}, model ${model})` }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    }
  }
}

function extractEmbeddedError(text: string): string | null {
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>
    if (parsed.type === 'error') {
      const error = parsed.error as { message?: string } | null | undefined
      return error?.message ?? 'Provider returned an error'
    }
    if (typeof parsed.code_msg === 'string' && parsed.code_msg) {
      return parsed.code_msg
    }
    if (parsed.error && typeof parsed.error === 'object') {
      const message = (parsed.error as { message?: string }).message
      if (message) return message
    }
    return null
  } catch {
    // Non-JSON bodies (e.g. SSE replies to non-stream requests) are not errors.
    return null
  }
}

/**
 * Best-effort model discovery via the OpenAI-style GET /v1/models endpoint.
 * Returns null when the endpoint is unavailable so callers can fall back to
 * manual entry.
 */
export async function fetchProviderModels(
  provider: Pick<Provider, 'baseUrl' | 'apiKey' | 'apiFormat'>,
): Promise<string[] | null> {
  const base = provider.baseUrl
    .replace(/\/+$/, '')
    .replace(/\/(responses|chat\/completions|messages)$/, '')
  const url = base.endsWith('/v1') ? `${base}/models` : `${base}/v1/models`
  try {
    const response = await fetch(url, {
      headers: provider.apiKey
        ? { Authorization: `Bearer ${provider.apiKey}` }
        : {},
      signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) return null
    type ModelEntry = { id?: string; slug?: string; model?: string }
    const parsed = (await response.json()) as {
      data?: ModelEntry[]
      // Codex-style routers return { models: [{ slug }] } instead of { data }.
      models?: ModelEntry[]
    }
    const entries = Array.isArray(parsed.data)
      ? parsed.data
      : Array.isArray(parsed.models)
        ? parsed.models
        : null
    if (!entries) return null
    const ids = entries
      .map(entry => entry.id ?? entry.slug ?? entry.model)
      .filter((id): id is string => typeof id === 'string' && id.length > 0)
    return ids.length > 0 ? ids : null
  } catch {
    return null
  }
}
