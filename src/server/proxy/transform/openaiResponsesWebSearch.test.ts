import { describe, expect, test } from 'bun:test'
import { openaiResponsesStreamToAnthropic } from '../streaming/openaiResponsesStreamToAnthropic.js'
import { anthropicToOpenaiChat } from './anthropicToOpenaiChat.js'
import { anthropicToOpenaiResponses } from './anthropicToOpenaiResponses.js'
import { openaiResponsesToAnthropic } from './openaiResponsesToAnthropic.js'
import type { AnthropicRequest, OpenAIResponsesResponse } from './types.js'

function makeRequest(tools: AnthropicRequest['tools']): AnthropicRequest {
  return {
    model: 'gpt-5.4',
    messages: [{ role: 'user', content: 'search for bun release notes' }],
    tools,
  }
}

const webSearchTool = {
  type: 'web_search_20250305',
  name: 'web_search',
  allowed_domains: ['example.com'],
  max_uses: 8,
}

describe('Anthropic → OpenAI Responses web search', () => {
  test('maps web_search_20250305 to the hosted web_search tool (Codex format)', () => {
    const result = anthropicToOpenaiResponses(makeRequest([webSearchTool]))
    expect(result.tools).toEqual([
      { type: 'web_search', filters: { allowed_domains: ['example.com'] } },
    ])
  })

  test('requests web_search_call.action.sources when web search is enabled', () => {
    const result = anthropicToOpenaiResponses(makeRequest([webSearchTool]))
    expect(result.include).toEqual(['web_search_call.action.sources'])
  })

  test('does not request sources without a web search tool', () => {
    const result = anthropicToOpenaiResponses(
      makeRequest([{ name: 'Read', description: 'x', input_schema: {} }]),
    )
    expect(result.include).toBeUndefined()
  })

  test('omits filters when no allowed_domains are set', () => {
    const result = anthropicToOpenaiResponses(
      makeRequest([{ type: 'web_search_20250305', name: 'web_search' }]),
    )
    expect(result.tools).toEqual([{ type: 'web_search' }])
  })

  test('forces hosted web search via tool_choice type, not function name', () => {
    const result = anthropicToOpenaiResponses({
      ...makeRequest([webSearchTool]),
      tool_choice: { type: 'tool', name: 'web_search' },
    })
    expect(result.tool_choice).toEqual({ type: 'web_search' })
  })

  test('regular tool_choice uses the flat Responses function form', () => {
    const result = anthropicToOpenaiResponses({
      ...makeRequest([]),
      tool_choice: { type: 'tool', name: 'Read' },
    })
    expect(result.tool_choice).toEqual({ type: 'function', name: 'Read' })
  })
})

describe('Anthropic → OpenAI Chat web search', () => {
  test('drops the server-side web search tool', () => {
    const result = anthropicToOpenaiChat(
      makeRequest([
        webSearchTool,
        { name: 'Read', description: 'read a file', input_schema: {} },
      ]),
    )
    expect(result.tools).toEqual([
      {
        type: 'function',
        function: { name: 'Read', description: 'read a file', parameters: {} },
      },
    ])
  })

  test('tool_choice for web_search falls back to auto', () => {
    const result = anthropicToOpenaiChat({
      ...makeRequest([webSearchTool]),
      tool_choice: { type: 'tool', name: 'web_search' },
    })
    expect(result.tool_choice).toBe('auto')
    expect(result.tools).toBeUndefined()
  })
})

describe('OpenAI Responses → Anthropic web search', () => {
  const response = {
    id: 'resp_1',
    object: 'response',
    created_at: 1,
    model: 'gpt-5.4',
    status: 'completed',
    output: [
      {
        type: 'web_search_call',
        id: 'ws_1',
        status: 'completed',
        action: {
          type: 'search',
          query: 'bun release notes',
          sources: [
            { type: 'url', url: 'https://bun.sh/blog' },
            { type: 'url', url: 'https://bun.sh/blog' },
            { type: 'url', url: 'https://bun.sh/docs', title: 'Bun docs' },
          ],
        },
      },
      {
        type: 'message',
        role: 'assistant',
        content: [
          {
            type: 'output_text',
            text: 'Bun 1.3 is out.',
            annotations: [
              {
                type: 'url_citation',
                url: 'https://bun.sh/blog',
                title: 'Bun blog',
                start_index: 0,
                end_index: 10,
              },
            ],
          },
        ],
      },
    ],
  } as unknown as OpenAIResponsesResponse

  test('web_search_call becomes server_tool_use followed by web_search_tool_result', () => {
    const result = openaiResponsesToAnthropic(response, 'gpt-5.4')
    expect(result.content).toEqual([
      {
        type: 'server_tool_use',
        id: 'ws_1',
        name: 'web_search',
        input: { query: 'bun release notes' },
      },
      {
        type: 'web_search_tool_result',
        tool_use_id: 'ws_1',
        content: [
          {
            type: 'web_search_result',
            title: 'https://bun.sh/blog',
            url: 'https://bun.sh/blog',
            encrypted_content: '',
          },
          {
            type: 'web_search_result',
            title: 'Bun docs',
            url: 'https://bun.sh/docs',
            encrypted_content: '',
          },
        ],
      },
      { type: 'text', text: 'Bun 1.3 is out.' },
    ])
  })
})

describe('OpenAI Responses stream → Anthropic stream web search', () => {
  function sse(events: Array<Record<string, unknown>>): ReadableStream<Uint8Array> {
    const encoder = new TextEncoder()
    const payload = events
      .map((e) => `event: ${e.type as string}\ndata: ${JSON.stringify(e)}\n\n`)
      .join('')
    return new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(payload))
        controller.close()
      },
    })
  }

  async function collect(stream: ReadableStream<Uint8Array>): Promise<string> {
    const reader = stream.getReader()
    const decoder = new TextDecoder()
    let out = ''
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      out += decoder.decode(value)
    }
    return out
  }

  test('web_search_call produces server_tool_use and a synthetic tool result', async () => {
    const output = await collect(
      openaiResponsesStreamToAnthropic(
        sse([
          { type: 'response.created', response: { model: 'gpt-5.4' } },
          {
            type: 'response.output_item.added',
            item: { type: 'web_search_call', id: 'ws_1', status: 'in_progress' },
          },
          {
            type: 'response.output_item.done',
            item: {
              type: 'web_search_call',
              id: 'ws_1',
              status: 'completed',
              action: {
                type: 'search',
                queries: ['bun release notes'],
                sources: [
                  { type: 'url', url: 'https://bun.sh/releases', title: 'Bun releases' },
                ],
              },
            },
          },
          {
            type: 'response.content_part.added',
            output_index: 1,
            content_index: 0,
            part: { type: 'output_text', text: '' },
          },
          {
            type: 'response.output_text.delta',
            output_index: 1,
            content_index: 0,
            delta: 'Bun 1.3 is out.',
          },
          {
            type: 'response.output_text.annotation.added',
            output_index: 1,
            content_index: 0,
            annotation: {
              type: 'url_citation',
              url: 'https://bun.sh/blog',
              title: 'Bun blog',
            },
          },
          {
            type: 'response.output_text.done',
            output_index: 1,
            content_index: 0,
            text: 'Bun 1.3 is out.',
          },
          {
            type: 'response.completed',
            response: { status: 'completed' },
          },
        ]),
        'gpt-5.4',
      ),
    )

    const events = output
      .split('\n\n')
      .filter(Boolean)
      .map((chunk) => {
        const dataLine = chunk.split('\n').find((l) => l.startsWith('data: '))
        return JSON.parse(dataLine!.slice(6)) as Record<string, unknown>
      })

    const starts = events.filter((e) => e.type === 'content_block_start')
    expect(starts.map((e) => (e.content_block as { type: string }).type)).toEqual([
      'server_tool_use',
      'text',
      'web_search_tool_result',
    ])

    const serverToolUse = starts[0].content_block as {
      type: string
      id: string
      name: string
    }
    expect(serverToolUse).toMatchObject({
      type: 'server_tool_use',
      id: 'ws_1',
      name: 'web_search',
    })

    const toolResult = starts[2].content_block as {
      type: string
      tool_use_id: string
      content: Array<{ title: string; url: string }>
    }
    expect(toolResult.tool_use_id).toBe('ws_1')
    // action.sources first, then url_citation annotations merged in (deduped).
    expect(toolResult.content).toEqual([
      { type: 'web_search_result', title: 'Bun releases', url: 'https://bun.sh/releases', encrypted_content: '' },
      { type: 'web_search_result', title: 'Bun blog', url: 'https://bun.sh/blog', encrypted_content: '' },
    ])

    const deltas = events.filter((e) => e.type === 'content_block_delta')
    const inputDelta = deltas.find(
      (e) => (e.delta as { type: string }).type === 'input_json_delta',
    )
    expect(
      JSON.parse(
        (inputDelta!.delta as { partial_json: string }).partial_json,
      ),
    ).toEqual({ query: 'bun release notes' })
  })
})
