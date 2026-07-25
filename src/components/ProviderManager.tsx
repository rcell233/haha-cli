import * as React from 'react'
import { useCallback, useMemo, useState } from 'react'
import { Box, Text, useInput } from '../ink.js'
import {
  applyActiveProviderToProcessEnv,
  buildProviderRuntimeEnv,
} from '../services/providerRegistry/runtimeEnv.js'
import {
  deleteProvider,
  loadProviderRegistry,
  newProviderId,
  setActiveModel,
  setActiveProvider,
  upsertProvider,
} from '../services/providerRegistry/store.js'
import {
  fetchProviderModels,
  testProviderConnection,
} from '../services/providerRegistry/testConnection.js'
import {
  type Provider,
  type ProviderApiFormat,
  resolveActiveModel,
  resolveSmallModel,
} from '../services/providerRegistry/types.js'
import { useSetAppState } from '../state/AppState.js'
import type { CommandResultDisplay } from '../commands.js'
import { Select } from './CustomSelect/index.js'
import { Pane } from './design-system/Pane.js'
import TextInput from './TextInput.js'

type DoneFn = (
  result?: string,
  options?: { display?: CommandResultDisplay },
) => void

type ModelTarget = 'active' | 'small'

type View =
  | { kind: 'list' }
  // One flat screen per provider: identity, models and actions all live here.
  | { kind: 'detail'; providerId: string }
  | { kind: 'pickModel'; providerId: string; target: ModelTarget }
  | { kind: 'models'; providerId: string; note?: string }
  | { kind: 'addModels'; providerId: string }
  | { kind: 'confirmDelete'; providerId: string }
  | { kind: 'testing'; providerId: string; message: string | null }
  // Single-page forms — every field at once, no wizard.
  | { kind: 'add' }
  | { kind: 'edit'; providerId: string }

const FORMAT_OPTIONS: Array<{
  label: string
  value: ProviderApiFormat
  description: string
}> = [
  {
    label: 'Anthropic Messages',
    value: 'anthropic',
    description: 'Endpoint natively speaks the Anthropic /v1/messages API',
  },
  {
    label: 'OpenAI Responses',
    value: 'openai_responses',
    description: '/v1/responses — converted in-process (GPT-5.x, o-series, gateways)',
  },
  {
    label: 'OpenAI Chat Completions',
    value: 'openai_chat',
    description: '/v1/chat/completions — converted in-process (most gateways)',
  },
]

function formatLabel(format: ProviderApiFormat): string {
  return FORMAT_OPTIONS.find(option => option.value === format)?.label ?? format
}

/** Next protocol in the list, so the detail row can cycle without a submenu. */
function nextFormat(format: ProviderApiFormat): ProviderApiFormat {
  const index = FORMAT_OPTIONS.findIndex(option => option.value === format)
  return FORMAT_OPTIONS[(index + 1) % FORMAT_OPTIONS.length]!.value
}

/**
 * Best guess at the protocol from the base URL. Applied when the user leaves
 * the URL row without having touched the protocol row — a wrong guess is one
 * arrow key away from fixed, and it sits in plain sight on the same page.
 */
function guessFormat(baseUrl: string): ProviderApiFormat {
  const url = baseUrl.toLowerCase()
  if (url.includes('/responses') || url.includes('codex')) {
    return 'openai_responses'
  }
  if (url.includes('/chat/completions')) return 'openai_chat'
  if (url.includes('anthropic') || url.includes('/v1/messages')) {
    return 'anthropic'
  }
  return 'openai_chat'
}

function parseModelIds(raw: string): string[] {
  return [
    ...new Set(
      raw
        .split(/[,\s]+/)
        .map(part => part.trim())
        .filter(Boolean),
    ),
  ]
}

function mergeModelIds(provider: Provider, ids: string[]): Provider {
  const known = new Set(provider.models.map(model => model.id))
  return {
    ...provider,
    models: [
      ...provider.models,
      ...ids.filter(id => !known.has(id)).map(id => ({ id })),
    ],
  }
}

export function ProviderManager({
  onDone,
  /**
   * Screen to open on. First-run setup starts on the form directly — with an
   * empty registry the list has nothing to show but the add row.
   */
  initialView = 'list',
  /** Line shown above the add form, used to frame first-run setup. */
  intro,
}: {
  onDone: DoneFn
  initialView?: 'list' | 'add'
  intro?: string
}): React.ReactNode {
  const [view, setView] = useState<View>(
    initialView === 'add' ? { kind: 'add' } : { kind: 'list' },
  )
  // Bumped after every mutation so memos re-read the registry.
  const [revision, setRevision] = useState(0)
  // Row the Select is sitting on, so single-key shortcuts know their target.
  const [focused, setFocused] = useState<string | null>(null)
  const setAppState = useSetAppState()

  const registry = useMemo(() => loadProviderRegistry(), [revision])
  const findProvider = useCallback(
    (id: string): Provider | null =>
      registry.providers.find(provider => provider.id === id) ?? null,
    [registry],
  )

  const mutate = useCallback((action: () => void) => {
    action()
    setRevision(value => value + 1)
  }, [])

  const goto = useCallback((next: View) => {
    setFocused(null)
    setView(next)
  }, [])

  const activate = useCallback(
    (provider: Provider) => {
      mutate(() => setActiveProvider(provider.id))
      applyActiveProviderToProcessEnv()
      const env = buildProviderRuntimeEnv(provider)
      const mainModel = env.HAHA_MODEL ?? null
      setAppState(prev => ({
        ...prev,
        mainLoopModel: mainModel,
        mainLoopModelForSession: null,
      }))
      onDone(
        `Switched provider to ${provider.name}` +
          (mainModel ? ` · model ${mainModel}` : ''),
      )
    },
    [mutate, onDone, setAppState],
  )

  const runTest = useCallback(
    (provider: Provider) => {
      goto({ kind: 'testing', providerId: provider.id, message: null })
      void testProviderConnection(provider).then(result =>
        setView({
          kind: 'testing',
          providerId: provider.id,
          message: `${result.ok ? '✓' : '✗'} ${result.message}`,
        }),
      )
    },
    [goto],
  )

  const fetchModels = useCallback(
    (provider: Provider) => {
      goto({ kind: 'models', providerId: provider.id, note: 'Fetching…' })
      void fetchProviderModels(provider).then(ids => {
        if (!ids || ids.length === 0) {
          setView({
            kind: 'models',
            providerId: provider.id,
            note: 'Could not fetch the model list — add ids manually with [a].',
          })
          return
        }
        const before = provider.models.length
        mutate(() => upsertProvider(mergeModelIds(provider, ids)))
        setView({
          kind: 'models',
          providerId: provider.id,
          note: `Fetched ${ids.length} model${ids.length === 1 ? '' : 's'}, added ${
            ids.filter(id => !provider.models.some(m => m.id === id)).length
          } new (was ${before}).`,
        })
      })
    },
    [goto, mutate],
  )

  const cancelToList = useCallback(() => goto({ kind: 'list' }), [goto])

  // Single-key shortcuts. Registered once at the top level (hooks cannot live
  // behind the per-view early returns below) and dispatched on view.kind.
  // Digits belong to Select's index selection, so only letters are used.
  useInput((input, key) => {
    if (key.ctrl || key.meta) return
    const char = input.toLowerCase()

    if (view.kind === 'list') {
      if (char === 'a') {
        goto({ kind: 'add' })
        return
      }
      const provider = focused ? findProvider(focused) : null
      if (!provider) return
      if (char === 'e') goto({ kind: 'detail', providerId: provider.id })
      else if (char === 'm') goto({ kind: 'pickModel', providerId: provider.id, target: 'active' })
      else if (char === 't') runTest(provider)
      else if (char === 'd') goto({ kind: 'confirmDelete', providerId: provider.id })
      return
    }

    if (view.kind === 'models') {
      const provider = findProvider(view.providerId)
      if (!provider) return
      if (char === 'a') {
        goto({ kind: 'addModels', providerId: provider.id })
        return
      }
      if (char === 'f') {
        fetchModels(provider)
        return
      }
      const modelId = focused
      if (!modelId || !provider.models.some(model => model.id === modelId)) return
      if (char === 'd' || char === 'x') {
        mutate(() =>
          upsertProvider({
            ...provider,
            models: provider.models.filter(model => model.id !== modelId),
            ...(provider.activeModelId === modelId ? { activeModelId: undefined } : {}),
            ...(provider.smallModelId === modelId ? { smallModelId: undefined } : {}),
          }),
        )
        setView({ kind: 'models', providerId: provider.id, note: `Removed ${modelId}.` })
      } else if (char === 's') {
        mutate(() => upsertProvider({ ...provider, smallModelId: modelId }))
        if (provider.id === registry.activeProviderId) applyActiveProviderToProcessEnv()
        setView({ kind: 'models', providerId: provider.id, note: `Small/fast model: ${modelId}.` })
      }
    }
  })

  // ------------------------------------------------------------------ list
  if (view.kind === 'list') {
    const options = [
      ...registry.providers.map(provider => {
        const active = provider.id === registry.activeProviderId
        const model = resolveActiveModel(provider)
        return {
          label: `${active ? '● ' : '  '}${provider.name}`,
          value: provider.id,
          description: `${formatLabel(provider.apiFormat)} · ${model?.id ?? 'no model'} · ${provider.models.length} model${provider.models.length === 1 ? '' : 's'} · ${provider.baseUrl}`,
        }
      }),
      { label: '＋ Add provider', value: '__add__', description: 'Configure a new API provider' },
    ]
    return (
      <Pane title="Providers">
        <Box flexDirection="column" gap={1}>
          <Text dimColor>
            {registry.activeProviderId
              ? '● is active. Enter switches to a provider.'
              : 'No active provider yet — press Enter on one to activate it.'}
          </Text>
          <Select
            options={options}
            onFocus={setFocused}
            onChange={value => {
              if (value === '__add__') {
                goto({ kind: 'add' })
                return
              }
              const provider = findProvider(value)
              // Enter on the active provider has nothing to switch to, so it
              // opens the settings instead of closing with a no-op message.
              if (!provider) return
              if (provider.id === registry.activeProviderId) {
                goto({ kind: 'detail', providerId: provider.id })
              } else {
                activate(provider)
              }
            }}
            onCancel={() => onDone('Provider list closed', { display: 'system' })}
          />
          <Text dimColor>
            [e] settings · [m] model · [t] test · [d] delete · [a] add
          </Text>
        </Box>
      </Pane>
    )
  }

  // ---------------------------------------------------------------- detail
  // Everything about one provider on a single screen — identity, models and
  // actions. Rows that need free text or a choice open exactly one sub-screen;
  // the protocol row cycles in place.
  if (view.kind === 'detail') {
    const provider = findProvider(view.providerId)
    if (!provider) {
      cancelToList()
      return null
    }
    const isActive = provider.id === registry.activeProviderId
    const activeModel = resolveActiveModel(provider)
    const smallModel = resolveSmallModel(provider)
    return (
      <Pane title={`${provider.name}${isActive ? ' · active' : ''}`}>
        <Box flexDirection="column" gap={1}>
          <Select
            options={[
              ...(isActive
                ? []
                : [{ label: 'Activate', value: 'activate', description: 'Use this provider now and in future sessions' }]),
              { label: 'Model', value: 'model', description: activeModel?.id ?? 'none — pick one' },
              { label: 'Small/fast model', value: 'small', description: `${smallModel?.id ?? 'same as model'} · used for summaries and titles` },
              { label: 'Models', value: 'models', description: `${provider.models.length} configured · add, remove, fetch` },
              { label: 'Name', value: 'name', description: provider.name },
              { label: 'Base URL', value: 'baseUrl', description: provider.baseUrl },
              { label: 'API key', value: 'apiKey', description: provider.apiKey ? '•••••• · Enter to replace' : 'not set' },
              { label: 'Protocol', value: 'format', description: `${formatLabel(provider.apiFormat)} · Enter cycles` },
              { label: 'Test connection', value: 'test', description: 'Send a minimal request to verify the config' },
              { label: 'Delete provider', value: 'delete', description: '' },
              { label: '← Back', value: 'back', description: '' },
            ]}
            visibleOptionCount={12}
            onChange={value => {
              switch (value) {
                case 'activate':
                  activate(provider)
                  break
                case 'model':
                  goto({ kind: 'pickModel', providerId: provider.id, target: 'active' })
                  break
                case 'small':
                  goto({ kind: 'pickModel', providerId: provider.id, target: 'small' })
                  break
                case 'models':
                  goto({ kind: 'models', providerId: provider.id })
                  break
                case 'name':
                case 'baseUrl':
                case 'apiKey':
                  goto({ kind: 'edit', providerId: provider.id })
                  break
                case 'format':
                  mutate(() =>
                    upsertProvider({ ...provider, apiFormat: nextFormat(provider.apiFormat) }),
                  )
                  if (isActive) applyActiveProviderToProcessEnv()
                  break
                case 'test':
                  runTest(provider)
                  break
                case 'delete':
                  goto({ kind: 'confirmDelete', providerId: provider.id })
                  break
                default:
                  cancelToList()
              }
            }}
            onCancel={cancelToList}
          />
        </Box>
      </Pane>
    )
  }

  // ------------------------------------------------------------- pick model
  if (view.kind === 'pickModel') {
    const provider = findProvider(view.providerId)
    if (!provider || provider.models.length === 0) {
      goto({ kind: 'models', providerId: view.providerId, note: 'No models yet — add some with [a].' })
      return null
    }
    const isSmall = view.target === 'small'
    const current = isSmall ? resolveSmallModel(provider)?.id : resolveActiveModel(provider)?.id
    return (
      <Pane title={`${isSmall ? 'Small/fast model' : 'Model'} · ${provider.name}`}>
        <Select
          options={provider.models.map(model => ({
            label: (model.id === current ? '● ' : '  ') + (model.name ?? model.id),
            value: model.id,
            description:
              model.id +
              (model.contextWindow ? ` · ${Math.round(model.contextWindow / 1000)}k context` : ''),
          }))}
          visibleOptionCount={10}
          onChange={modelId => {
            if (isSmall) {
              mutate(() => upsertProvider({ ...provider, smallModelId: modelId }))
              if (provider.id === registry.activeProviderId) applyActiveProviderToProcessEnv()
              goto({ kind: 'detail', providerId: provider.id })
              return
            }
            mutate(() => setActiveModel(provider.id, modelId))
            if (provider.id === registry.activeProviderId) {
              applyActiveProviderToProcessEnv()
              setAppState(prev => ({
                ...prev,
                mainLoopModel: modelId,
                mainLoopModelForSession: null,
              }))
              onDone(`Set model to ${modelId} (${provider.name})`)
            } else {
              goto({ kind: 'detail', providerId: provider.id })
            }
          }}
          onCancel={() => goto({ kind: 'detail', providerId: view.providerId })}
        />
      </Pane>
    )
  }

  // ----------------------------------------------------------------- models
  if (view.kind === 'models') {
    const provider = findProvider(view.providerId)
    if (!provider) {
      cancelToList()
      return null
    }
    const activeModelId = resolveActiveModel(provider)?.id
    const smallModelId = resolveSmallModel(provider)?.id
    return (
      <Pane title={`Models · ${provider.name}`}>
        <Box flexDirection="column" gap={1}>
          {view.note && <Text dimColor>{view.note}</Text>}
          {provider.models.length === 0 ? (
            <Text dimColor>No models yet — [a] to add ids, [f] to fetch from the provider.</Text>
          ) : (
            <Select
              options={provider.models.map(model => ({
                label: model.id,
                value: model.id,
                description: [
                  model.id === activeModelId ? 'model' : '',
                  model.id === smallModelId ? 'small/fast' : '',
                ]
                  .filter(Boolean)
                  .join(' · '),
              }))}
              visibleOptionCount={10}
              onFocus={setFocused}
              onChange={modelId => {
                mutate(() => setActiveModel(provider.id, modelId))
                if (provider.id === registry.activeProviderId) applyActiveProviderToProcessEnv()
                setView({ kind: 'models', providerId: provider.id, note: `Model: ${modelId}.` })
              }}
              onCancel={() => goto({ kind: 'detail', providerId: provider.id })}
            />
          )}
          <Text dimColor>
            [Enter] use as model · [s] small/fast · [d] remove · [a] add · [f] fetch · [Esc] back
          </Text>
        </Box>
      </Pane>
    )
  }

  if (view.kind === 'addModels') {
    const provider = findProvider(view.providerId)
    if (!provider) {
      cancelToList()
      return null
    }
    return (
      <TextPrompt
        title={`Add models · ${provider.name}`}
        hint="Comma- or space-separated model ids."
        placeholder="model-a, model-b"
        onSubmit={raw => {
          const ids = parseModelIds(raw)
          if (ids.length > 0) mutate(() => upsertProvider(mergeModelIds(provider, ids)))
          goto({
            kind: 'models',
            providerId: provider.id,
            note: ids.length > 0 ? `Added ${ids.length} model id${ids.length === 1 ? '' : 's'}.` : undefined,
          })
        }}
        onCancel={() => goto({ kind: 'models', providerId: provider.id })}
      />
    )
  }

  // ------------------------------------------------------------- edit form
  if (view.kind === 'edit') {
    const provider = findProvider(view.providerId)
    if (!provider) {
      cancelToList()
      return null
    }
    return (
      <ProviderForm
        title={`Edit · ${provider.name}`}
        provider={provider}
        submitLabel="Save"
        onSubmit={values => {
          mutate(() =>
            upsertProvider({
              ...provider,
              name: values.name,
              baseUrl: values.baseUrl,
              apiFormat: values.apiFormat,
              apiKey: values.apiKey,
            }),
          )
          if (provider.id === registry.activeProviderId) applyActiveProviderToProcessEnv()
          goto({ kind: 'detail', providerId: provider.id })
        }}
        onCancel={() => goto({ kind: 'detail', providerId: provider.id })}
      />
    )
  }

  // ---------------------------------------------------------------- delete
  if (view.kind === 'confirmDelete') {
    const provider = findProvider(view.providerId)
    if (!provider) {
      cancelToList()
      return null
    }
    return (
      <Pane title={`Delete ${provider.name}?`}>
        <Select
          options={[
            { label: 'Cancel', value: 'cancel', description: '' },
            { label: `Delete ${provider.name}`, value: 'delete', description: 'This cannot be undone' },
          ]}
          onChange={value => {
            if (value === 'delete') {
              mutate(() => deleteProvider(provider.id))
              cancelToList()
            } else {
              goto({ kind: 'detail', providerId: provider.id })
            }
          }}
          onCancel={() => goto({ kind: 'detail', providerId: provider.id })}
        />
      </Pane>
    )
  }

  // ------------------------------------------------------------------ test
  if (view.kind === 'testing') {
    const provider = findProvider(view.providerId)
    return (
      <Pane title={`Test connection · ${provider?.name ?? ''}`}>
        <Box flexDirection="column" gap={1}>
          <Text>{view.message ?? 'Testing…'}</Text>
          {view.message && (
            <Select
              options={[{ label: '← Back', value: 'back', description: '' }]}
              onChange={() => goto({ kind: 'detail', providerId: view.providerId })}
              onCancel={() => goto({ kind: 'detail', providerId: view.providerId })}
            />
          )}
        </Box>
      </Pane>
    )
  }

  // -------------------------------------------------------------- add form
  if (view.kind === 'add') {
    return (
      <ProviderForm
        title="New provider"
        submitLabel="Create and activate"
        intro={intro}
        onSubmit={values => {
          const model = values.defaultModel ?? values.modelIds[0]!
          const provider: Provider = {
            id: newProviderId(),
            name: values.name,
            baseUrl: values.baseUrl,
            apiFormat: values.apiFormat,
            apiKey: values.apiKey,
            models: values.modelIds.map(id => ({ id })),
            activeModelId: model,
            // Starts equal to the default model; the settings page can point
            // it at something cheaper.
            smallModelId: model,
          }
          mutate(() => upsertProvider(provider))
          activate(provider)
        }}
        // First-run setup has no list to fall back to, so Esc skips setup
        // entirely instead of parking the user on an empty screen.
        onCancel={initialView === 'add' ? () => onDone() : cancelToList}
      />
    )
  }

  return null
}

/**
 * Every field of a provider on one page. Rows are navigated with up/down;
 * text rows edit in place, choice rows cycle with left/right or Enter.
 *
 * Replaces the old add wizard (five sequential confirm-and-continue screens)
 * and the three single-field edit screens — nothing here needs to be answered
 * in order, so nothing here is a separate page.
 */
type FormField =
  | 'name'
  | 'baseUrl'
  | 'apiFormat'
  | 'apiKey'
  | 'models'
  | 'defaultModel'
  | 'submit'

const TEXT_FIELDS: ReadonlySet<FormField> = new Set<FormField>([
  'name',
  'baseUrl',
  'apiKey',
  'models',
])

const LABELS: Record<FormField, string> = {
  name: 'Name',
  baseUrl: 'Base URL',
  apiFormat: 'Protocol',
  apiKey: 'API key',
  models: 'Models',
  defaultModel: 'Default model',
  submit: '',
}

const LABEL_WIDTH = 15

function ProviderForm({
  title,
  provider,
  submitLabel,
  intro,
  onSubmit,
  onCancel,
}: {
  title: string
  /** Existing provider to edit; omitted when creating a new one. */
  provider?: Provider
  submitLabel: string
  /** Optional line above the fields, used to frame first-run setup. */
  intro?: string
  onSubmit: (values: {
    name: string
    baseUrl: string
    apiFormat: ProviderApiFormat
    apiKey: string
    modelIds: string[]
    defaultModel: string | undefined
  }) => void
  onCancel: () => void
}): React.ReactNode {
  const isEdit = provider !== undefined
  const fields: FormField[] = isEdit
    ? ['name', 'baseUrl', 'apiFormat', 'apiKey', 'submit']
    : ['name', 'baseUrl', 'apiFormat', 'apiKey', 'models', 'defaultModel', 'submit']

  const [name, setName] = useState(provider?.name ?? '')
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? '')
  const [apiFormat, setApiFormat] = useState<ProviderApiFormat>(
    provider?.apiFormat ?? 'openai_chat',
  )
  const [apiKey, setApiKey] = useState(provider?.apiKey ?? '')
  const [modelsRaw, setModelsRaw] = useState(
    provider?.models.map(model => model.id).join(', ') ?? '',
  )
  const [defaultModel, setDefaultModel] = useState<string | undefined>(
    provider?.activeModelId,
  )
  // Once the protocol is chosen by hand, stop re-guessing it from the URL.
  const [formatTouched, setFormatTouched] = useState(isEdit)
  const [field, setField] = useState<FormField>('name')
  // Start past the prefilled name so typing appends instead of prepending.
  const [cursor, setCursor] = useState(provider?.name.length ?? 0)
  const [status, setStatus] = useState<string | null>(null)
  const [fetching, setFetching] = useState(false)

  const modelIds = useMemo(() => parseModelIds(modelsRaw), [modelsRaw])
  const isTextField = TEXT_FIELDS.has(field)

  const focusField = useCallback(
    (next: FormField) => {
      // Leaving the URL with an untouched protocol adopts the guess, so the
      // common case needs no interaction at all.
      if (field === 'baseUrl' && !formatTouched && baseUrl.trim()) {
        setApiFormat(guessFormat(baseUrl))
      }
      setField(next)
      setCursor(
        next === 'name'
          ? name.length
          : next === 'baseUrl'
            ? baseUrl.length
            : next === 'apiKey'
              ? apiKey.length
              : next === 'models'
                ? modelsRaw.length
                : 0,
      )
    },
    [apiKey, baseUrl, field, formatTouched, modelsRaw, name],
  )

  const move = useCallback(
    (delta: number) => {
      const index = fields.indexOf(field)
      const next = fields[Math.min(fields.length - 1, Math.max(0, index + delta))]
      if (next && next !== field) focusField(next)
    },
    [field, fields, focusField],
  )

  const fetchModels = useCallback(() => {
    if (!baseUrl.trim()) {
      setStatus('Enter a base URL first.')
      return
    }
    setFetching(true)
    setStatus('Fetching the model list…')
    void fetchProviderModels({
      baseUrl: baseUrl.trim().replace(/\/+$/, ''),
      apiFormat,
      apiKey: apiKey.trim(),
    }).then(ids => {
      setFetching(false)
      if (!ids || ids.length === 0) {
        setStatus('Could not fetch the model list — type the ids instead.')
        return
      }
      setModelsRaw(ids.join(', '))
      setDefaultModel(current => (current && ids.includes(current) ? current : ids[0]))
      setStatus(`Fetched ${ids.length} model${ids.length === 1 ? '' : 's'}.`)
    })
  }, [apiFormat, apiKey, baseUrl])

  const submit = useCallback(() => {
    if (!name.trim()) {
      setStatus('Name is required.')
      focusField('name')
      return
    }
    if (!baseUrl.trim()) {
      setStatus('Base URL is required.')
      focusField('baseUrl')
      return
    }
    if (!isEdit && modelIds.length === 0) {
      setStatus('Add at least one model — Enter on an empty Models row fetches them.')
      focusField('models')
      return
    }
    onSubmit({
      name: name.trim(),
      baseUrl: baseUrl.trim().replace(/\/+$/, ''),
      apiFormat,
      apiKey: apiKey.trim(),
      modelIds,
      defaultModel:
        defaultModel && modelIds.includes(defaultModel) ? defaultModel : modelIds[0],
    })
  }, [apiFormat, apiKey, baseUrl, defaultModel, focusField, isEdit, modelIds, name, onSubmit])

  const cycle = useCallback(
    (delta: number) => {
      if (field === 'apiFormat') {
        const index = FORMAT_OPTIONS.findIndex(option => option.value === apiFormat)
        const next =
          FORMAT_OPTIONS[
            (index + delta + FORMAT_OPTIONS.length) % FORMAT_OPTIONS.length
          ]!
        setFormatTouched(true)
        setApiFormat(next.value)
      } else if (field === 'defaultModel' && modelIds.length > 0) {
        const index = Math.max(0, modelIds.indexOf(defaultModel ?? modelIds[0]!))
        setDefaultModel(modelIds[(index + delta + modelIds.length) % modelIds.length])
      }
    },
    [apiFormat, defaultModel, field, modelIds],
  )

  // Escape has to work on every row, including text ones: it is the only way
  // out of the form. A mounted TextInput otherwise owns the keyboard, so the
  // rest of the keys stay on non-text rows and the text inputs are told not
  // to claim escape for their double-press-to-clear.
  useInput(
    (_input, key) => {
      if (key.escape) onCancel()
    },
    { isActive: isTextField },
  )

  useInput(
    (input, key) => {
      if (key.escape) return onCancel()
      if (key.upArrow) return move(-1)
      if (key.downArrow) return move(1)
      if (key.leftArrow) return cycle(-1)
      if (key.rightArrow) return cycle(1)
      if (key.return) {
        if (field === 'submit') submit()
        else if (field === 'defaultModel') cycle(1)
        else if (field === 'apiFormat') cycle(1)
        return
      }
    },
    { isActive: !isTextField },
  )

  const textValue = (target: FormField): string =>
    target === 'name'
      ? name
      : target === 'baseUrl'
        ? baseUrl
        : target === 'apiKey'
          ? apiKey
          : modelsRaw

  const setTextValue = (target: FormField, value: string): void => {
    if (target === 'name') setName(value)
    else if (target === 'baseUrl') setBaseUrl(value)
    else if (target === 'apiKey') setApiKey(value)
    else setModelsRaw(value)
  }

  const displayValue = (target: FormField): string => {
    switch (target) {
      case 'apiFormat':
        return formatLabel(apiFormat)
      case 'defaultModel':
        return defaultModel ?? (modelIds[0] ?? '—')
      case 'apiKey':
        return apiKey ? '•'.repeat(Math.min(apiKey.length, 12)) : ''
      default:
        return textValue(target)
    }
  }

  const placeholder = (target: FormField): string => {
    switch (target) {
      case 'name':
        return 'e.g. DeepSeek / My Gateway'
      case 'baseUrl':
        return 'https://api.example.com'
      case 'apiKey':
        return 'sk-…  (empty for keyless endpoints)'
      case 'models':
        return 'Enter here fetches /v1/models — or type ids, comma-separated'
      default:
        return ''
    }
  }

  return (
    <Pane title={title}>
      <Box flexDirection="column">
        {intro && (
          <Box marginBottom={1}>
            <Text dimColor>{intro}</Text>
          </Box>
        )}
        {fields.map(target => {
          const focused = target === field
          if (target === 'submit') {
            return (
              <Box key={target} marginTop={1}>
                <Text color={focused ? 'suggestion' : undefined}>
                  {focused ? '❯ ' : '  '}
                  {submitLabel}
                </Text>
              </Box>
            )
          }
          const label = LABELS[target].padEnd(LABEL_WIDTH)
          const cycles = target === 'apiFormat' || target === 'defaultModel'
          return (
            <Box key={target} flexDirection="row">
              <Text color={focused ? 'suggestion' : undefined}>
                {focused ? '❯ ' : '  '}
                {label}
              </Text>
              {focused && TEXT_FIELDS.has(target) ? (
                <TextInput
                  value={textValue(target)}
                  onChange={value => setTextValue(target, value)}
                  placeholder={placeholder(target)}
                  mask={target === 'apiKey' ? '•' : undefined}
                  columns={60}
                  showCursor
                  cursorOffset={cursor}
                  onChangeCursorOffset={setCursor}
                  disableCursorMovementForUpDownKeys
                  disableEscapeDoublePress
                  onHistoryUp={() => move(-1)}
                  onHistoryDown={() => move(1)}
                  onSubmit={() => {
                    // Enter on an empty Models row is the fetch trigger; the
                    // provider's own list beats anything typed by hand.
                    if (target === 'models' && !modelsRaw.trim()) {
                      fetchModels()
                      return
                    }
                    move(1)
                  }}
                  onExitMessage={onCancel}
                />
              ) : (
                <Text
                  color={focused && cycles ? 'suggestion' : undefined}
                  dimColor={!displayValue(target)}
                >
                  {displayValue(target) || placeholder(target)}
                  {focused && cycles ? '   ←/→' : ''}
                </Text>
              )}
            </Box>
          )
        })}
        <Box marginTop={1} flexDirection="column">
          {status && <Text dimColor>{status}</Text>}
          <Text dimColor>↑↓ move · Enter next / confirm · Esc cancel</Text>
        </Box>
      </Box>
    </Pane>
  )
}

function TextPrompt({
  title,
  hint,
  placeholder,
  initialValue,
  mask,
  allowEmpty,
  onSubmit,
  onCancel,
}: {
  title: string
  hint?: string
  placeholder?: string
  initialValue?: string
  mask?: string
  allowEmpty?: boolean
  onSubmit: (value: string) => void
  onCancel: () => void
}): React.ReactNode {
  const [value, setValue] = useState(initialValue ?? '')
  const [cursorOffset, setCursorOffset] = useState((initialValue ?? '').length)
  return (
    <Pane title={title}>
      <Box flexDirection="column" gap={1}>
        {hint && <Text dimColor>{hint}</Text>}
        <TextInput
          value={value}
          onChange={setValue}
          placeholder={placeholder}
          mask={mask}
          columns={80}
          showCursor
          cursorOffset={cursorOffset}
          onChangeCursorOffset={setCursorOffset}
          onSubmit={() => {
            if (!allowEmpty && !value.trim()) return
            onSubmit(value)
          }}
          onExitMessage={onCancel}
        />
        <Text dimColor>Enter to confirm · Esc to go back</Text>
      </Box>
    </Pane>
  )
}
