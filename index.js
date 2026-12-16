/**
 * @fqiang/dsh-markitdown — local MarkItDown conversion for DeepSeek Harness.
 *
 * Registers `markitdown_convert`, which converts one local file to Markdown
 * with the MarkItDown wheel vendored in this package. On first use the plugin
 * creates a private Python environment under DSH_HOME/markitdown and installs
 * the wheel plus its common optional converter dependencies from PyPI. Files
 * are parsed locally; no document content leaves the machine.
 */

import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import { resolveConfig } from './src/config.js'
import { runProcess } from './src/process.js'
import { ensureRuntime } from './src/python-env.js'

export const name = 'markitdown'

/** The tool registry is required; filesystem, working directory, sandbox policy
 * and subprocess are optional and resolved on demand for portability. */
export const inject = ['tools']

const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url))
const RUNNER = path.join(PLUGIN_DIR, 'python', 'runner.py')

const TOOL_NAME = 'markitdown_convert'

const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['source', 'totalChars', 'truncated', 'markitdownVersion'],
  properties: {
    source: { type: 'string', description: 'Absolute path of the converted input file.' },
    markdown: { type: 'string', description: 'Converted Markdown, possibly truncated; absent when saved to output.' },
    output: { type: 'string', description: 'Absolute path of the Markdown file when output was requested.' },
    totalChars: { type: 'integer', description: 'Full Markdown length in characters before any inline truncation.' },
    truncated: { type: 'boolean', description: 'Whether inline Markdown was truncated.' },
    title: { type: 'string', description: 'Document title reported by MarkItDown, when present.' },
    markitdownVersion: { type: 'string', description: 'Version of the MarkItDown package that performed the conversion.' },
  },
}

const PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['path'],
  properties: {
    path: {
      type: 'string',
      description: 'Local file to convert. Relative paths resolve against the session working directory.',
    },
    output: {
      type: 'string',
      description: 'Optional path for saving the complete Markdown to a file instead of returning it inline. Parent directory must exist. Relative paths resolve against the session working directory.',
    },
    overwrite: {
      type: 'boolean',
      description: 'Set true to allow replacing an existing output file. Defaults to false.',
    },
    extension: {
      type: 'string',
      description: 'Optional file extension hint such as ".pdf" or "docx" when content detection is ambiguous.',
    },
    mimeType: {
      type: 'string',
      description: 'Optional MIME type hint such as "application/pdf" when content detection is ambiguous.',
    },
    keepDataUris: {
      type: 'boolean',
      description: 'Keep inline data: URIs for embedded images instead of truncating them. Defaults to false.',
    },
    maxChars: {
      type: 'integer',
      description: 'Maximum characters of inline Markdown to return (1–1000000). Output files always receive the full document.',
    },
  },
}

function toolError(message, code = 'MARKITDOWN_ERROR') {
  const error = new Error(message)
  error.name = 'MarkItDownToolError'
  error.code = code
  return error
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function validateArgs(raw, defaultMaxChars) {
  if (!isRecord(raw)) throw toolError('markitdown_convert expects an object with a "path" argument.', 'MARKITDOWN_INVALID_ARGS')
  const allowed = new Set(['path', 'output', 'overwrite', 'extension', 'mimeType', 'keepDataUris', 'maxChars'])
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) throw toolError(`Unknown argument "${key}". Supported arguments: ${[...allowed].join(', ')}.`, 'MARKITDOWN_INVALID_ARGS')
  }
  if (typeof raw.path !== 'string' || raw.path.trim().length === 0) {
    throw toolError('"path" must be a non-empty string naming a local file.', 'MARKITDOWN_INVALID_ARGS')
  }
  let output
  if (raw.output !== undefined) {
    if (typeof raw.output !== 'string' || raw.output.trim().length === 0) {
      throw toolError('"output" must be a non-empty string path when provided.', 'MARKITDOWN_INVALID_ARGS')
    }
    output = raw.output.trim()
  }
  if (raw.overwrite !== undefined && typeof raw.overwrite !== 'boolean') {
    throw toolError('"overwrite" must be a boolean.', 'MARKITDOWN_INVALID_ARGS')
  }
  let extension
  if (raw.extension !== undefined) {
    if (typeof raw.extension !== 'string') throw toolError('"extension" must be a string.', 'MARKITDOWN_INVALID_ARGS')
    const cleaned = raw.extension.trim().toLowerCase().replace(/^\.+/, '')
    if (cleaned.length > 0) {
      if (!/^[a-z0-9][a-z0-9._+-]*$/.test(cleaned)) {
        throw toolError('"extension" must look like "pdf" or ".pdf".', 'MARKITDOWN_INVALID_ARGS')
      }
      extension = `.${cleaned}`
    }
  }
  let mimeType
  if (raw.mimeType !== undefined) {
    if (typeof raw.mimeType !== 'string') throw toolError('"mimeType" must be a string.', 'MARKITDOWN_INVALID_ARGS')
    const cleaned = raw.mimeType.trim()
    if (cleaned.length > 0) {
      if (!/^[^\s/]+\/[^\s/]+$/.test(cleaned)) {
        throw toolError('"mimeType" must look like "type/subtype", e.g. "application/pdf".', 'MARKITDOWN_INVALID_ARGS')
      }
      mimeType = cleaned
    }
  }
  if (raw.keepDataUris !== undefined && typeof raw.keepDataUris !== 'boolean') {
    throw toolError('"keepDataUris" must be a boolean.', 'MARKITDOWN_INVALID_ARGS')
  }
  let maxChars = defaultMaxChars
  if (raw.maxChars !== undefined) {
    if (!Number.isInteger(raw.maxChars) || raw.maxChars < 1 || raw.maxChars > 1_000_000) {
      throw toolError('"maxChars" must be an integer between 1 and 1000000.', 'MARKITDOWN_INVALID_ARGS')
    }
    maxChars = raw.maxChars
  }
  return {
    path: raw.path.trim(),
    output,
    overwrite: raw.overwrite === true,
    extension,
    mimeType,
    keepDataUris: raw.keepDataUris === true,
    maxChars,
  }
}

function samePath(left, right) {
  return process.platform === 'win32'
    ? left.toLowerCase() === right.toLowerCase()
    : left === right
}

function tail(text, limit) {
  const value = String(text ?? '').trim()
  return value.length > limit ? value.slice(value.length - limit) : value
}

function codePointPrefix(text, maxChars) {
  let count = 0
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) index++
    }
    count++
    if (count === maxChars) return text.slice(0, index + 1)
  }
  return text
}

async function resolveWorkingDirectory(ctx, exec) {
  let cwd = process.cwd()
  if (!exec.agent) return cwd
  const workingDirectory = typeof ctx.get === 'function' ? ctx.get('workingDirectory') : undefined
  if (workingDirectory && typeof workingDirectory.ensure === 'function') {
    cwd = await workingDirectory.ensure(exec.agent, exec.signal)
  } else if (typeof exec.agent.session?.header?.cwd === 'string') {
    cwd = exec.agent.session.header.cwd
  }
  return path.resolve(cwd)
}

async function readJsonFile(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'))
  } catch {
    return null
  }
}

async function writeMarkdownOutput(ctx, exec, { outputAbs, markdown, overwrite, cwd }) {
  const fileSystem = typeof ctx.get === 'function' ? ctx.get('fs') : undefined
  if (fileSystem && typeof fileSystem.resolve === 'function' && typeof fileSystem.writeText === 'function') {
    let policy
    const sandboxPolicy = typeof ctx.get === 'function' ? ctx.get('sandboxPolicy') : undefined
    if (sandboxPolicy && typeof sandboxPolicy.resolve === 'function') {
      policy = sandboxPolicy.resolve(exec.agent?.session ? { session: exec.agent.session } : {})
    }
    const target = await fileSystem.resolve(outputAbs, { cwd, signal: exec.signal })
    await fileSystem.writeText(target, markdown, undefined, exec.signal, policy)
    return
  }
  await fs.writeFile(outputAbs, markdown, {
    encoding: 'utf8',
    signal: exec.signal,
    flag: overwrite ? 'w' : 'wx',
  })
}

function renderOutput(_args, value) {
  if (value.output) {
    const lines = [
      `Converted ${value.source} to Markdown and saved it to ${value.output} (${value.totalChars} characters, MarkItDown ${value.markitdownVersion}).`,
    ]
    if (value.title) lines.push(`Title: ${value.title}`)
    return [{ type: 'text', text: lines.join('\n') }]
  }
  let text = value.markdown ?? ''
  if (value.truncated) {
    text += `\n\n[MarkItDown ${value.markitdownVersion}: output truncated; showing ${[...value.markdown].length} of ${value.totalChars} characters. Call markitdown_convert again with "output" to save the complete Markdown.]`
  }
  if (text.length === 0) text = `(MarkItDown ${value.markitdownVersion} produced no Markdown text for ${value.source}.)`
  return [{ type: 'text', text }]
}

/**
 * @param {object} ctx Cordis context
 * @param {object} rawConfig row configuration
 */
export function apply(ctx, rawConfig) {
  const logger = ctx.logger ?? console
  const { config, warnings } = resolveConfig(rawConfig)
  for (const warning of warnings) logger.warn?.(`markitdown: ${warning}`)
  if (!config.enabled) {
    logger.info?.('markitdown: disabled by config')
    return
  }

  const definition = {
    name: TOOL_NAME,
    description: [
      'Convert a local document to Markdown with Microsoft MarkItDown running on this machine.',
      'Works with PDF, DOCX, PPTX, XLSX/XLS, Outlook MSG, HTML, EPUB, CSV, JSON, XML, Jupyter notebooks, plain text and ZIP archives; format support is detected automatically or may be hinted with extension/mimeType.',
      'Use this instead of reading raw document bytes when the task needs a document\'s text or structure as Markdown.',
      'Returns Markdown inline (bounded by maxChars) or saves the complete Markdown to output.',
      'Files are processed locally without sending their contents anywhere. The first conversion on a machine may download a private Python environment\'s packages from PyPI.',
    ].join(' '),
    parameters: PARAMETERS,
    output: {
      schema: OUTPUT_SCHEMA,
      render: renderOutput,
    },
    timeoutMs: config.timeoutMs,
    async execute(rawArgs, exec) {
      const args = validateArgs(rawArgs, config.maxOutputChars)
      const cwd = await resolveWorkingDirectory(ctx, exec)
      const sourceAbs = path.resolve(cwd, args.path)

      let sourceInfo
      try {
        sourceInfo = await fs.stat(sourceAbs)
      } catch (error) {
        if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') {
          throw toolError(`Input file not found: ${sourceAbs}`, 'MARKITDOWN_INPUT_NOT_FOUND')
        }
        throw toolError(`Cannot read input file ${sourceAbs}: ${error instanceof Error ? error.message : String(error)}`, 'MARKITDOWN_INPUT_UNREADABLE')
      }
      if (!sourceInfo.isFile()) {
        throw toolError(`Input path is not a regular file: ${sourceAbs}`, 'MARKITDOWN_INPUT_NOT_FILE')
      }

      let outputAbs
      if (args.output !== undefined) {
        outputAbs = path.resolve(cwd, args.output)
        if (samePath(sourceAbs, outputAbs)) {
          throw toolError('The output path must be different from the input path.', 'MARKITDOWN_INVALID_OUTPUT')
        }
        let outputInfo
        try {
          outputInfo = await fs.stat(outputAbs)
        } catch (error) {
          if (error?.code !== 'ENOENT') {
            throw toolError(`Cannot inspect output path ${outputAbs}: ${error instanceof Error ? error.message : String(error)}`, 'MARKITDOWN_INVALID_OUTPUT')
          }
        }
        if (outputInfo) {
          if (!outputInfo.isFile()) throw toolError(`Output path exists but is not a regular file: ${outputAbs}`, 'MARKITDOWN_INVALID_OUTPUT')
          if (!args.overwrite) {
            throw toolError(`Output file already exists: ${outputAbs}. Pass overwrite: true to replace it.`, 'MARKITDOWN_OUTPUT_EXISTS')
          }
          const [sourceReal, outputReal] = await Promise.all([fs.realpath(sourceAbs), fs.realpath(outputAbs)])
          if (samePath(sourceReal, outputReal)) {
            throw toolError('The output path resolves to the same file as the input; refusing to overwrite the source document.', 'MARKITDOWN_INVALID_OUTPUT')
          }
        }
        let parentInfo
        try {
          parentInfo = await fs.stat(path.dirname(outputAbs))
        } catch {
          throw toolError(`Output directory does not exist: ${path.dirname(outputAbs)}`, 'MARKITDOWN_INVALID_OUTPUT')
        }
        if (!parentInfo.isDirectory()) {
          throw toolError(`Output parent is not a directory: ${path.dirname(outputAbs)}`, 'MARKITDOWN_INVALID_OUTPUT')
        }
      }

      const runtime = await ensureRuntime(ctx, { config, signal: exec.signal, logger })

      const scratchRoot = path.join(os.tmpdir(), 'dsh-markitdown')
      await fs.mkdir(scratchRoot, { recursive: true })
      const scratchDir = await fs.mkdtemp(path.join(scratchRoot, `run-${randomUUID().slice(0, 8)}-`))
      try {
        const resultFile = path.join(scratchDir, 'result.json')
        const markdownFile = path.join(scratchDir, 'output.md')
        const argv = [
          runtime.python, RUNNER,
          '--input', sourceAbs,
          '--result', resultFile,
          '--markdown-out', markdownFile,
        ]
        if (args.extension) argv.push('--extension', args.extension)
        if (args.mimeType) argv.push('--mime-type', args.mimeType)
        if (args.keepDataUris) argv.push('--keep-data-uris')

        const processResult = await runProcess(ctx, {
          argv,
          cwd: runtime.runtimeDir ?? os.tmpdir(),
          env: { PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', PYTHONUNBUFFERED: '1' },
          signal: exec.signal,
          timeoutMs: config.timeoutMs,
          label: 'MarkItDown conversion',
          stdoutMaxBytes: 64 * 1024,
          stderrMaxBytes: 256 * 1024,
        })

        const metadata = await readJsonFile(resultFile)
        if (!metadata?.ok) {
          if (metadata?.error?.traceback) logger.debug?.(`markitdown: conversion traceback\n${metadata.error.traceback}`)
          const detail = typeof metadata?.error?.message === 'string' && metadata.error.message.trim().length > 0
            ? metadata.error.message.trim()
            : tail(processResult.stderr || processResult.stdout, 1200)
          const type = typeof metadata?.error?.type === 'string' ? `${metadata.error.type}: ` : ''
          throw toolError(
            `Could not convert ${sourceAbs}: ${type}${detail || `MarkItDown exited with code ${processResult.exitCode ?? 'unknown'}.`}`,
            'MARKITDOWN_CONVERSION_FAILED',
          )
        }

        const markdown = await fs.readFile(markdownFile, 'utf8')
        const totalChars = Number.isInteger(metadata.markdownChars) ? metadata.markdownChars : markdown.length
        const version = typeof metadata.version === 'string' && metadata.version.length > 0
          ? metadata.version
          : runtime.markitdownVersion
        const value = {
          source: sourceAbs,
          totalChars,
          truncated: false,
          markitdownVersion: version,
        }
        if (typeof metadata.title === 'string' && metadata.title.length > 0) value.title = metadata.title

        if (outputAbs !== undefined) {
          try {
            await writeMarkdownOutput(ctx, exec, { outputAbs, markdown, overwrite: args.overwrite, cwd })
          } catch (error) {
            if (error?.code === 'EEXIST' || error?.code === 'FS_STALE_VERSION' || error?.code === 'FS_SANDBOX_DENIED') {
              throw toolError(`Could not write output file ${outputAbs}: ${error instanceof Error ? error.message : String(error)}`, error.code)
            }
            throw toolError(`Could not write output file ${outputAbs}: ${error instanceof Error ? error.message : String(error)}`, 'MARKITDOWN_OUTPUT_WRITE_FAILED')
          }
          value.output = outputAbs
        } else {
          const truncated = totalChars > args.maxChars
          value.markdown = truncated ? codePointPrefix(markdown, args.maxChars) : markdown
          value.truncated = truncated
        }
        return value
      } finally {
        await fs.rm(scratchDir, { recursive: true, force: true }).catch(() => {})
      }
    },
  }

  ctx.effect(() => ctx.tools.register(definition), 'markitdown: markitdown_convert tool')
  logger.info?.('markitdown: markitdown_convert tool registered')
}
