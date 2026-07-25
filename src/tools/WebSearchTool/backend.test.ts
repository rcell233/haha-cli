import { afterEach, describe, expect, test } from 'bun:test'
import { PROVIDER_API_FORMAT_ENV_KEY } from '../../services/providerRegistry/runtimeEnv.js'
import {
  isLikelyClaudeModel,
  isWebSearchEnabledForModel,
  resolveWebSearchProvider,
  shouldFallbackFromNativeError,
} from './backend.js'

const savedApiFormat = process.env[PROVIDER_API_FORMAT_ENV_KEY]

afterEach(() => {
  if (savedApiFormat === undefined) {
    delete process.env[PROVIDER_API_FORMAT_ENV_KEY]
  } else {
    process.env[PROVIDER_API_FORMAT_ENV_KEY] = savedApiFormat
  }
})

describe('WebSearch backend resolver', () => {
  test('detects Claude models by model name instead of provider URL', () => {
    expect(isLikelyClaudeModel('claude-sonnet-4-5')).toBe(true)
    expect(isLikelyClaudeModel('anthropic/claude-3-7-sonnet')).toBe(true)
    expect(isLikelyClaudeModel('anthropic.claude-opus-4-1')).toBe(true)
    expect(isLikelyClaudeModel('MiniMax-M2.7-highspeed')).toBe(false)
  })

  test('auto mode prefers native Anthropic web search for Claude model names', () => {
    expect(
      resolveWebSearchProvider('anthropic/claude-3-7-sonnet', {
        mode: 'auto',
        tavilyApiKey: 'tvly-key',
        braveApiKey: 'brave-key',
      }).provider,
    ).toBe('anthropic')
  })

  test('auto mode keeps WebSearch available for non-Claude models with fallback keys', () => {
    expect(
      resolveWebSearchProvider('gpt-5.4', {
        mode: 'auto',
        tavilyApiKey: 'tvly-key',
        braveApiKey: 'brave-key',
      }).provider,
    ).toBe('tavily')

    expect(
      resolveWebSearchProvider('gpt-5.4', {
        mode: 'auto',
        braveApiKey: 'brave-key',
      }).provider,
    ).toBe('brave')
  })

  test('explicit provider modes require their API key', () => {
    expect(resolveWebSearchProvider('gpt-5.4', { mode: 'tavily' }).provider).toBe(
      'disabled',
    )
    expect(
      resolveWebSearchProvider('gpt-5.4', {
        mode: 'brave',
        braveApiKey: 'brave-key',
      }).provider,
    ).toBe('brave')
  })

  test('isEnabled reflects native Claude or external fallback availability', () => {
    expect(isWebSearchEnabledForModel('claude-sonnet-4-5', { mode: 'auto' })).toBe(
      true,
    )
    expect(
      isWebSearchEnabledForModel('qwen3-coder', {
        mode: 'auto',
        tavilyApiKey: 'tvly-key',
      }),
    ).toBe(true)
    expect(isWebSearchEnabledForModel('qwen3-coder', { mode: 'auto' })).toBe(
      false,
    )
  })

  test('falls back on native tool schema/provider mismatch errors', () => {
    expect(
      shouldFallbackFromNativeError(
        new Error('422 Extra inputs are not permitted: web_search_20250305'),
      ),
    ).toBe(true)
    expect(shouldFallbackFromNativeError(new Error('network timeout'))).toBe(
      false,
    )
  })

  test('openai_responses providers get native web search without fallback keys', () => {
    process.env[PROVIDER_API_FORMAT_ENV_KEY] = 'openai_responses'
    expect(
      resolveWebSearchProvider('gpt-5.4', { mode: 'auto' }).provider,
    ).toBe('anthropic')
    expect(isWebSearchEnabledForModel('gpt-5.4', { mode: 'auto' })).toBe(true)
    // Explicit external provider modes still win over native.
    expect(
      resolveWebSearchProvider('gpt-5.4', {
        mode: 'tavily',
        tavilyApiKey: 'tvly-key',
      }).provider,
    ).toBe('tavily')
  })

  test('openai_chat providers do not get native web search', () => {
    process.env[PROVIDER_API_FORMAT_ENV_KEY] = 'openai_chat'
    expect(
      resolveWebSearchProvider('gpt-5.4', { mode: 'auto' }).provider,
    ).toBe('disabled')
    expect(
      resolveWebSearchProvider('gpt-5.4', {
        mode: 'auto',
        braveApiKey: 'brave-key',
      }).provider,
    ).toBe('brave')
  })
})
