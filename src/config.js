/**
 * Configuration defaults and tolerant normalization for the MarkItDown bundle.
 *
 * The bundle patch can only carry static values, so every option is normalized
 * here at activation. Bad values fall back to the default with a warning instead
 * of preventing the plugin from loading.
 */

import os from 'node:os'
import path from 'node:path'

/** DeepSeek Harness installs its bundled Python under this directory in DSH_HOME. */
export function defaultRuntimeDir() {
  const home = typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME.trim().length > 0
    ? process.env.DSH_HOME.trim()
    : path.join(os.homedir(), '.dsh')
  return path.join(path.resolve(home), 'markitdown')
}

export const DEFAULTS = Object.freeze({
  enabled: true,
  pythonPath: null,
  runtimeDir: null,
  autoInstall: true,
  indexUrl: null,
  timeoutMs: 600_000,
  maxOutputChars: 60_000,
})

/**
 * @param {unknown} raw the bundle row's `config`
 * @returns {{config: typeof DEFAULTS, warnings: string[]}}
 */
export function resolveConfig(raw) {
  const input = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const warnings = []
  const config = { ...DEFAULTS }

  if (typeof input.enabled === 'boolean') config.enabled = input.enabled

  if (input.pythonPath !== undefined && input.pythonPath !== null) {
    if (typeof input.pythonPath !== 'string') {
      warnings.push('pythonPath must be a string or null; using automatic discovery')
    } else if (input.pythonPath.trim().length > 0) {
      config.pythonPath = input.pythonPath.trim()
    }
  }

  if (input.runtimeDir !== undefined && input.runtimeDir !== null) {
    if (typeof input.runtimeDir !== 'string') {
      warnings.push('runtimeDir must be a string or null; using the default directory')
    } else if (input.runtimeDir.trim().length > 0) {
      config.runtimeDir = path.resolve(input.runtimeDir.trim())
    }
  }

  if (typeof input.autoInstall === 'boolean') config.autoInstall = input.autoInstall

  if (input.indexUrl !== undefined && input.indexUrl !== null) {
    if (typeof input.indexUrl !== 'string' || !/^https?:\/\/\S+$/i.test(input.indexUrl.trim())) {
      warnings.push('indexUrl must be an http(s) URL or null; using the default package index')
    } else {
      config.indexUrl = input.indexUrl.trim()
    }
  }

  if (input.timeoutMs !== undefined && input.timeoutMs !== null) {
    if (!Number.isInteger(input.timeoutMs) || input.timeoutMs < 1_000 || input.timeoutMs > 3_600_000) {
      warnings.push('timeoutMs must be an integer between 1000 and 3600000; using the default')
    } else {
      config.timeoutMs = input.timeoutMs
    }
  }

  if (input.maxOutputChars !== undefined && input.maxOutputChars !== null) {
    if (!Number.isInteger(input.maxOutputChars) || input.maxOutputChars < 1_000 || input.maxOutputChars > 1_000_000) {
      warnings.push('maxOutputChars must be an integer between 1000 and 1000000; using the default')
    } else {
      config.maxOutputChars = input.maxOutputChars
    }
  }

  return { config, warnings }
}
