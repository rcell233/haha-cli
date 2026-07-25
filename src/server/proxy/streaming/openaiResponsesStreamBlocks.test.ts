import { describe, expect, test } from 'bun:test'
import { openaiResponsesStreamToAnthropic } from './openaiResponsesStreamToAnthropic.js'

function sse(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
}

function upstreamOf(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
}

async function collectEvents(
  chunks: string[],
): Promise<Array<{ event: string; data: Record<string, unknown> }>> {
  const stream = openaiResponsesStreamToAnthropic(upstreamOf(chunks), 'gpt-5.6-terra')
  const decoder = new TextDecoder()
  let text = ''
  for await (const value of stream as unknown as AsyncIterable<Uint8Array>) {
    text += decoder.decode(value, { stream: true })
  }
  const events: Array<{ event: string; data: Record<string, unknown> }> = []
  for (const block of text.split('\n\n')) {
    const eventLine = block.match(/^event: (.+)$/m)
    const dataLine = block.match(/^data: (.+)$/m)
    if (!eventLine || !dataLine) continue
    events.push({ event: eventLine[1]!, data: JSON.parse(dataLine[1]!) })
  }
  return events
}

/** A block is only usable by the SDK when its start has a matching stop. */
function unclosedBlockIndices(
  events: Array<{ event: string; data: Record<string, unknown> }>,
): number[] {
  const open = new Set<number>()
  for (const { event, data } of events) {
    const index = data.index as number
    if (event === 'content_block_start') open.add(index)
    if (event === 'content_block_stop') open.delete(index)
  }
  return [...open]
}

describe('OpenAI Responses → Anthropic stream: content block lifecycle', () => {
  // Real shape from a Codex-style router: text arrives as deltas and the
  // response completes with no output_text.done / content_part.done /
  // output_item.done for the message.
  const routerChunks = [
    sse('response.created', { type: 'response.created', response: { id: 'resp_1' } }),
    sse('response.output_item.added', {
      type: 'response.output_item.added',
      output_index: 0,
      item: { id: 'rs_1', type: 'reasoning', content: [], encrypted_content: 'x', summary: [] },
    }),
    sse('response.output_item.done', {
      type: 'response.output_item.done',
      output_index: 0,
      item: { id: 'rs_1', type: 'reasoning', content: [], encrypted_content: 'x', summary: [] },
    }),
    sse('response.output_item.added', {
      type: 'response.output_item.added',
      output_index: 1,
      item: { id: 'msg_cpa_final_answer', type: 'message', status: 'in_progress', content: [], role: 'assistant' },
    }),
    sse('response.content_part.added', {
      type: 'response.content_part.added',
      output_index: 1,
      content_index: 0,
      part: { type: 'output_text', text: '' },
    }),
    sse('response.output_text.delta', {
      type: 'response.output_text.delta',
      delta: 'pong\n',
      item_id: 'msg_cpa_final_answer',
      output_index: 1,
      content_index: 0,
    }),
    sse('response.completed', {
      type: 'response.completed',
      response: { id: 'resp_1', status: 'completed', usage: { input_tokens: 5, output_tokens: 2 } },
    }),
  ]

  test('closes the text block when the router omits every .done event', async () => {
    const events = await collectEvents(routerChunks)
    expect(unclosedBlockIndices(events)).toEqual([])
  })

  test('the text still reaches the client, before message_stop', async () => {
    const events = await collectEvents(routerChunks)
    const deltas = events
      .filter(e => e.event === 'content_block_delta')
      .map(e => (e.data.delta as { text?: string }).text)
    expect(deltas).toEqual(['pong\n'])

    const order = events.map(e => e.event)
    expect(order.indexOf('content_block_stop')).toBeLessThan(order.indexOf('message_stop'))
    expect(order.at(-1)).toBe('message_stop')
  })

  test('a well-behaved stream is not double-stopped', async () => {
    const events = await collectEvents([
      ...routerChunks.slice(0, -1),
      sse('response.output_text.done', {
        type: 'response.output_text.done',
        output_index: 1,
        content_index: 0,
        text: 'pong\n',
      }),
      routerChunks.at(-1)!,
    ])
    expect(events.filter(e => e.event === 'content_block_stop')).toHaveLength(1)
    expect(unclosedBlockIndices(events)).toEqual([])
  })

  test('an upstream that ends abruptly still yields a closed message', async () => {
    const events = await collectEvents(routerChunks.slice(0, -1))
    expect(unclosedBlockIndices(events)).toEqual([])
    expect(events.at(-1)?.event).toBe('message_stop')
  })

  test('an unfinished tool call is closed too', async () => {
    const events = await collectEvents([
      sse('response.output_item.added', {
        type: 'response.output_item.added',
        output_index: 0,
        item: { id: 'fc_1', type: 'function_call', call_id: 'call_1', name: 'Read' },
      }),
      sse('response.function_call_arguments.delta', {
        type: 'response.function_call_arguments.delta',
        item_id: 'fc_1',
        delta: '{"file_path":"a.ts"}',
      }),
      sse('response.completed', {
        type: 'response.completed',
        response: { id: 'resp_1', status: 'completed' },
      }),
    ])
    expect(unclosedBlockIndices(events)).toEqual([])
    const stopReason = events.find(e => e.event === 'message_delta')?.data.delta as {
      stop_reason?: string
    }
    expect(stopReason?.stop_reason).toBe('tool_use')
  })
})
