import { afterEach, describe, expect, test } from 'bun:test'
import { createBashShellProvider } from './bashProvider.js'

const ORIGINAL_HAHA_CLI_PATH = process.env.HAHA_CLI_PATH
const ORIGINAL_HAHA_APP_ROOT = process.env.HAHA_APP_ROOT

afterEach(() => {
  if (ORIGINAL_HAHA_CLI_PATH === undefined) {
    delete process.env.HAHA_CLI_PATH
  } else {
    process.env.HAHA_CLI_PATH = ORIGINAL_HAHA_CLI_PATH
  }

  if (ORIGINAL_HAHA_APP_ROOT === undefined) {
    delete process.env.HAHA_APP_ROOT
  } else {
    process.env.HAHA_APP_ROOT = ORIGINAL_HAHA_APP_ROOT
  }
})

describe('createBashShellProvider', () => {
  test('injects a bundled claude wrapper for desktop sidecars', async () => {
    process.env.HAHA_CLI_PATH = '/tmp/claude-sidecar'
    process.env.HAHA_APP_ROOT = '/tmp/claude-desktop-app'

    const provider = await createBashShellProvider('/bin/bash', {
      skipSnapshot: true,
    })

    const { commandString } = await provider.buildExecCommand(
      'claude plugin install demo@claude-plugins-official --scope user',
      {
        id: 'wrapper-test',
        useSandbox: false,
      },
    )

    expect(commandString).toContain('claude() {')
    expect(commandString).toContain('/tmp/claude-sidecar cli --app-root "$HAHA_APP_ROOT" "$@"')
  })
})
