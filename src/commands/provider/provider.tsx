import * as React from 'react'
import { ProviderManager } from '../../components/ProviderManager.js'
import type { LocalJSXCommandCall } from '../../types/command.js'

export const call: LocalJSXCommandCall = async (onDone, _context, _args) => {
  return <ProviderManager onDone={onDone} />
}
