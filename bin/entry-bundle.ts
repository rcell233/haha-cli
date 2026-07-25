/**
 * Entry for `bun build --compile` (standalone binary).
 *
 * preload.ts must run before any application module so the MACRO globals
 * exist at module-evaluation time. Static-importing it here and then
 * dynamically importing the real CLI entry guarantees that order.
 */
import '../preload.ts'

await import('../src/entrypoints/cli.tsx')
