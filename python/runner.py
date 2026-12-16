"""Convert one local file with Microsoft MarkItDown and write JSON metadata.

Invoked by the DeepSeek Harness plugin as:
    <python> runner.py --input FILE --result META.json --markdown-out OUTPUT.md
                     [--extension .pdf] [--mime-type application/pdf]
                     [--keep-data-uris]

The Markdown itself goes to the requested output file so the tool result is
not limited by stdout encoding or pipe buffering. Metadata is UTF-8 JSON:
    {"ok": true, "markdownChars": 123, "title": "...", "version": "0.1.10"}
or, on failure:
    {"ok": false, "error": {"type": "...", "message": "...", "traceback": "..."}}
"""

from __future__ import annotations

import argparse
import json
import sys
import traceback
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Convert a local file to Markdown with MarkItDown.")
    parser.add_argument("--input", required=True)
    parser.add_argument("--result", required=True)
    parser.add_argument("--markdown-out", required=True)
    parser.add_argument("--extension", default=None)
    parser.add_argument("--mime-type", default=None)
    parser.add_argument("--keep-data-uris", action="store_true")
    return parser.parse_args()


def write_result(path: str, payload: dict) -> None:
    Path(path).write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")


def convert(args: argparse.Namespace) -> dict:
    from markitdown import MarkItDown, StreamInfo

    stream_info = None
    extension = args.extension
    if extension is not None:
        extension = extension.strip().lower()
        if extension and not extension.startswith("."):
            extension = "." + extension
        extension = extension or None
    mime_type = args.mime_type.strip() if isinstance(args.mime_type, str) else None
    mime_type = mime_type or None
    if extension is not None or mime_type is not None:
        stream_info = StreamInfo(extension=extension, mimetype=mime_type)

    converter = MarkItDown(enable_plugins=False)
    result = converter.convert(
        Path(args.input),
        stream_info=stream_info,
        keep_data_uris=bool(args.keep_data_uris),
    )
    markdown = result.markdown or ""
    # Write the exact Markdown string (LF newlines) rather than Windows' text
    # mode CRLF translation, so reported character counts stay consistent.
    Path(args.markdown_out).write_bytes(markdown.encode("utf-8"))
    try:
        installed_version = version("markitdown")
    except PackageNotFoundError:
        installed_version = "unknown"
    return {
        "ok": True,
        "markdownChars": len(markdown),
        "title": result.title,
        "version": installed_version,
        "python": sys.version.split()[0],
    }


def main() -> int:
    args = parse_args()
    try:
        payload = convert(args)
    except BaseException as error:  # Report converter failures to the tool, not as a crashed child.
        if isinstance(error, (KeyboardInterrupt, SystemExit)):
            raise
        payload = {
            "ok": False,
            "error": {
                "type": type(error).__name__,
                "message": str(error),
                "traceback": traceback.format_exc(limit=20),
            },
        }
    try:
        write_result(args.result, payload)
    except Exception as error:  # pragma: no cover - metadata write failures are reported by the parent
        print(f"markitdown runner: could not write result: {error}", file=sys.stderr)
        return 2
    return 0 if payload.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())
