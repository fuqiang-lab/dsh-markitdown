<p align="center">
  <img src="./assets/readme/hero.svg" width="100%" alt="@fqiang/dsh-markitdown adds the local markitdown_convert tool to DeepSeek Harness. A host-tool call on test.epub returns Markdown headings, a link, bold text, and a bullet list. No cloud API key is required.">
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@fqiang/dsh-markitdown"><img src="https://img.shields.io/npm/v/@fqiang/dsh-markitdown?style=flat-square&labelColor=10233F&color=2B63C4" alt="npm version"></a>
  <img src="https://img.shields.io/badge/DSH-0.3.0--rc.2%20--%3E%200.4.x-2B63C4?style=flat-square&labelColor=10233F" alt="DeepSeek Harness 0.3.0-rc.2 through 0.4.x">
  <img src="https://img.shields.io/badge/MarkItDown-0.1.10-2B63C4?style=flat-square&labelColor=10233F" alt="Bundled MarkItDown 0.1.10">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-2B63C4?style=flat-square&labelColor=10233F" alt="MIT License"></a>
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#what-the-agent-gets">Tool</a> ·
  <a href="#supported-formats">Formats</a> ·
  <a href="#configuration">Configuration</a> ·
  <a href="#runtime-and-privacy">Runtime &amp; privacy</a> ·
  <a href="#development">Development</a>
</p>

**MarkItDown converter for DeepSeek Harness.** `@fqiang/dsh-markitdown` adds one Host tool, `markitdown_convert`, that turns a local PDF, Word document, presentation, spreadsheet, Outlook message, HTML page, EPUB, or other supported file into Markdown. It bundles Microsoft MarkItDown 0.1.10 and runs the conversion on this machine — no cloud API key and no document upload.

The first conversion prepares a private Python runtime and may download packages from a Python package index. After that, conversions run locally.

*Hero excerpt: real output from the bundled MarkItDown 0.1.10 runtime converting the upstream `test.epub` validation fixture — 485 characters total.*

<p>
  <a href="https://github.com/fuqiang-lab/dsh-markitdown">GitHub repository</a> ·
  <a href="https://www.npmjs.com/package/@fqiang/dsh-markitdown">npm package</a> ·
  <a href="https://github.com/fuqiang-lab/dsh-markitdown/releases">Releases</a> ·
  <a href="https://github.com/fuqiang-lab/dsh-markitdown/issues">Issues</a>
</p>

## Install

Requires DeepSeek Harness `0.3.0-rc.2` through `0.4.x`. The declared Harness range is `>=0.3.0-rc.2 <0.5.0-0` (verified on `0.3.0-rc.2` and `0.4.0-rc.1`).

1. Install the npm bundle with an agent that has the `plugin_manager` tool: install `@fqiang/dsh-markitdown@0.1.2`. Or use the DSH CLI:

   ```bash
   dsh plugin --profile <profile> add @fqiang/dsh-markitdown@0.1.2
   ```

2. Make sure the **MarkItDown converter** bundle is selected on the DSH **Plugins** page.
3. Start a new session, or continue in one where the new tool is offered, and ask the model to convert a document:
   - “Convert `reports/Q4.pdf` to Markdown.”
   - “把 `docs/notes.docx` 转成 Markdown，并保存到 `docs/notes.md`。”

No separate MarkItDown installation and no cloud API key are needed. The first conversion may take longer while the private runtime is prepared; its default 10-minute deadline includes provisioning.

For local development, point `plugin_manager`’s `install_bundle` at the absolute path of this checkout. DSH links the directory, so source edits reload through HMR. You can also preview the package contents with `npm pack --dry-run`.

## What the agent gets

The Host tool is named `markitdown_convert`. It converts one local file and returns Markdown either inline or saved to a file.

| Argument | Required | Meaning |
| --- | --- | --- |
| `path` | yes | Local file to convert. Relative paths resolve against the session working directory. Directories, URLs, and remote execution hosts are not supported. |
| `output` | no | Save the complete Markdown to this path instead of returning it inline. The parent directory must already exist. |
| `overwrite` | no | `true` allows replacing an existing `output` file. The default is `false`. The tool never writes over its input, including when the output resolves to the same file. |
| `extension` | no | Format hint such as `pdf` or `.docx`, useful when detection is ambiguous. |
| `mimeType` | no | MIME hint such as `application/pdf`. |
| `keepDataUris` | no | Keep inline `data:` image URIs in the Markdown instead of truncating them. Default: `false`. |
| `maxChars` | no | Maximum characters of inline Markdown to return (1–1,000,000). Defaults to `maxOutputChars` (60,000). An `output` file always receives the full Markdown. |

Example arguments:

```json
{ "path": "docs/report.pdf" }
```

```json
{ "path": "docs/report.pdf", "output": "docs/report.md" }
```

An inline result is the Markdown itself, capped at `maxChars`; if it was truncated, MarkItDown appends a note telling the model to rerun with `output` for the complete document. A saved result returns a short receipt with the output path, character count, MarkItDown version, and title when available. Missing files, an existing output without `overwrite`, unsupported inputs, and sandbox refusals become ordinary tool errors rather than ending the turn.

### Real output

The bundled runtime converted the upstream `test.epub` fixture to 485 characters. An excerpt of the Markdown returned by the tool:

```markdown
**Title:** Test EPUB Document
**Authors:** Test Author

## Test EPUB Document

1. [Chapter 1](chap_1.xhtml)
2. [Chapter 2](chap_2.xhtml)

# Chapter 1: Test Content

This is a **test** paragraph with some formatting.

It includes:

* A bullet point
* Another point
```

## Supported formats

| Group | Formats |
| --- | --- |
| Documents | PDF, Word (`.docx`), PowerPoint (`.pptx`), Excel (`.xlsx`, `.xls`), Outlook (`.msg`) |
| Web & books | HTML, EPUB, RSS/Atom feeds |
| Data & text | CSV, JSON, JSONL, XML, Jupyter notebooks (`.ipynb`), plain text, Markdown |
| Archives | ZIP archives; supported members are converted recursively |

The managed runtime installs the bundled MarkItDown 0.1.10 wheel with these optional extras: `pdf`, `docx`, `pptx`, `xlsx`, `xls`, and `outlook`. The remaining formats use built-in core converters and need no extra packages.

Not included in the managed runtime:

- Audio transcription, YouTube transcription, and Azure Document Intelligence / Content Understanding cloud converters
- Third-party MarkItDown converter plugins
- OCR or LLM image captioning

Unsupported formats return an ordinary tool error. Images and scanned-only PDFs with no extractable text can finish with empty Markdown; the tool reports that no Markdown text was produced instead of fabricating content.

## Configuration

Defaults live in [`cordis.patch.yml`](cordis.patch.yml). Override the `markitdown` row in your profile patch; all keys are optional.

| Key | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | Set `false` to skip registering the tool without removing the package. |
| `pythonPath` | `null` | Absolute path or PATH command for a Python 3.10+ interpreter that already has the `markitdown` package installed. When set, this interpreter is used directly and no managed runtime is created. |
| `runtimeDir` | `null` | Directory for the private `venv`, runtime marker, and `install.log`. `null` means `DSH_HOME/markitdown`. |
| `autoInstall` | `true` | When `false`, an existing managed runtime or `pythonPath` still works, but the plugin never starts an installation. |
| `indexUrl` | `null` | Package index URL for installs (`https://…/simple`). When `null`, the plugin tries the default index (normally PyPI) for up to 3 minutes, then retries once on `https://mirrors.ustc.edu.cn/pypi/simple` unless a pip/uv index environment variable is set. An explicit URL uses only that index. |
| `timeoutMs` | `600000` | Deadline in milliseconds for each tool call, including first-run provisioning. Range: 1,000–3,600,000. |
| `maxOutputChars` | `60000` | Default inline Markdown character cap. Range: 1,000–1,000,000. |

If the bundled wheel or installed extras change in a later plugin release, the runtime signature no longer matches and the next conversion updates the private environment before converting.

## Runtime and privacy

You do not need to install MarkItDown yourself. On the first conversion, the plugin prepares a private runtime:

1. **Choose a Python.** It prefers the DeepSeek Harness Desktop bundled Python (normally 3.12) under `DSH_HOME/dsh-runtimes/*/dependencies/python`, then a Python 3.10–3.14 executable on `PATH`. If neither is usable and `uv` is available, `uv` can create the environment with its own Python 3.12.
2. **Create the environment.** It creates a private virtual environment at `DSH_HOME/markitdown/venv` (`~/.dsh/markitdown/venv` when `DSH_HOME` is unset) and installs the bundled MarkItDown wheel plus the extras listed above, using `uv pip` when `uv` is on `PATH`, otherwise the environment’s `pip`.
3. **Convert locally.** The Host starts the bundled Python runner as a child process. The runner calls MarkItDown with `enable_plugins=False`, so cloud converters and third-party converter plugins are not loaded.

- **Document privacy:** document contents are read from the local disk and never uploaded by the plugin. The only network use on a normal conversion is the one-time package installation or a runtime rebuild.
- **Package-index fallback:** with `indexUrl: null` and no pip/uv index environment variables set, the default index gets up to 180 seconds before the single USTC mirror fallback. Set `indexUrl` to pin one trusted index, or set `autoInstall: false` to forbid installs.
- **Output sandbox:** saving to `output` goes through DSH’s filesystem service and the session’s sandbox policy. A confined or read-only session may refuse writes outside its allowed roots. Returning Markdown inline performs no workspace writes.
- **Cancellation:** the child process runs through DSH’s subprocess service when available, and is terminated when the tool call is aborted or its `timeoutMs` deadline expires. Plain Node child-process handling is the fallback outside that service.
- **Install log:** dependency installation output is appended to `DSH_HOME/markitdown/install.log` for diagnosis. It contains no document content.
- **No usable Python:** if no supported Python is found, the error explains how to install Python 3.10–3.14 or `uv`, or how to set `pythonPath`.

## Development

The package has no Node dependencies and no install scripts. Its runtime is plain ESM plus a Python runner, a bundled wheel, locale JSON, and the icon. Published metadata declares `engines.dsh = ">=0.3.0-rc.2 <0.5.0-0"` and `engines.node = "^22.19.0 || >=24.0.0"`.

```powershell
# Check the JavaScript sources.
node --check index.js
node --check src/config.js
node --check src/process.js
node --check src/python-env.js

# Build the bundled MarkItDown wheel from the sibling source snapshot.
uv build ..\packages\markitdown --wheel --out-dir vendor

# Preview the npm package contents.
npm pack --dry-run
```

To exercise the bundled runner without DSH, using an already prepared private runtime:

```powershell
& "$env:USERPROFILE\.dsh\markitdown\venv\Scripts\python.exe" python\runner.py `
  --input ..\packages\markitdown\tests\test_files\test.pdf `
  --result result.json --markdown-out output.md
```

## License and attribution

The plugin code is MIT licensed; see [`LICENSE`](LICENSE). The bundled wheel is built from Microsoft MarkItDown and remains under its MIT license; see [`vendor/MARKITDOWN-LICENSE.txt`](vendor/MARKITDOWN-LICENSE.txt) and the upstream [project](https://github.com/microsoft/markitdown). The icon is original artwork for this plugin.

## Contributing

Issues and pull requests are welcome at [fuqiang-lab/dsh-markitdown](https://github.com/fuqiang-lab/dsh-markitdown). Please do not include private documents in bug reports; a minimal synthetic example is more useful.
