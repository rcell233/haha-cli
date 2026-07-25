import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import * as fs from 'fs/promises'
import * as os from 'os'
import * as path from 'path'

import { PROVIDER_MANAGED_ENV_KEYS } from '../services/providerRegistry/runtimeEnv.js'
import { clearProviderRegistryCache } from '../services/providerRegistry/store.js'
import { applySafeConfigEnvironmentVariables } from './managedEnv.js'

let tmpDir: string
const originalEnv: Record<string, string | undefined> = {
  HAHA_CONFIG_DIR: process.env.HAHA_CONFIG_DIR,
  HAHA_PROVIDER_MANAGED_BY_HOST: process.env.HAHA_PROVIDER_MANAGED_BY_HOST,
  HAHA_LOCAL_ACCESS_TOKEN: process.env.HAHA_LOCAL_ACCESS_TOKEN,
}
for (const key of PROVIDER_MANAGED_ENV_KEYS) {
  originalEnv[key] = process.env[key]
}

function restoreEnv(key: string): void {
  const value = originalEnv[key]
  if (value === undefined) {
    delete process.env[key]
  } else {
    process.env[key] = value
  }
}

async function writeJson(filePath: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await fs.writeFile(filePath, JSON.stringify(value, null, 2), 'utf-8')
}

describe('managedEnv', () => {
  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'managed-env-'))
    process.env.HAHA_CONFIG_DIR = tmpDir
    delete process.env.HAHA_PROVIDER_MANAGED_BY_HOST
    delete process.env.HAHA_LOCAL_ACCESS_TOKEN
    for (const key of PROVIDER_MANAGED_ENV_KEYS) {
      delete process.env[key]
    }
    clearProviderRegistryCache()
  })

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true })
    restoreEnv('HAHA_CONFIG_DIR')
    restoreEnv('HAHA_PROVIDER_MANAGED_BY_HOST')
    restoreEnv('HAHA_LOCAL_ACCESS_TOKEN')
    for (const key of PROVIDER_MANAGED_ENV_KEYS) {
      restoreEnv(key)
    }
    clearProviderRegistryCache()
  })

  test('routes OpenAI-compatible providers directly with in-process conversion', async () => {
    await writeJson(path.join(tmpDir, 'cc-haha', 'providers.json'), {
      activeId: 'agnes-provider',
      providers: [
        {
          id: 'agnes-provider',
          presetId: 'custom',
          name: 'Agnes',
          apiKey: 'sk-agnes',
          authStrategy: 'api_key',
          baseUrl: 'https://apihub.agnes-ai.com',
          apiFormat: 'openai_chat',
          models: {
            main: 'agnes-2.0-flash',
            haiku: 'agnes-2.0-flash',
            sonnet: 'agnes-2.0-flash',
            opus: 'agnes-2.0-flash',
          },
        },
      ],
    })

    applySafeConfigEnvironmentVariables()

    // No local proxy: the base URL points straight at the provider, and the
    // API-format marker routes /v1/messages through the in-process converter.
    expect(process.env.HAHA_BASE_URL).toBe('https://apihub.agnes-ai.com')
    expect(process.env.HAHA_PROVIDER_API_FORMAT).toBe('openai_chat')
    expect(process.env.HAHA_API_KEY).toBe('sk-agnes')
    expect(process.env.HAHA_MODEL).toBe('agnes-2.0-flash')

    // The legacy desktop index is migrated into the v2 registry on first load.
    const migrated = JSON.parse(
      await fs.readFile(path.join(tmpDir, 'providers.json'), 'utf-8'),
    )
    expect(migrated.version).toBe(2)
    expect(migrated.activeProviderId).toBe('agnes-provider')
    expect(migrated.providers[0].models).toEqual([{ id: 'agnes-2.0-flash' }])
  })

  test('does not let settings replace host-owned provider routing credentials', async () => {
    await writeJson(path.join(tmpDir, 'cc-haha', 'settings.json'), {
      env: {
        HAHA_PROVIDER_MANAGED_BY_HOST: '0',
        HAHA_LOCAL_ACCESS_TOKEN: 'stale-settings-token',
      },
    })
    process.env.HAHA_PROVIDER_MANAGED_BY_HOST = '1'
    process.env.HAHA_LOCAL_ACCESS_TOKEN = 'desktop-local-secret'

    applySafeConfigEnvironmentVariables()

    expect(process.env.HAHA_PROVIDER_MANAGED_BY_HOST).toBe('1')
    expect(process.env.HAHA_LOCAL_ACCESS_TOKEN).toBe('desktop-local-secret')
  })
})
