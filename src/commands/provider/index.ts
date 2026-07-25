import type { Command } from '../../commands.js'
import { getActiveProvider } from '../../services/providerRegistry/store.js'

export default {
  type: 'local-jsx',
  name: 'provider',
  get description() {
    const active = getActiveProvider()
    return active
      ? `Manage API providers (active: ${active.name})`
      : 'Manage API providers (add, switch, edit models)'
  },
  argumentHint: '',
  load: () => import('./provider.js'),
} satisfies Command
