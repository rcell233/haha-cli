import { expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { enableConfigs } from '../../utils/config.js'
import { queryWithModel } from './claude.js'

function sseEvent(name: string, data: unknown): string {
  return `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`
}

function successfulResponse(model: string): string {
  return [
    sseEvent('message_start', {
      type: 'message_start',
      message: {
        id: 'msg_required_thinking',
        type: 'message',
        role: 'assistant',
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 0 },
      },
    }),
    sseEvent('content_block_start', {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'text', text: '' },
    }),
    sseEvent('content_block_delta', {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text: 'OK' },
    }),
    sseEvent('content_block_stop', { type: 'content_block_stop', index: 0 }),
    sseEvent('message_delta', {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: 1 },
    }),
    sseEvent('message_stop', { type: 'message_stop' }),
  ].join('')
}

const ENV_KEYS = [
  'NODE_ENV',
  'HAHA_CONFIG_DIR',
  'HAHA_USE_BEDROCK',
  'HAHA_USE_VERTEX',
  'HAHA_USE_FOUNDRY',
  'HAHA_BASE_URL',
  'HAHA_AUTH_TOKEN',
  'HAHA_API_KEY',
  'HAHA_MODEL',
  'HAHA_DEFAULT_FABLE_MODEL',
  'HAHA_DEFAULT_HAIKU_MODEL',
  'HAHA_DEFAULT_SONNET_MODEL',
  'HAHA_DEFAULT_OPUS_MODEL',
  'HAHA_DEFAULT_FABLE_MODEL_SUPPORTED_CAPABILITIES',
  'HAHA_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES',
  'HAHA_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES',
  'HAHA_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES',
  'HAHA_EFFORT_LEVEL',
  'HAHA_ALWAYS_ENABLE_EFFORT',
  'HAHA_DISABLE_EXPERIMENTAL_BETAS',
] as const

async function captureQueryRequest({
  model,
  capabilities,
  effortValue,
  configureCapabilityOverrides = true,
}: {
  model: string
  capabilities?: string
  effortValue?: 'low'
  configureCapabilityOverrides?: boolean
}): Promise<{
  content: unknown
  requests: Array<Record<string, unknown>>
}> {
  const requests: Array<Record<string, unknown>> = []
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      requests.push(await request.json() as Record<string, unknown>)
      return new Response(successfulResponse(model), {
        headers: { 'content-type': 'text/event-stream' },
      })
    },
  })
  const configDir = await mkdtemp(join(tmpdir(), 'cc-haha-required-thinking-'))
  const originalEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]))
  const globals = globalThis as typeof globalThis & { MACRO?: { BUILD_TIME: string } }
  const originalMacro = globals.MACRO

  try {
    globals.MACRO = { BUILD_TIME: '' }
    process.env.NODE_ENV = 'production'
    process.env.HAHA_CONFIG_DIR = configDir
    delete process.env.HAHA_USE_BEDROCK
    delete process.env.HAHA_USE_VERTEX
    delete process.env.HAHA_USE_FOUNDRY
    delete process.env.HAHA_EFFORT_LEVEL
    delete process.env.HAHA_ALWAYS_ENABLE_EFFORT
    delete process.env.HAHA_DISABLE_EXPERIMENTAL_BETAS
    process.env.HAHA_BASE_URL = `http://127.0.0.1:${server.port}`
    delete process.env.HAHA_AUTH_TOKEN
    process.env.HAHA_API_KEY = 'loopback-test-key'
    process.env.HAHA_MODEL = model
    delete process.env.HAHA_DEFAULT_FABLE_MODEL
    delete process.env.HAHA_DEFAULT_HAIKU_MODEL
    delete process.env.HAHA_DEFAULT_SONNET_MODEL
    delete process.env.HAHA_DEFAULT_OPUS_MODEL
    delete process.env.HAHA_DEFAULT_FABLE_MODEL_SUPPORTED_CAPABILITIES
    delete process.env.HAHA_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES
    delete process.env.HAHA_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES
    delete process.env.HAHA_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES
    if (configureCapabilityOverrides && capabilities !== undefined) {
      process.env.HAHA_DEFAULT_SONNET_MODEL = model
      process.env.HAHA_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES =
        capabilities
    }
    enableConfigs()

    const result = await queryWithModel({
      userPrompt: 'Reply exactly OK',
      signal: new AbortController().signal,
      options: {
        model,
        querySource: 'insights',
        agents: [],
        isNonInteractiveSession: true,
        hasAppendSystemPrompt: false,
        mcpTools: [],
        effortValue,
      },
    })

    return { content: result.message.content, requests }
  } finally {
    for (const key of ENV_KEYS) {
      const value = originalEnv[key]
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    if (originalMacro === undefined) delete globals.MACRO
    else globals.MACRO = originalMacro
    server.stop(true)
    await rm(configDir, { recursive: true, force: true })
  }
}

test('keeps required-thinking models enabled when the caller requests disabled thinking', async () => {
  const { content, requests } = await captureQueryRequest({
    model: 'k3',
    capabilities: 'thinking,required_thinking,effort,max_effort',
  })

  expect(content).toEqual([{ type: 'text', text: 'OK' }])
  expect(requests).toHaveLength(1)
  expect(requests[0]?.model).toBe('k3')
  expect(requests[0]?.thinking).toMatchObject({ type: 'enabled' })
}, 10_000)

test('keeps request effort when thinking is explicitly disabled', async () => {
  const { requests } = await captureQueryRequest({
    model: 'effort-model',
    capabilities: 'thinking,effort,max_effort',
    effortValue: 'low',
  })

  expect(requests).toHaveLength(1)
  expect(requests[0]?.thinking).toEqual({ type: 'disabled' })
  expect(requests[0]?.output_config).toEqual({ effort: 'low' })
}, 10_000)

test('normalizes a disabled parent thinking mode to adaptive for Fable', async () => {
  const { requests } = await captureQueryRequest({
    model: 'claude-fable-5',
    configureCapabilityOverrides: false,
  })

  expect(requests).toHaveLength(1)
  expect(requests[0]?.thinking).toEqual({ type: 'adaptive' })
  expect(requests[0]?.thinking).not.toEqual({ type: 'disabled' })
}, 10_000)
