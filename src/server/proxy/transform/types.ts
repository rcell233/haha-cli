/**
 * OpenAI API type definitions for protocol transformation.
 * Derived from cc-switch (https://github.com/farion1231/cc-switch)
 * Original work by Jason Young, MIT License
 */

// ─── OpenAI Chat Completions ────────────────────────────────

export type OpenAIReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export type OpenAIChatMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content?: string | OpenAIChatContentPart[] | null
  name?: string
  reasoning_content?: string
  tool_calls?: OpenAIToolCall[]
  tool_call_id?: string
}

export type OpenAIChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail?: string } }

export type OpenAIToolCall = {
  id: string
  type: 'function'
  function: {
    name: string
    arguments: unknown
  }
}

export type OpenAITool = {
  type: 'function'
  function: {
    name: string
    description?: string
    parameters?: Record<string, unknown>
  }
}

export type OpenAIChatRequest = {
  model: string
  messages: OpenAIChatMessage[]
  max_tokens?: number
  max_completion_tokens?: number
  temperature?: number
  top_p?: number
  stop?: string | string[]
  stream?: boolean
  stream_options?: { include_usage: boolean }
  tools?: OpenAITool[]
  tool_choice?: unknown
  reasoning_effort?: OpenAIReasoningEffort
  thinking?: { type: string }
}

/**
 * Usage shape accepted from OpenAI-compatible upstreams.
 * Responses API uses input_tokens/input_tokens_details, Chat Completions uses
 * prompt_tokens/prompt_tokens_details, and some compatible servers return
 * Anthropic-style cache fields directly.
 */
export type OpenAICompatibleUsage = {
  input_tokens?: number
  output_tokens?: number
  prompt_tokens?: number
  completion_tokens?: number
  total_tokens?: number
  input_tokens_details?: { cached_tokens?: number }
  prompt_tokens_details?: { cached_tokens?: number }
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
}

export type OpenAIChatResponse = {
  id: string
  object: string
  created: number
  model: string
  choices: Array<{
    index: number
    message: {
      role: string
      content: string | null
      tool_calls?: OpenAIToolCall[]
    }
    finish_reason: string | null
  }>
  usage?: OpenAICompatibleUsage
}

export type OpenAIChatStreamChunk = {
  id: string
  object: string
  created: number
  model: string
  choices: Array<{
    index: number
    delta: {
      role?: string
      content?: string | null
      tool_calls?: Array<{
        index: number
        id?: string
        type?: string
        function?: {
          name?: string
          arguments?: unknown
        }
      }>
    }
    finish_reason: string | null
  }>
  usage?: OpenAIChatResponse['usage']
}

// ─── OpenAI Responses API ───────────────────────────────────

export type OpenAIResponsesInputItem =
  | { type: 'message'; role: 'user' | 'assistant' | 'system'; content: string | OpenAIChatContentPart[] }
  | { type: 'function_call'; call_id: string; name: string; arguments: unknown }
  | { type: 'function_call_output'; call_id: string; output: string }

export type OpenAIResponsesTool =
  | {
      type: 'function'
      name: string
      description?: string
      parameters?: Record<string, unknown>
    }
  | { type: 'web_search'; filters?: { allowed_domains?: string[] } }

export type OpenAIResponsesRequest = {
  model: string
  input: OpenAIResponsesInputItem[]
  instructions?: string
  store?: boolean
  max_output_tokens?: number
  temperature?: number
  top_p?: number
  stream?: boolean
  tools?: OpenAIResponsesTool[]
  tool_choice?: unknown
  reasoning?: { effort?: OpenAIReasoningEffort }
  prompt_cache_key?: string
  include?: string[]
}

export type OpenAIUrlCitation = {
  type: string
  url?: string
  title?: string
  start_index?: number
  end_index?: number
}

export type OpenAIWebSearchAction = {
  type?: string
  query?: string
  queries?: string[]
  sources?: Array<{ url?: string; title?: string }>
}

export type OpenAIResponsesOutputItem =
  | {
      type: 'message'
      role: string
      content: Array<{
        type: string
        text?: string
        refusal?: string
        annotations?: OpenAIUrlCitation[]
      }>
    }
  | { type: 'function_call'; id: string; call_id: string; name: string; arguments: unknown }
  | { type: 'reasoning'; id: string; summary?: Array<{ type: string; text: string }> }
  | { type: 'web_search_call'; id: string; status?: string; action?: OpenAIWebSearchAction }

export type OpenAIResponsesResponse = {
  id: string
  object: string
  created_at: number
  model: string
  status: string
  output: OpenAIResponsesOutputItem[]
  usage?: OpenAICompatibleUsage
}

// ─── Anthropic Types (subset used by transforms) ───────────

export type AnthropicWebSearchResult = {
  type: 'web_search_result'
  title: string
  url: string
  encrypted_content?: string
}

export type AnthropicContentBlock =
  | { type: 'text'; text: string; cache_control?: unknown }
  | { type: 'image'; source: { type: 'base64'; media_type: string; data: string }; cache_control?: unknown }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown>; cache_control?: unknown }
  | { type: 'tool_result'; tool_use_id: string; content: string | AnthropicContentBlock[]; is_error?: boolean; cache_control?: unknown }
  | { type: 'thinking'; thinking: string; signature?: string }
  | { type: 'server_tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'web_search_tool_result'; tool_use_id: string; content: AnthropicWebSearchResult[] }

export type AnthropicMessage = {
  role: 'user' | 'assistant'
  content: string | AnthropicContentBlock[]
}

export type AnthropicRequest = {
  model: string
  system?: string | Array<{ type: 'text'; text: string; cache_control?: unknown }>
  messages: AnthropicMessage[]
  metadata?: { user_id?: string; session_id?: string }
  max_tokens: number
  temperature?: number
  top_p?: number
  stop_sequences?: string[]
  stream?: boolean
  tools?: Array<{
    name: string
    description?: string
    input_schema?: Record<string, unknown>
    cache_control?: unknown
    /** Server tools (e.g. web_search_20250305) carry a type instead of a schema. */
    type?: string
    allowed_domains?: string[]
    blocked_domains?: string[]
    max_uses?: number
  }>
  tool_choice?: unknown
  thinking?: {
    type: string
    budget_tokens?: number
  }
  output_config?: {
    effort?: unknown
    [key: string]: unknown
  }
}

export type AnthropicResponse = {
  id: string
  type: 'message'
  role: 'assistant'
  content: AnthropicContentBlock[]
  model: string
  stop_reason: string | null
  stop_sequence: string | null
  usage: {
    input_tokens: number
    output_tokens: number
    cache_read_input_tokens?: number
    cache_creation_input_tokens?: number
  }
}
