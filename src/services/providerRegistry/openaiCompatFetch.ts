import { randomUUID } from 'node:crypto'
import type { ClientOptions } from '@anthropic-ai/sdk'
import { resolvePromptCacheKey } from '../../server/proxy/promptCacheKey.js'
import { openaiChatStreamToAnthropic } from '../../server/proxy/streaming/openaiChatStreamToAnthropic.js'
import { openaiResponsesStreamToAnthropic } from '../../server/proxy/streaming/openaiResponsesStreamToAnthropic.js'
import { openaiResponsesStreamToAnthropicResponse } from '../../server/proxy/streaming/openaiResponsesStreamToAnthropicResponse.js'
import { anthropicToOpenaiChat } from '../../server/proxy/transform/anthropicToOpenaiChat.js'
import { anthropicToOpenaiResponses } from '../../server/proxy/transform/anthropicToOpenaiResponses.js'
import { openaiChatToAnthropic } from '../../server/proxy/transform/openaiChatToAnthropic.js'
import { openaiResponsesToAnthropic } from '../../server/proxy/transform/openaiResponsesToAnthropic.js'
import type { AnthropicRequest } from '../../server/proxy/transform/types.js'
import { logForDebugging } from '../../utils/debug.js'
import { normalizeModelStringForAPI } from '../../utils/model/model.js'
import { PROVIDER_API_FORMAT_ENV_KEY } from './runtimeEnv.js'

/**
 * In-process protocol conversion for OpenAI-compatible providers.
 *
 * The CLI core always speaks the Anthropic Messages API. When the active
 * provider is openai_chat / openai_responses, this fetch wrapper intercepts
 * /v1/messages calls at the SDK seam, converts the request, talks to the
 * provider's real endpoint directly, and converts the (streaming) response
 * back — the local proxy server the desktop app used is no longer involved.
 *
 * Config is read from process.env (not the registry file) so spawned
 * subagents and SDK children inherit the routing with zero extra plumbing.
 */

export type OpenAICompatFormat = 'openai_chat' | 'openai_responses'

export function getActiveOpenAICompatFormat(): OpenAICompatFormat | null {
  const format = process.env[PROVIDER_API_FORMAT_ENV_KEY]
  return format === 'openai_chat' || format === 'openai_responses'
    ? format
    : null
}

/**
 * Resolve the upstream endpoint. Respects base URLs that already point at a
 * full endpoint path (e.g. ".../gpt-proxy/api/responses"), otherwise appends
 * the standard OpenAI path.
 */
export function resolveOpenAICompatEndpoint(
  baseUrl: string,
  format: OpenAICompatFormat,
): string {
  const base = baseUrl.replace(/\/+$/, '')
  const suffix =
    format === 'openai_chat' ? '/chat/completions' : '/responses'
  if (base.endsWith(suffix)) return base
  if (base.endsWith('/v1')) return `${base}${suffix}`
  return `${base}/v1${suffix}`
}

function shouldUseDeepSeekReasoningCompat(baseUrl: string): boolean {
  return (
    /(^|[./-])deepseek([./-]|$)/i.test(baseUrl) ||
    /(^|[./-])opencode\.ai([:/]|$)/i.test(baseUrl)
  )
}

function isEventStreamResponse(response: Response): boolean {
  return (response.headers.get('Content-Type') ?? '')
    .toLowerCase()
    .includes('text/event-stream')
}

async function readAnthropicBody(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<AnthropicRequest> {
  const directBody = init?.body
  if (typeof directBody === 'string') {
    return JSON.parse(directBody) as AnthropicRequest
  }
  if (directBody instanceof Uint8Array || directBody instanceof ArrayBuffer) {
    return JSON.parse(
      Buffer.from(directBody).toString('utf8'),
    ) as AnthropicRequest
  }
  if (input instanceof Request) {
    return (await input.clone().json()) as AnthropicRequest
  }
  throw new Error(
    'Unable to read Anthropic request body for OpenAI-compat transformation',
  )
}

function upstreamErrorResponse(status: number, message: string): Response {
  return Response.json(
    { type: 'error', error: { type: 'api_error', message } },
    { status },
  )
}

let processStickyKey: string | null = null

/**
 * Some Codex-style routers refuse Responses requests without a
 * `prompt_cache_key` sticky-routing key. When the request carries no
 * session identity, fall back to a key that is stable for this process so
 * cache affinity still holds within a session.
 */
function fallbackPromptCacheKey(): string {
  processStickyKey ??= randomUUID()
  return processStickyKey
}

function readHeader(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  name: string,
): string | null {
  if (init?.headers) {
    const value = new Headers(init.headers as HeadersInit).get(name)
    if (value) return value
  }
  return input instanceof Request ? input.headers.get(name) : null
}

export function buildOpenAICompatFetch(
  fetchOverride: ClientOptions['fetch'],
  source: string | undefined,
): ClientOptions['fetch'] {
  const inner = fetchOverride ?? globalThis.fetch

  return async (input, init) => {
    const url =
      input instanceof Request ? new URL(input.url) : new URL(String(input))
    const format = getActiveOpenAICompatFormat()

    if (!format || !url.pathname.endsWith('/v1/messages')) {
      return inner(input, init)
    }

    const baseUrl = process.env.HAHA_BASE_URL
    if (!baseUrl) {
      return upstreamErrorResponse(
        500,
        'OpenAI-compatible provider is active but HAHA_BASE_URL is not set',
      )
    }
    const apiKey =
      process.env.HAHA_AUTH_TOKEN || process.env.HAHA_API_KEY || ''

    const originalBody = await readAnthropicBody(input, init)
    const body: AnthropicRequest = {
      ...originalBody,
      model: normalizeModelStringForAPI(originalBody.model),
    }
    const isStream = body.stream === true
    const endpoint = resolveOpenAICompatEndpoint(baseUrl, format)

    const promptCacheKey =
      resolvePromptCacheKey(
        body,
        readHeader(input, init, 'x-claude-code-session-id'),
      ) ?? fallbackPromptCacheKey()

    const transformed =
      format === 'openai_chat'
        ? anthropicToOpenaiChat(body, {
            roundTripReasoningContent: shouldUseDeepSeekReasoningCompat(baseUrl),
            passThinkingToggle: shouldUseDeepSeekReasoningCompat(baseUrl),
            imageContentMode: shouldUseDeepSeekReasoningCompat(baseUrl)
              ? 'text_only'
              : 'vision',
          })
        : anthropicToOpenaiResponses(body, { cacheKey: promptCacheKey })

    const headers = new Headers()
    headers.set('Content-Type', 'application/json')
    if (apiKey) headers.set('Authorization', `Bearer ${apiKey}`)

    logForDebugging(
      `[API REQUEST] ${url.pathname} in-process ${format} -> ${endpoint} model=${body.model} source=${source ?? 'unknown'}`,
    )

    const upstream = await inner(endpoint, {
      ...init,
      method: 'POST',
      headers,
      body: JSON.stringify(transformed),
      signal: init?.signal,
    })

    if (!upstream.ok) {
      const errText = await upstream.text().catch(() => '')
      return upstreamErrorResponse(
        upstream.status,
        `Upstream returned HTTP ${upstream.status}: ${errText.slice(0, 500)}`,
      )
    }

    if (isStream) {
      if (!upstream.body) {
        return upstreamErrorResponse(502, 'Upstream returned no body for stream')
      }
      // Some routers report errors as HTTP 200 with a JSON body instead of an
      // event stream; surface those instead of feeding JSON to the SSE parser.
      if (!isEventStreamResponse(upstream)) {
        const errText = await upstream.text().catch(() => '')
        return upstreamErrorResponse(
          502,
          `Upstream returned a non-stream response: ${errText.slice(0, 500)}`,
        )
      }
      const stream =
        format === 'openai_chat'
          ? openaiChatStreamToAnthropic(upstream.body, body.model)
          : openaiResponsesStreamToAnthropic(upstream.body, body.model)
      return new Response(stream, {
        status: 200,
        headers: {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        },
      })
    }

    // Non-streaming request. Some Responses-API providers still reply with an
    // event stream; collapse it to a single Anthropic response body.
    if (
      format === 'openai_responses' &&
      upstream.body &&
      isEventStreamResponse(upstream)
    ) {
      const responseBody = await openaiResponsesStreamToAnthropicResponse(
        upstream.body,
        body.model,
      )
      return Response.json(responseBody)
    }

    const responseBody = (await upstream.json()) as Record<string, unknown>
    if (
      responseBody &&
      (responseBody.type === 'error' ||
        typeof responseBody.code_msg === 'string')
    ) {
      return upstreamErrorResponse(
        502,
        `Upstream error: ${JSON.stringify(responseBody).slice(0, 500)}`,
      )
    }
    return Response.json(
      format === 'openai_chat'
        ? openaiChatToAnthropic(responseBody, body.model)
        : openaiResponsesToAnthropic(responseBody, body.model),
    )
  }
}
