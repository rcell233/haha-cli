/**
 * Response transformation: OpenAI Responses API → Anthropic Messages
 * Derived from cc-switch (https://github.com/farion1231/cc-switch)
 * Original work by Jason Young, MIT License
 */

import type {
  OpenAIResponsesResponse,
  OpenAIResponsesOutputItem,
  AnthropicResponse,
  AnthropicContentBlock,
  AnthropicWebSearchResult,
} from './types.js'
import { parseOpenAIToolArguments } from './toolArguments.js'
import { openaiUsageToAnthropic } from './usage.js'

/**
 * Convert OpenAI Responses API response to Anthropic Messages response.
 */
export function openaiResponsesToAnthropic(response: OpenAIResponsesResponse, model: string): AnthropicResponse {
  const content: AnthropicContentBlock[] = []
  let hasToolUse = false

  // Search result URLs come from each call's action.sources (requested via
  // the web_search_call.action.sources include). Routers that strip those
  // leave only url_citation annotations on the message text; annotations
  // cannot be attributed to individual searches, so the combined set is
  // attached to the last web_search_call.
  const citationHits = collectSearchHits(response.output || [])
  const lastSearchIndex = (response.output || []).reduce(
    (last, item, i) => (item.type === 'web_search_call' ? i : last),
    -1,
  )

  for (const [i, item] of (response.output || []).entries()) {
    convertOutputItem(item, content)
    if (item.type === 'web_search_call') {
      const sourceHits = collectSourceHits(item)
      const hits =
        sourceHits.length > 0
          ? sourceHits
          : i === lastSearchIndex
            ? citationHits
            : []
      content.push({
        type: 'web_search_tool_result',
        tool_use_id: item.id,
        content: hits,
      })
    }
    if (item.type === 'function_call') hasToolUse = true
  }

  // If no content, add empty text
  if (content.length === 0) {
    content.push({ type: 'text', text: '' })
  }

  return {
    id: response.id || `msg_${Date.now()}`,
    type: 'message',
    role: 'assistant',
    content,
    model: response.model || model,
    stop_reason: mapStatus(response.status, hasToolUse),
    stop_sequence: null,
    usage: openaiUsageToAnthropic(response.usage),
  }
}

function convertOutputItem(item: OpenAIResponsesOutputItem, content: AnthropicContentBlock[]): void {
  switch (item.type) {
    case 'message': {
      for (const part of item.content || []) {
        if (part.type === 'output_text' || part.type === 'text') {
          content.push({ type: 'text', text: part.text || '' })
        } else if (part.type === 'refusal') {
          content.push({ type: 'text', text: part.refusal || '[Refusal]' })
        }
      }
      break
    }
    case 'function_call': {
      content.push({
        type: 'tool_use',
        id: item.call_id,
        name: item.name,
        input: parseOpenAIToolArguments(item.arguments),
      })
      break
    }
    case 'reasoning': {
      if (item.summary) {
        for (const s of item.summary) {
          if (s.text) {
            content.push({
              type: 'thinking',
              thinking: s.text,
            })
          }
        }
      }
      break
    }
    case 'web_search_call': {
      const query = item.action?.query ?? item.action?.queries?.[0] ?? ''
      content.push({
        type: 'server_tool_use',
        id: item.id,
        name: 'web_search',
        input: { query },
      })
      break
    }
  }
}

function collectSourceHits(
  item: Extract<OpenAIResponsesOutputItem, { type: 'web_search_call' }>,
): AnthropicWebSearchResult[] {
  const hits: AnthropicWebSearchResult[] = []
  const seenUrls = new Set<string>()
  for (const source of item.action?.sources ?? []) {
    if (typeof source?.url !== 'string' || seenUrls.has(source.url)) {
      continue
    }
    seenUrls.add(source.url)
    hits.push({
      type: 'web_search_result',
      title: source.title || source.url,
      url: source.url,
      encrypted_content: '',
    })
  }
  return hits
}

function collectSearchHits(
  output: OpenAIResponsesOutputItem[],
): AnthropicWebSearchResult[] {
  const hits: AnthropicWebSearchResult[] = []
  const seenUrls = new Set<string>()
  for (const item of output) {
    if (item.type !== 'message') continue
    for (const part of item.content || []) {
      for (const annotation of part.annotations || []) {
        if (
          annotation.type !== 'url_citation' ||
          typeof annotation.url !== 'string' ||
          seenUrls.has(annotation.url)
        ) {
          continue
        }
        seenUrls.add(annotation.url)
        hits.push({
          type: 'web_search_result',
          title: annotation.title || annotation.url,
          url: annotation.url,
          encrypted_content: '',
        })
      }
    }
  }
  return hits
}

function mapStatus(status: string, hasToolUse: boolean): string {
  switch (status) {
    case 'completed': return hasToolUse ? 'tool_use' : 'end_turn'
    case 'failed': return 'end_turn'
    case 'cancelled': return 'end_turn'
    case 'incomplete': return 'max_tokens'
    default: return 'end_turn'
  }
}
