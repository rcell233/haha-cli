import { afterEach, describe, expect, test } from 'bun:test'
import { getChicagoEnabled } from './gates.js'

const ORIGINAL_ENABLED = process.env.HAHA_COMPUTER_USE_ENABLED

afterEach(() => {
  if (ORIGINAL_ENABLED === undefined) {
    delete process.env.HAHA_COMPUTER_USE_ENABLED
  } else {
    process.env.HAHA_COMPUTER_USE_ENABLED = ORIGINAL_ENABLED
  }
})

describe('getChicagoEnabled', () => {
  test('defaults Computer Use on', () => {
    delete process.env.HAHA_COMPUTER_USE_ENABLED
    expect(getChicagoEnabled()).toBe(true)
  })

  test('honors explicit falsy env values', () => {
    process.env.HAHA_COMPUTER_USE_ENABLED = '0'
    expect(getChicagoEnabled()).toBe(false)

    process.env.HAHA_COMPUTER_USE_ENABLED = 'false'
    expect(getChicagoEnabled()).toBe(false)
  })
})
