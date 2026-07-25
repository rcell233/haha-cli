/**
 * Streaming SSE transformation: OpenAI Responses API → Anthropic Messages
 * Derived from cc-switch (https://github.com/farion1231/cc-switch)
 * Original work by Jason Young, MIT License
 */

import { stringifyOpenAIToolArguments } from '../transform/toolArguments.js'
import { openaiUsageToAnthropic } from '../transform/usage.js'
import type { OpenAICompatibleUsage } from '../transform/types.js'

type PendingSearch = {
  toolUseId: string
  hits: Array<{ title: string; url: string }>
  seenUrls: Set<string>
}

type StreamState = {
  nextContentIndex: number
  indexByKey: Map<string, number>        // content part key → Anthropic index
  toolIndexByItemId: Map<string, number> // tool item ID → Anthropic index
  serverToolIndexByItemId: Map<string, number> // web_search_call item ID → index
  // Search whose citations are still streaming in; flushed as a synthetic
  // web_search_tool_result when the next search starts or the response ends.
  pendingSearch: PendingSearch | null
  // Anthropic indices with an open content_block_start. Some providers skip
  // the `.done` events entirely (text streams as deltas straight into
  // response.completed); an unclosed block makes the SDK drop the content,
  // so anything still open is closed when the response ends.
  openBlocks: Set<number>
  model: string
  messageStarted: boolean
  messageStopped: boolean
}

function formatSse(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
}

/**
 * Transform an OpenAI Responses API SSE stream into an Anthropic Messages SSE stream.
 */
export function openaiResponsesStreamToAnthropic(
  upstream: ReadableStream<Uint8Array>,
  model: string,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  const decoder = new TextDecoder()
  let buffer = ''

  const state: StreamState = {
    nextContentIndex: 0,
    indexByKey: new Map(),
    toolIndexByItemId: new Map(),
    serverToolIndexByItemId: new Map(),
    pendingSearch: null,
    openBlocks: new Set(),
    model,
    messageStarted: false,
    messageStopped: false,
  }

  return new ReadableStream({
    async start(controller) {
      const reader = upstream.getReader()
      let currentEvent = ''

      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break

          buffer += decoder.decode(value, { stream: true })
          const lines = buffer.split('\n')
          buffer = lines.pop() || ''

          for (const line of lines) {
            const trimmed = line.trim()

            if (trimmed.startsWith('event: ')) {
              currentEvent = trimmed.slice(7).trim()
              continue
            }

            if (trimmed.startsWith('data: ')) {
              const jsonStr = trimmed.slice(6)
              if (jsonStr === '[DONE]') {
                if (!state.messageStopped) {
                  state.messageStopped = true
                  if (!state.messageStarted) {
                    emitMessageStart(state, controller, encoder, model)
                  }
                  closeOpenBlocks(state, controller, encoder)
                  controller.enqueue(encoder.encode(formatSse('message_stop', { type: 'message_stop' })))
                }
                continue
              }

              let data: Record<string, unknown>
              try {
                data = JSON.parse(jsonStr)
              } catch {
                continue
              }

              // Some Codex-style routers emit data-only SSE with the event name
              // inside the payload instead of on `event:` lines.
              const eventName =
                currentEvent ||
                (typeof data.type === 'string' ? data.type : '')
              processEvent(eventName, data, state, controller, encoder)
              currentEvent = ''
              continue
            }

            if (trimmed === '') {
              currentEvent = ''
            }
          }
        }
      } catch (err) {
        controller.error(err)
        return // don't call close() after error()
      }
      // Upstream ended without response.completed / [DONE]: still hand back a
      // well-formed message rather than a truncated one the SDK would discard.
      if (!state.messageStopped) {
        state.messageStopped = true
        if (!state.messageStarted) emitMessageStart(state, controller, encoder, model)
        flushPendingSearch(state, controller, encoder)
        closeOpenBlocks(state, controller, encoder)
        controller.enqueue(encoder.encode(formatSse('message_stop', { type: 'message_stop' })))
      }
      controller.close()
    },
  })
}

function emitBlockStart(
  state: StreamState,
  controller: ReadableStreamDefaultController,
  encoder: TextEncoder,
  index: number,
  contentBlock: unknown,
): void {
  state.openBlocks.add(index)
  controller.enqueue(encoder.encode(formatSse('content_block_start', {
    type: 'content_block_start',
    index,
    content_block: contentBlock,
  })))
}

/** No-op when the block is already closed, so duplicate `.done` events are safe. */
function emitBlockStop(
  state: StreamState,
  controller: ReadableStreamDefaultController,
  encoder: TextEncoder,
  index: number,
): void {
  if (!state.openBlocks.delete(index)) return
  controller.enqueue(encoder.encode(formatSse('content_block_stop', {
    type: 'content_block_stop',
    index,
  })))
}

function closeOpenBlocks(
  state: StreamState,
  controller: ReadableStreamDefaultController,
  encoder: TextEncoder,
): void {
  for (const index of [...state.openBlocks].sort((a, b) => a - b)) {
    emitBlockStop(state, controller, encoder, index)
  }
}

function flushPendingSearch(
  state: StreamState,
  controller: ReadableStreamDefaultController,
  encoder: TextEncoder,
): void {
  const search = state.pendingSearch
  if (!search) return
  state.pendingSearch = null

  const index = state.nextContentIndex++
  emitBlockStart(state, controller, encoder, index, {
    type: 'web_search_tool_result',
    tool_use_id: search.toolUseId,
    content: search.hits.map(hit => ({
      type: 'web_search_result',
      title: hit.title,
      url: hit.url,
      encrypted_content: '',
    })),
  })
  emitBlockStop(state, controller, encoder, index)
}

function emitMessageStart(
  state: StreamState,
  controller: ReadableStreamDefaultController,
  encoder: TextEncoder,
  model: string,
): void {
  state.messageStarted = true
  controller.enqueue(encoder.encode(formatSse('message_start', {
    type: 'message_start',
    message: {
      id: `msg_${Date.now()}`,
      type: 'message',
      role: 'assistant',
      content: [],
      model,
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 0, output_tokens: 0 },
    },
  })))
}

function processEvent(
  event: string,
  data: Record<string, unknown>,
  state: StreamState,
  controller: ReadableStreamDefaultController,
  encoder: TextEncoder,
): void {
  switch (event) {
    case 'response.created': {
      const response = (data.response ?? data) as Record<string, unknown>
      state.model = (response.model as string) || state.model
      emitMessageStart(state, controller, encoder, state.model)
      break
    }

    // Routers may report failures as an in-stream error event on HTTP 200.
    // Forward as an Anthropic error event so the SDK raises instead of the
    // caller seeing an empty message.
    case 'error':
    case 'response.failed': {
      const err =
        (data.error as Record<string, unknown> | undefined) ??
        ((data.response as Record<string, unknown> | undefined)?.error as
          | Record<string, unknown>
          | undefined)
      const message =
        typeof err?.message === 'string'
          ? err.message
          : JSON.stringify(err ?? data).slice(0, 500)
      controller.enqueue(encoder.encode(formatSse('error', {
        type: 'error',
        error: { type: 'api_error', message },
      })))
      break
    }

    case 'response.output_item.added': {
      if (!state.messageStarted) emitMessageStart(state, controller, encoder, state.model)
      const item = data.item as Record<string, unknown> | undefined
      if (!item) break

      if (item.type === 'function_call') {
        const index = state.nextContentIndex++
        const callId = (item.call_id as string) || (item.id as string) || ''
        const name = (item.name as string) || ''
        state.toolIndexByItemId.set(item.id as string || callId, index)

        emitBlockStart(state, controller, encoder, index, {
          type: 'tool_use',
          id: callId,
          name,
          input: {},
        })
      }

      if (item.type === 'web_search_call') {
        flushPendingSearch(state, controller, encoder)
        const index = state.nextContentIndex++
        const itemId = (item.id as string) || `ws_${index}`
        state.serverToolIndexByItemId.set(itemId, index)

        emitBlockStart(state, controller, encoder, index, {
          type: 'server_tool_use',
          id: itemId,
          name: 'web_search',
          input: {},
        })
      }
      break
    }

    case 'response.output_item.done': {
      const item = data.item as Record<string, unknown> | undefined
      if (item?.type !== 'web_search_call') break
      const itemId = (item.id as string) || ''
      const index = state.serverToolIndexByItemId.get(itemId)
      if (index === undefined) break

      const action = item.action as
        | {
            query?: string
            queries?: string[]
            sources?: Array<{ url?: string; title?: string }>
          }
        | undefined
      const query = action?.query ?? action?.queries?.[0] ?? ''
      controller.enqueue(encoder.encode(formatSse('content_block_delta', {
        type: 'content_block_delta',
        index,
        delta: {
          type: 'input_json_delta',
          partial_json: JSON.stringify({ query }),
        },
      })))
      emitBlockStop(state, controller, encoder, index)

      // Result URLs come from action.sources (requires the
      // web_search_call.action.sources include; routers strip url_citation
      // annotations). Any url_citation annotations that DO stream in are
      // merged on top until the next search starts or the response ends.
      const hits: Array<{ title: string; url: string }> = []
      const seenUrls = new Set<string>()
      for (const source of action?.sources ?? []) {
        if (typeof source?.url !== 'string' || seenUrls.has(source.url)) {
          continue
        }
        seenUrls.add(source.url)
        hits.push({ title: source.title || source.url, url: source.url })
      }
      state.pendingSearch = { toolUseId: itemId, hits, seenUrls }
      break
    }

    case 'response.output_text.annotation.added': {
      const annotation = data.annotation as
        | { type?: string; url?: string; title?: string }
        | undefined
      const search = state.pendingSearch
      if (
        !search ||
        annotation?.type !== 'url_citation' ||
        typeof annotation.url !== 'string' ||
        search.seenUrls.has(annotation.url)
      ) {
        break
      }
      search.seenUrls.add(annotation.url)
      search.hits.push({
        title: annotation.title || annotation.url,
        url: annotation.url,
      })
      break
    }

    case 'response.content_part.added': {
      if (!state.messageStarted) emitMessageStart(state, controller, encoder, state.model)
      const part = data.part as Record<string, unknown> | undefined
      if (!part) break

      const contentIndex = (data.content_index as number) ?? 0
      const outputIndex = (data.output_index as number) ?? 0
      const key = `${outputIndex}:${contentIndex}`
      const index = state.nextContentIndex++
      state.indexByKey.set(key, index)

      emitBlockStart(state, controller, encoder, index, { type: 'text', text: '' })
      break
    }

    case 'response.output_text.delta': {
      const contentIndex = (data.content_index as number) ?? 0
      const outputIndex = (data.output_index as number) ?? 0
      const key = `${outputIndex}:${contentIndex}`
      const index = state.indexByKey.get(key)
      if (index === undefined) break

      const delta = (data.delta as string) || ''
      controller.enqueue(encoder.encode(formatSse('content_block_delta', {
        type: 'content_block_delta',
        index,
        delta: { type: 'text_delta', text: delta },
      })))
      break
    }

    case 'response.refusal.delta': {
      const contentIndex = (data.content_index as number) ?? 0
      const outputIndex = (data.output_index as number) ?? 0
      const key = `${outputIndex}:${contentIndex}`
      const index = state.indexByKey.get(key)
      if (index === undefined) break

      const delta = (data.delta as string) || ''
      controller.enqueue(encoder.encode(formatSse('content_block_delta', {
        type: 'content_block_delta',
        index,
        delta: { type: 'text_delta', text: delta },
      })))
      break
    }

    case 'response.function_call_arguments.delta': {
      const itemId = (data.item_id as string) || ''
      const index = state.toolIndexByItemId.get(itemId)
      if (index === undefined) break

      const delta = stringifyOpenAIToolArguments(data.delta)
      controller.enqueue(encoder.encode(formatSse('content_block_delta', {
        type: 'content_block_delta',
        index,
        delta: { type: 'input_json_delta', partial_json: delta },
      })))
      break
    }

    case 'response.output_text.done':
    case 'response.refusal.done': {
      const contentIndex = (data.content_index as number) ?? 0
      const outputIndex = (data.output_index as number) ?? 0
      const key = `${outputIndex}:${contentIndex}`
      const index = state.indexByKey.get(key)
      if (index === undefined) break

      emitBlockStop(state, controller, encoder, index)
      break
    }

    case 'response.function_call_arguments.done': {
      const itemId = (data.item_id as string) || ''
      const index = state.toolIndexByItemId.get(itemId)
      if (index === undefined) break

      emitBlockStop(state, controller, encoder, index)
      break
    }

    case 'response.completed': {
      flushPendingSearch(state, controller, encoder)
      closeOpenBlocks(state, controller, encoder)
      const response = data.response as Record<string, unknown> | undefined
      const status = (response?.status as string) || 'completed'
      const usage = response?.usage as OpenAICompatibleUsage | undefined
      const hasToolUse = state.toolIndexByItemId.size > 0

      const stopReason = status === 'completed'
        ? (hasToolUse ? 'tool_use' : 'end_turn')
        : status === 'incomplete' ? 'max_tokens' : 'end_turn'

      controller.enqueue(encoder.encode(formatSse('message_delta', {
        type: 'message_delta',
        delta: { stop_reason: stopReason, stop_sequence: null },
        usage: openaiUsageToAnthropic(usage),
      })))
      if (!state.messageStopped) {
        state.messageStopped = true
        controller.enqueue(encoder.encode(formatSse('message_stop', { type: 'message_stop' })))
      }
      break
    }
  }
}
