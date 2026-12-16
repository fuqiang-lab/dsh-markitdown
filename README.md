# @fqiang/dsh-markitdown

Local [Microsoft MarkItDown](https://github.com/microsoft/markitdown) document conversion for DeepSeek Harness (DSH).

[GitHub repository](https://github.com/fuqiang-lab/dsh-markitdown) · [npm package](https://www.npmjs.com/package/@fqiang/dsh-markitdown) · [Releases](https://github.com/fuqiang-lab/dsh-markitdown/releases)

安装后，DSH 获得 `markitdown_convert` 工具：把本机的 PDF、Word、PowerPoint、Excel、Outlook、HTML、EPUB 等文件转成 Markdown。文档在本机解析，不上传到云端。首次转换会自动准备一个插件私有的 Python 运行环境（从 PyPI 下载依赖，需要网络）。

## Install

Requirements: DeepSeek Harness `0.3.0-rc.2` or a compatible `0.3.x` release.

- Through an agent that has the `plugin_manager` tool: install the bundle `@fqiang/dsh-markitdown` (published on npm).
- Or from a shell: `dsh plugin --profile <profile> add @fqiang/dsh-markitdown@0.1.1`, then make sure the **MarkItDown converter** bundle is selected on the DSH **Plugins** page.
- For local development from a checkout of this directory, point `plugin_manager`’s `install_bundle` at the absolute directory; DSH links the directory, so edits reload through HMR.

After installation, start a new session (or continue in one where the new tool is offered) and ask the model to convert a document, for example “把 report.pdf 转成 Markdown”. No cloud API key is needed.

## What the tool does

`markitdown_convert` converts one local file and returns Markdown:

| Argument | Required | Meaning |
|---|---|---|
| `path` | yes | Local file to convert. Relative paths resolve against the session working directory. Directories, URLs and remote execution hosts are not supported. |
| `output` | no | Save the complete Markdown to this path (parent directory must exist) instead of returning it inline. |
| `overwrite` | no | `true` allows replacing an existing `output` file; default `false` refuses to overwrite. The tool never writes over its input. |
| `extension` | no | File format hint such as `pdf` or `.docx`, useful when detection is ambiguous. |
| `mimeType` | no | MIME hint such as `application/pdf`. |
| `keepDataUris` | no | Keep inline `data:` URIs for images in the Markdown instead of truncating them. Default `false`. |
| `maxChars` | no | Inline result cap. Defaults to `maxOutputChars` (60000). An `output` file always receives the full Markdown. |

The result is either the Markdown itself or a short receipt naming the saved file. A truncated inline result ends with a note telling the model to rerun with `output` for the full text. Errors (missing file, existing output without `overwrite`, unsupported input, sandbox refusal) become ordinary tool errors and do not end the turn.

Example arguments:

```json
{ "path": "docs/report.pdf" }
```

```json
{ "path": "docs/report.pdf", "output": "docs/report.md" }
```

### Formats

The plugin vendors the wheel built from the MarkItDown `0.1.10` source in the parent repository. A managed runtime installs these optional extras with it:

- `pdf` — PDF text/layout extraction (pdfminer.six, pdfplumber)
- `docx` — Word documents (mammoth, lxml)
- `pptx` — PowerPoint presentations (python-pptx)
- `xlsx` / `xls` — Excel workbooks (pandas, openpyxl, xlrd)
- `outlook` — Outlook `.msg` messages (olefile)

Built-in core converters need no extra packages: HTML, CSV, JSON, XML, EPUB, Jupyter notebooks, plain text, RSS, ZIP archives, and more.

Not included in the managed runtime: audio transcription (`pydub`, `SpeechRecognition`, which also needs a transcription backend), YouTube transcription, and Azure Document Intelligence / Content Understanding cloud converters. Third-party MarkItDown plugins are not loaded. Unsupported or scanned-only images return an ordinary conversion error rather than fabricating text.

## Runtime and privacy

You do not need to install MarkItDown yourself. On first conversion the plugin chooses a Python in this order:

1. The DeepSeek Harness Desktop bundled Python (normally 3.12) under `DSH_HOME/dsh-runtimes/*/dependencies/python`.
2. A Python 3.10–3.14 executable on `PATH`.
3. If neither exists, `uv` on `PATH`, which can provide its own Python 3.12.

It then creates a private virtual environment at `DSH_HOME/markitdown/venv` (`~/.dsh/markitdown/venv` when `DSH_HOME` is unset) and installs the bundled wheel plus the extras listed above with `uv pip` when available, otherwise the venv’s `pip`.

- **Network use:** only the first conversion (or a runtime rebuild/upgrade) contacts a Python package index to download dependencies. With the default `indexUrl: null` it tries PyPI first and falls back to the USTC PyPI mirror if PyPI fails or is too slow; set `indexUrl` explicitly to pin a single trusted index. Document contents are never sent during conversion. The plugin disables MarkItDown’s cloud converters and third-party converter plugins.
- **Local files:** the converter runs as a child of the local DSH Host and reads the input from the local disk. The tool is intended for local sessions, not SSH/remote execution hosts; it does not upload files.
- **Output sandbox:** saving to `output` goes through DSH’s filesystem service with the session’s sandbox policy, so a read-only or confined session can refuse writes outside its allowed roots. Returning Markdown inline performs no workspace writes.
- **Cancellation:** the child process is managed by DSH’s subprocess service and is terminated when the tool call is aborted or its `timeoutMs` budget expires.
- **Install log:** dependency installation output is appended to `DSH_HOME/markitdown/install.log` for diagnosis. It contains no document content.

On a first run with no usable Python, the error explains how to install Python 3.10–3.14 or `uv`, or how to set `pythonPath`. A machine without Python and without network access cannot complete automatic provisioning.

## Configuration

Defaults are written in the bundle’s `cordis.patch.yml`; override the `markitdown` row in your profile patch. All keys are optional.

| Key | Default | Meaning |
|---|---|---|
| `enabled` | `true` | Set `false` to skip registering the tool without removing the package. |
| `pythonPath` | `null` | Absolute path (or PATH command) to an external Python 3.10+ interpreter that already has the `markitdown` package installed. When set, the plugin uses it directly and does not create a managed runtime. |
| `runtimeDir` | `null` | Directory for the private `venv`, runtime marker and `install.log`. `null` means `DSH_HOME/markitdown`. |
| `autoInstall` | `true` | When `false`, an already installed managed runtime or `pythonPath` still works, but the plugin never starts an installation. |
| `indexUrl` | `null` | Python package index URL for installs (`https://…/simple`). When `null`, the plugin tries the environment’s default index (PyPI) for up to 3 minutes, then retries once on `https://mirrors.ustc.edu.cn/pypi/simple` unless `pip`/`uv` index environment variables are set. Set a URL to use only that index. |
| `timeoutMs` | `600000` | Deadline in milliseconds for each tool call, including first-run provisioning. Range 1000–3600000. |
| `maxOutputChars` | `60000` | Default inline Markdown character cap. Range 1000–1000000. |

If the bundled wheel or extras change in a later plugin release, the runtime marker’s signature no longer matches and the next conversion updates the private environment before converting.

## Development

```powershell
# Validate syntax of the Host plugin
node --check index.js
node --check src/python-env.js

# Build the MarkItDown wheel from the parent repository snapshot
uv build ..\packages\markitdown --wheel --out-dir vendor

# Preview the npm package contents
npm pack --dry-run
```

The package has no Node dependencies and no install scripts. Its files are plain ESM plus the Python runner, wheel, locale JSON and icon. `engines.dsh` declares the verified Harness range `^0.3.0-rc.2`.

To test the converter without DSH, point the private runtime’s Python at the bundled runner:

```powershell
& "$env:DSH_HOME\markitdown\venv\Scripts\python.exe" python\runner.py `
  --input ..\packages\markitdown\tests\test_files\test.pdf `
  --result result.json --markdown-out output.md
```

## License and attribution

The plugin code is MIT licensed; see [LICENSE](LICENSE). The bundled wheel is built from Microsoft MarkItDown and remains under its MIT license; see [vendor/MARKITDOWN-LICENSE.txt](vendor/MARKITDOWN-LICENSE.txt) and the upstream [project](https://github.com/microsoft/markitdown). The icon is original artwork for this plugin.

## Contributing

Issues and pull requests are welcome at [fuqiang-lab/dsh-markitdown](https://github.com/fuqiang-lab/dsh-markitdown). Please do not include private documents in bug reports; a minimal synthetic example is more useful.
