/**
 * Locate a Python interpreter and maintain the plugin's private MarkItDown
 * runtime.
 *
 * The DeepSeek Harness Desktop bundles a Python 3.12 runtime, so on that
 * installation no Python is needed on PATH. Elsewhere the plugin prefers uv
 * (which can supply its own Python) or an existing Python 3.10–3.14. The
 * private virtual environment lives under DSH_HOME/markitdown by default; the
 * bundled wheel is installed there with the optional converter dependencies.
 */

import { createHash } from 'node:crypto'
import { readdirSync, statSync } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import { defaultRuntimeDir } from './config.js'
import { runProcess } from './process.js'

const PLUGIN_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

/** Optional MarkItDown extras installed into the managed environment. */
export const INSTALLED_EXTRAS = Object.freeze([
  'pdf',
  'docx',
  'pptx',
  'xlsx',
  'xls',
  'outlook',
])

/**
 * Dependency specs matching the extras above in the bundled MarkItDown 0.1.10
 * wheel's metadata. Passing them beside the wheel avoids relying on shell-like
 * bracket syntax for a Windows path.
 */
const EXTRA_DEPENDENCIES = Object.freeze([
  'pdfminer.six>=20251230',
  'pdfplumber>=0.11.9',
  'mammoth>=1.12.2,<2',
  'lxml',
  'python-pptx',
  'pandas',
  'openpyxl',
  'xlrd',
  'olefile',
])

const MARKER_REVISION = 1
const LOCK_STALE_MS = 20 * 60 * 1000
const PYTHON_CHECK = 'import json,sys; print(json.dumps({"version": list(sys.version_info[:3]), "prefix": sys.prefix}))'
const MARKITDOWN_CHECK = [
  'import json',
  'from importlib.metadata import version',
  'import markitdown',
  'print(json.dumps({"version": version("markitdown")}))',
].join('; ')

const UTF8_ENV = Object.freeze({ PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' })

function isSupportedRuntime(version) {
  return Array.isArray(version)
    && version.length >= 2
    && version[0] === 3
    && version[1] >= 10
    && version[1] < 15
}

async function exists(file) {
  try {
    await fs.stat(file)
    return true
  } catch {
    return false
  }
}

function samePath(left, right) {
  return process.platform === 'win32'
    ? left.toLowerCase() === right.toLowerCase()
    : left === right
}

function environmentPath() {
  // Environment keys are case-insensitive on Windows; process.env resolves them
  // case-insensitively there, while this also picks up `Path` on POSIX shells.
  return process.env.PATH ?? process.env.Path ?? ''
}

/**
 * Resolve an executable name against PATH (or an explicit path) to an absolute
 * path. Returns undefined when nothing exists.
 */
export function findExecutableOnPath(name, envPath = environmentPath()) {
  if (typeof name !== 'string' || name.trim().length === 0) return undefined
  const value = name.trim()
  if (path.isAbsolute(value) || value.includes('/') || value.includes('\\')) {
    const absolute = path.resolve(value)
    try {
      return statSync(absolute).isFile() ? absolute : undefined
    } catch {
      return undefined
    }
  }
  const extensions = process.platform === 'win32' && path.extname(value) === ''
    ? (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
    : ['']
  for (const directory of envPath.split(path.delimiter)) {
    const cleaned = directory.trim().replace(/^"(.*)"$/, '$1')
    if (cleaned.length === 0) continue
    for (const extension of extensions) {
      const candidate = path.resolve(cleaned, value + extension)
      try {
        if (statSync(candidate).isFile()) return candidate
      } catch {
        // Try the next candidate.
      }
    }
  }
  return undefined
}

function dshPythonCandidates() {
  const homes = []
  if (typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME.trim().length > 0) {
    homes.push(path.resolve(process.env.DSH_HOME.trim()))
  } else {
    homes.push(path.join(os.homedir(), '.dsh'))
  }
  const candidates = []
  for (const home of homes) {
    const runtimes = path.join(home, 'dsh-runtimes')
    let names
    try {
      names = readdirSync(runtimes)
    } catch {
      continue
    }
    for (const name of names) {
      const pythonRoot = path.join(runtimes, name, 'dependencies', 'python')
      const executables = process.platform === 'win32'
        ? ['python.exe']
        : ['bin/python3', 'bin/python', 'python3', 'python']
      for (const executable of executables) {
        const candidate = path.join(pythonRoot, ...executable.split('/'))
        try {
          if (statSync(candidate).isFile()) candidates.push(candidate)
        } catch {
          // Not present in this runtime payload.
        }
      }
    }
  }
  return candidates
}

function systemPythonNames() {
  if (process.platform === 'win32') {
    return ['python', 'python3', 'python3.12', 'python3.13', 'python3.11', 'python3.10']
  }
  return ['python3', 'python3.12', 'python3.13', 'python3.11', 'python3.10', 'python']
}

async function probePython(ctx, executable, signal, timeoutMs) {
  try {
    const result = await runProcess(ctx, {
      argv: [executable, '-c', PYTHON_CHECK],
      cwd: os.tmpdir(),
      env: UTF8_ENV,
      signal,
      timeoutMs: Math.min(timeoutMs, 20_000),
      label: 'MarkItDown Python probe',
    })
    if (result.exitCode !== 0) {
      return { ok: false, reason: (result.stderr || result.stdout || `exit code ${result.exitCode}`).trim() }
    }
    const lastLine = result.stdout.trim().split(/\r?\n/).filter(Boolean).pop()
    const parsed = JSON.parse(lastLine)
    if (!Array.isArray(parsed?.version)) return { ok: false, reason: 'unexpected version output' }
    return { ok: true, version: parsed.version, prefix: parsed.prefix }
  } catch (error) {
    if (signal?.aborted) throw error
    return { ok: false, reason: error instanceof Error ? error.message : String(error) }
  }
}

async function verifyMarkitdown(ctx, executable, signal, timeoutMs) {
  const result = await runProcess(ctx, {
    argv: [executable, '-c', MARKITDOWN_CHECK],
    cwd: os.tmpdir(),
    env: UTF8_ENV,
    signal,
    timeoutMs: Math.min(timeoutMs, 60_000),
    label: 'MarkItDown import check',
  })
  if (result.exitCode !== 0) return { ok: false, stderr: result.stderr, stdout: result.stdout }
  try {
    const line = result.stdout.trim().split(/\r?\n/).filter(Boolean).pop()
    const parsed = JSON.parse(line)
    return { ok: true, version: String(parsed.version ?? 'unknown') }
  } catch {
    return { ok: false, stderr: result.stderr, stdout: result.stdout }
  }
}

/**
 * Pick a base interpreter for the managed virtual environment: DSH's bundled
 * Python first, then PATH. Returns null when none supports MarkItDown.
 */
async function selectBasePython(ctx, signal, timeoutMs) {
  const seen = new Set()
  const failures = []
  const consider = async (candidate, origin) => {
    const key = process.platform === 'win32' ? candidate.toLowerCase() : candidate
    if (seen.has(key)) return null
    seen.add(key)
    const probe = await probePython(ctx, candidate, signal, timeoutMs)
    if (!probe.ok) {
      failures.push(`${candidate}: ${probe.reason.slice(0, 300)}`)
      return null
    }
    if (!isSupportedRuntime(probe.version)) {
      failures.push(`${candidate}: Python ${probe.version.join('.')} is outside the supported 3.10–3.14 range`)
      return null
    }
    return { executable: candidate, version: probe.version, origin }
  }

  for (const candidate of dshPythonCandidates()) {
    const selected = await consider(candidate, 'DeepSeek Harness bundled Python')
    if (selected) return selected
  }
  for (const name of systemPythonNames()) {
    const candidate = findExecutableOnPath(name)
    if (!candidate) continue
    const selected = await consider(candidate, 'Python on PATH')
    if (selected) return selected
  }
  return { executable: null, failures }
}

function findUv() {
  return findExecutableOnPath('uv') ?? null
}

let cachedWheel
async function locateWheel() {
  if (cachedWheel) return cachedWheel
  const vendorDir = path.join(PLUGIN_DIR, 'vendor')
  const names = (await fs.readdir(vendorDir)).filter(name => /^markitdown-.*\.whl$/.test(name))
  if (names.length !== 1) {
    throw new Error(`the @fqiang/dsh-markitdown package must contain exactly one MarkItDown wheel; found ${names.length} in ${vendorDir}`)
  }
  const wheelPath = path.join(vendorDir, names[0])
  const bytes = await fs.readFile(wheelPath)
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  cachedWheel = { wheelPath, wheelName: names[0], sha256 }
  return cachedWheel
}

function markerSignature(wheel) {
  return createHash('sha256').update(JSON.stringify({
    revision: MARKER_REVISION,
    wheelSha256: wheel.sha256,
    extras: INSTALLED_EXTRAS,
    dependencies: EXTRA_DEPENDENCIES,
  })).digest('hex')
}

async function readMarker(markerPath) {
  try {
    return JSON.parse(await fs.readFile(markerPath, 'utf8'))
  } catch {
    return null
  }
}

function abortError(label) {
  const error = new Error(`${label} aborted`)
  error.name = 'AbortError'
  return error
}

function delay(ms, signal, label) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError(label))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(abortError(label))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

async function acquireLock(lockPath, { signal, timeoutMs, label }) {
  const deadline = Date.now() + Math.max(timeoutMs, 30_000)
  for (;;) {
    if (signal?.aborted) throw abortError(label)
    try {
      const handle = await fs.open(lockPath, 'wx')
      try {
        await handle.writeFile(JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }))
      } finally {
        await handle.close()
      }
      return async () => {
        try { await fs.unlink(lockPath) } catch { /* already removed */ }
      }
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
      try {
        const info = await fs.stat(lockPath)
        if (Date.now() - info.mtimeMs > LOCK_STALE_MS) {
          try { await fs.unlink(lockPath) } catch { /* raced with another cleaner */ }
          continue
        }
      } catch {
        continue
      }
      if (Date.now() > deadline) {
        throw new Error(`timed out waiting for another MarkItDown runtime installation (${lockPath})`)
      }
      await delay(400, signal, label)
    }
  }
}

function tail(text, limit) {
  const value = String(text ?? '').trim()
  return value.length > limit ? value.slice(value.length - limit) : value
}

async function logInstall(logPath, text) {
  try {
    await fs.appendFile(logPath, text.endsWith('\n') ? text : `${text}\n`, 'utf8')
  } catch {
    // Diagnostics are best effort; installation failures carry their own output.
  }
}

async function ensureExternalRuntime(ctx, config, signal) {
  const requested = config.pythonPath
  const executable = findExecutableOnPath(requested)
  if (!executable) {
    throw new Error(`pythonPath "${requested}" was not found. Use an absolute path to a Python 3.10–3.14 executable, or set pythonPath to null to let the plugin manage its own runtime.`)
  }
  const probe = await probePython(ctx, executable, signal, config.timeoutMs)
  if (!probe.ok) {
    throw new Error(`pythonPath "${requested}" could not run: ${tail(probe.reason, 800)}`)
  }
  if (probe.version[0] < 3 || (probe.version[0] === 3 && probe.version[1] < 10)) {
    throw new Error(`pythonPath "${requested}" is Python ${probe.version.join('.')}; MarkItDown needs Python 3.10 or newer.`)
  }
  const check = await verifyMarkitdown(ctx, executable, signal, config.timeoutMs)
  if (!check.ok) {
    throw new Error(`pythonPath "${requested}" does not provide the markitdown module. Install it in that interpreter or clear pythonPath so the plugin can provision its own runtime. ${tail(check.stderr, 800)}`.trim())
  }
  return { python: executable, managed: false, runtimeDir: null, markitdownVersion: check.version }
}

/**
 * Ensure a usable Python environment for MarkItDown. Returns an absolute
 * interpreter path and metadata; first use may install the private environment.
 */
export async function ensureRuntime(ctx, { config, signal, logger }) {
  if (config.pythonPath) return ensureExternalRuntime(ctx, config, signal)

  const runtimeDir = config.runtimeDir ?? defaultRuntimeDir()
  await fs.mkdir(runtimeDir, { recursive: true })
  const venvDir = path.join(runtimeDir, 'venv')
  const venvPython = process.platform === 'win32'
    ? path.join(venvDir, 'Scripts', 'python.exe')
    : path.join(venvDir, 'bin', 'python3')
  const markerPath = path.join(runtimeDir, 'runtime.json')
  const lockPath = path.join(runtimeDir, 'install.lock')
  const wheel = await locateWheel()
  const signature = markerSignature(wheel)

  const readyResult = async () => {
    const marker = await readMarker(markerPath)
    if (!marker || marker.signature !== signature) return null
    if (!(await exists(venvPython))) return null
    return {
      python: venvPython,
      managed: true,
      runtimeDir,
      markitdownVersion: marker.markitdownVersion ?? 'unknown',
      wheel: wheel.wheelName,
    }
  }

  const ready = await readyResult()
  if (ready) return ready

  if (!config.autoInstall) {
    throw new Error(`The MarkItDown runtime is not installed at ${runtimeDir} and autoInstall is disabled. Enable autoInstall and retry, or set pythonPath to an interpreter that already has markitdown installed.`)
  }

  logger?.info?.(`markitdown: preparing the private runtime in ${runtimeDir} (first use may download Python packages)`)
  const release = await acquireLock(lockPath, { signal, timeoutMs: config.timeoutMs, label: 'MarkItDown runtime installation' })
  try {
    const afterLock = await readyResult()
    if (afterLock) return afterLock

    const logPath = path.join(runtimeDir, 'install.log')
    const record = async (stage, result) => {
      await logInstall(logPath, `\n[${new Date().toISOString()}] ${stage}\nexit=${result.exitCode} signal=${result.signal ?? ''}\n${result.stdout ?? ''}\n${result.stderr ?? ''}`)
    }

    const uv = findUv()
    let basePython = null

    if (!(await exists(venvPython))) {
      const venvExistedBefore = await exists(venvDir)
      if (venvExistedBefore) {
        throw new Error(`The managed runtime directory ${venvDir} exists but has no Python executable at ${venvPython}. Remove that incomplete directory or choose another runtimeDir, then retry.`)
      }
      basePython = await selectBasePython(ctx, signal, config.timeoutMs)
      const failures = []
      let created = false

      if (basePython?.executable) {
        try {
          const result = await runProcess(ctx, {
            argv: [basePython.executable, '-m', 'venv', venvDir],
            cwd: runtimeDir,
            env: UTF8_ENV,
            signal,
            timeoutMs: config.timeoutMs,
            label: 'MarkItDown runtime creation',
          })
          await record(`create venv with ${basePython.executable}`, result)
          if (result.exitCode === 0 && await exists(venvPython)) created = true
          else failures.push(`python -m venv (${basePython.executable}): ${tail(result.stderr || result.stdout || `exit ${result.exitCode}`, 500)}`)
        } catch (error) {
          if (signal?.aborted) throw error
          failures.push(`python -m venv (${basePython.executable}): ${error instanceof Error ? error.message : String(error)}`)
        }
        if (!created) {
          // Only clean a directory this invocation created; never touch a pre-existing one.
          if (!venvExistedBefore) await fs.rm(venvDir, { recursive: true, force: true }).catch(() => {})
        }
      }

      if (!created && uv) {
        const args = uvArgsForVenv(uv, venvDir, basePython?.executable)
        try {
          const result = await runProcess(ctx, {
            argv: args,
            cwd: runtimeDir,
            env: UTF8_ENV,
            signal,
            timeoutMs: config.timeoutMs,
            label: 'MarkItDown runtime creation',
          })
          await record('create venv with uv', result)
          if (result.exitCode === 0 && await exists(venvPython)) created = true
          else failures.push(`uv venv: ${tail(result.stderr || result.stdout || `exit ${result.exitCode}`, 500)}`)
        } catch (error) {
          if (signal?.aborted) throw error
          failures.push(`uv venv: ${error instanceof Error ? error.message : String(error)}`)
        }
        if (!created && !venvExistedBefore) await fs.rm(venvDir, { recursive: true, force: true }).catch(() => {})
      }

      if (!created) {
        const baseFailure = Array.isArray(basePython?.failures) && basePython.failures.length > 0
          ? ` Candidates: ${basePython.failures.join(' | ')}.`
          : ''
        throw new Error(`Could not create the MarkItDown Python environment at ${venvDir}. ${failures.join(' | ') || 'No usable Python 3.10–3.14 interpreter was found.'}${baseFailure} Install Python 3.10–3.14 or uv, or set pythonPath to an interpreter that already has markitdown installed.`)
      }
    }

    // Pick the installer after creation: uv is faster when present, while pip
    // comes from the venv itself and is always usable on a stock DSH Desktop.
    // With no explicit index, PyPI gets a bounded first attempt and a fast
    // university mirror is retried when PyPI fails or is too slow. Setting
    // indexUrl (or an index environment variable) takes full control.
    const deadline = Date.now() + config.timeoutMs
    const remainingMs = () => Math.max(0, deadline - Date.now())
    const environmentIndex = ['UV_DEFAULT_INDEX', 'UV_INDEX_URL', 'UV_INDEX', 'PIP_INDEX_URL', 'PIP_EXTRA_INDEX_URL', 'UV_EXTRA_INDEX_URL']
      .some(name => typeof process.env[name] === 'string' && process.env[name].trim().length > 0)
    const attempts = []
    if (config.indexUrl) {
      attempts.push({ label: 'configured Python package index', indexUrl: config.indexUrl, timeoutMs: config.timeoutMs })
    } else if (environmentIndex) {
      attempts.push({ label: 'environment-configured package index', indexUrl: null, timeoutMs: config.timeoutMs })
    } else {
      attempts.push({ label: 'default Python package index', indexUrl: null, timeoutMs: Math.min(180_000, config.timeoutMs) })
      attempts.push({ label: 'USTC PyPI mirror (fallback)', indexUrl: 'https://mirrors.ustc.edu.cn/pypi/simple', timeoutMs: config.timeoutMs })
    }

    let installed = false
    let lastFailure = ''
    for (const attempt of attempts) {
      const timeoutMs = Math.min(attempt.timeoutMs, remainingMs())
      if (timeoutMs < 1_000) {
        lastFailure ||= 'runtime provisioning ran out of time before installation finished'
        break
      }
      const indexArgs = attempt.indexUrl
        ? (uv ? ['--default-index', attempt.indexUrl] : ['--index-url', attempt.indexUrl])
        : []
      const argv = uv
        ? [
            uv, 'pip', 'install', '--python', venvPython, ...indexArgs,
            wheel.wheelPath, ...EXTRA_DEPENDENCIES,
          ]
        : [
            venvPython, '-m', 'pip', 'install',
            '--disable-pip-version-check', '--no-input', '--upgrade',
            ...indexArgs, wheel.wheelPath, ...EXTRA_DEPENDENCIES,
          ]
      try {
        const result = await runProcess(ctx, {
          argv,
          cwd: runtimeDir,
          env: uv
            ? { ...UTF8_ENV, UV_NO_PROGRESS: '1' }
            : { ...UTF8_ENV, PIP_DISABLE_PIP_VERSION_CHECK: '1', PIP_NO_INPUT: '1' },
          signal,
          timeoutMs,
          label: 'MarkItDown runtime installation',
        })
        await record(`${uv ? 'uv pip install' : 'pip install'} (${attempt.label})`, result)
        if (result.exitCode === 0) {
          installed = true
          break
        }
        lastFailure = tail(result.stderr || result.stdout || `exit code ${result.exitCode}`, 1200)
        logger?.warn?.(`markitdown: installation using ${attempt.label} exited with code ${result.exitCode}; trying the next package index`)
      } catch (error) {
        if (signal?.aborted) throw error
        lastFailure = error instanceof Error ? error.message : String(error)
        await logInstall(logPath, `\n[${new Date().toISOString()}] install attempt failed (${attempt.label}): ${lastFailure}`)
        logger?.warn?.(`markitdown: installation using ${attempt.label} failed: ${lastFailure}`)
      }
    }

    if (!installed) {
      throw new Error(`Installing MarkItDown into ${venvDir} failed. ${lastFailure || 'No installation attempt completed.'} Full log: ${logPath}`)
    }

    const check = await verifyMarkitdown(ctx, venvPython, signal, config.timeoutMs)
    if (!check.ok) {
      throw new Error(`MarkItDown was installed into ${venvDir} but could not be imported. ${tail(check.stderr || check.stdout, 1200)} Full log: ${logPath}`)
    }

    const marker = {
      schema: 1,
      signature,
      wheel: wheel.wheelName,
      wheelSha256: wheel.sha256,
      extras: INSTALLED_EXTRAS,
      markitdownVersion: check.version,
      installedAt: new Date().toISOString(),
    }
    const temporaryMarker = `${markerPath}.${process.pid}.${Date.now()}.tmp`
    await fs.writeFile(temporaryMarker, JSON.stringify(marker, null, 2), 'utf8')
    await fs.rename(temporaryMarker, markerPath)
    logger?.info?.(`markitdown: private runtime ready (MarkItDown ${check.version}, ${venvPython})`)
    return { python: venvPython, managed: true, runtimeDir, markitdownVersion: check.version, wheel: wheel.wheelName }
  } finally {
    await release()
  }
}

function uvArgsForVenv(uv, venvDir, basePython) {
  return basePython
    ? [uv, 'venv', venvDir, '--python', basePython]
    : [uv, 'venv', venvDir, '--python', '3.12']
}
