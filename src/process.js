/**
 * Run one child process through the running Harness's managed subprocess service
 * when present, and fall back to Node's child_process elsewhere (plain CLI use,
 * tests, or a minimal profile without dsh-subprocess-local).
 */

import { spawn as spawnChild, spawnSync } from 'node:child_process'
import process from 'node:process'

function appendTail(current, chunk, maxBytes) {
  const next = Buffer.concat([current, chunk])
  return next.length > maxBytes ? next.subarray(next.length - maxBytes) : next
}

function abortError(label) {
  const error = new Error(`${label} aborted`)
  error.name = 'AbortError'
  return error
}

/**
 * @param {object} ctx plugin context (ctx.get may resolve host services)
 * @param {object} options
 * @param {string[]} options.argv executable and arguments
 * @param {string} options.cwd existing absolute working directory
 * @param {AbortSignal | undefined} options.signal caller cancellation
 * @param {number} options.timeoutMs deadline for this process
 * @param {string} options.label short operation label for error messages
 * @param {Record<string,string>} [options.env] environment additions
 * @param {number} [options.stdoutMaxBytes]
 * @param {number} [options.stderrMaxBytes]
 * @returns {Promise<{exitCode:number|null, signal:string|null, stdout:string, stderr:string}>}
 */
export async function runProcess(ctx, options) {
  const {
    argv,
    cwd,
    signal,
    timeoutMs,
    label,
    env = {},
    stdoutMaxBytes = 64 * 1024,
    stderrMaxBytes = 64 * 1024,
  } = options

  if (signal?.aborted) throw abortError(label)

  const timeoutController = new AbortController()
  let timedOut = false
  const timeoutError = new Error(`${label} timed out after ${timeoutMs} ms`)
  timeoutError.code = 'MARKITDOWN_TIMEOUT'
  const timer = setTimeout(() => {
    timedOut = true
    timeoutController.abort(timeoutError)
  }, timeoutMs)
  const combinedSignal = signal
    ? AbortSignal.any([signal, timeoutController.signal])
    : timeoutController.signal

  const finalize = () => {
    clearTimeout(timer)
    if (timedOut) throw timeoutError
    if (signal?.aborted) throw abortError(label)
  }

  try {
    const runtime = typeof ctx?.get === 'function' ? ctx.get('subprocess') : undefined
    if (runtime && typeof runtime.spawn === 'function' && typeof runtime.resolveExecutable === 'function') {
      let executable = argv[0]
      try {
        executable = await runtime.resolveExecutable(argv[0], env, combinedSignal)
      } catch (error) {
        if (combinedSignal.aborted) finalize()
        throw error
      }
      let handle
      try {
        handle = runtime.spawn({
          argv: [executable, ...argv.slice(1)],
          cwd,
          stdio: {
            stdin: 'ignore',
            stdout: { maxBytes: stdoutMaxBytes },
            stderr: { maxBytes: stderrMaxBytes },
          },
          graceMs: 5_000,
          signal: combinedSignal,
          env,
        })
      } catch (error) {
        if (combinedSignal.aborted) finalize()
        throw error
      }
      try {
        const outcome = await handle.done
        finalize()
        const stdout = handle.collected.stdout?.readFrom(0).text ?? ''
        const stderr = handle.collected.stderr?.readFrom(0).text ?? ''
        return { exitCode: outcome.exitCode, signal: outcome.signal, stdout, stderr }
      } catch (error) {
        if (combinedSignal.aborted) finalize()
        throw error
      }
    }

    // Fallback for contexts without the Harness subprocess seam.
    return await new Promise((resolve, reject) => {
      let child
      try {
        child = spawnChild(argv[0], argv.slice(1), {
          cwd,
          env: { ...process.env, ...env },
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      } catch (error) {
        reject(error)
        return
      }
      let stdout = Buffer.alloc(0)
      let stderr = Buffer.alloc(0)
      let settled = false

      const cleanup = () => {
        combinedSignal.removeEventListener('abort', onAbort)
      }
      const onAbort = () => {
        if (!child.pid) return
        if (process.platform === 'win32') {
          try {
            spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
              windowsHide: true,
              stdio: 'ignore',
            })
          } catch {
            try { child.kill() } catch { /* already gone */ }
          }
        } else {
          try { child.kill('SIGTERM') } catch { /* already gone */ }
        }
      }

      child.stdout.on('data', chunk => {
        stdout = appendTail(stdout, Buffer.from(chunk), stdoutMaxBytes)
      })
      child.stderr.on('data', chunk => {
        stderr = appendTail(stderr, Buffer.from(chunk), stderrMaxBytes)
      })
      child.on('error', error => {
        if (settled) return
        settled = true
        cleanup()
        reject(error)
      })
      child.on('close', (exitCode, exitSignal) => {
        if (settled) return
        settled = true
        cleanup()
        if (combinedSignal.aborted) {
          try {
            finalize()
          } catch (error) {
            reject(error)
            return
          }
        }
        resolve({
          exitCode,
          signal: exitSignal,
          stdout: stdout.toString('utf8'),
          stderr: stderr.toString('utf8'),
        })
      })
      if (combinedSignal.aborted) onAbort()
      else combinedSignal.addEventListener('abort', onAbort, { once: true })
    })
  } finally {
    clearTimeout(timer)
  }
}
