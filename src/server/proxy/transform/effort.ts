import type { OpenAIReasoningEffort } from './types.js'

export function normalizeOpenAIReasoningEffort(
  effort: unknown,
): OpenAIReasoningEffort | undefined {
  if (
    effort === 'low' ||
    effort === 'medium' ||
    effort === 'high' ||
    effort === 'xhigh' ||
    effort === 'max'
  ) {
    return effort
  }
  return undefined
}
