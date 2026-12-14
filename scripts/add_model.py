#!/usr/bin/env python3
"""Add a model to config/models.yaml — no code changes, ever.

Examples:
    python scripts/add_model.py --name my-gpt --type openai_compat \
        --model gpt-4o-mini --key-env OPENAI_API_KEY
    python scripts/add_model.py --name local-llm --type openai_compat \
        --model llama3-70b --base-url http://localhost:11434/v1 \
        --key-env OLLAMA_API_KEY
    python scripts/add_model.py --list
    python scripts/add_model.py --remove my-gpt

The API key itself never goes into yaml — only the NAME of the env var.
Put the key in .env (gitignored).
"""

from __future__ import annotations

import argparse
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from llm_side.registry import (  # noqa: E402
    ENV_FILE,
    SUPPORTED_TYPES,
    active_models,
    registry_path,
)


def _escape(v: str) -> str:
    return '"' + str(v).replace('"', '\\"') + '"'


def add_entry(args: argparse.Namespace) -> int:
    path = registry_path()
    if args.type not in SUPPORTED_TYPES:
        print(f"error: type must be one of {sorted(SUPPORTED_TYPES)}",
              file=sys.stderr)
        return 2

    existing = active_models(path)
    if any(e["name"] == args.name for e in existing):
        print(f"error: model {args.name!r} already exists (use --remove first)",
              file=sys.stderr)
        return 2

    lines = [
        f"  - name: {_escape(args.name)}",
        f"    type: {_escape(args.type)}",
        f"    model: {_escape(args.model or args.name)}",
    ]
    if args.base_url:
        lines.append(f"    base_url: {_escape(args.base_url)}")
    if args.key_env:
        lines.append(f"    key_env: {_escape(args.key_env)}")
    lines.append(f"    temperature: {args.temperature}")
    lines.append(f"    max_tokens: {args.max_tokens}")
    lines.append(f"    timeout_s: {args.timeout}")
    lines.append("    enabled: true")
    block = "\n".join(lines) + "\n"

    with open(path, "r", encoding="utf-8") as f:
        text = f.read()

    if re.search(r"(?m)^models:\s*\[\s*\]\s*$", text):
        text = re.sub(r"(?m)^models:\s*\[\s*\]\s*$", "models:\n" + block,
                      text, count=1)
    elif re.search(r"(?m)^models:\s*$", text):
        text = re.sub(r"(?m)^models:\s*$", "models:\n" + block, text, count=1)
    else:
        text = text.rstrip("\n") + "\n\nmodels:\n" + block

    with open(path, "w", encoding="utf-8") as f:
        f.write(text)

    print(f"added model {args.name!r} to {path}")
    if args.type in ("openai_compat", "anthropic"):
        key_env = args.key_env or ("OPENAI_API_KEY" if args.type == "openai_compat"
                                   else "ANTHROPIC_API_KEY")
        hint = f"{key_env}=...  # paste your real key"
        if os.path.exists(ENV_FILE):
            with open(ENV_FILE, "r", encoding="utf-8") as f:
                has = any(l.strip().startswith(key_env + "=") for l in f)
        else:
            has = False
        if has:
            print(f"  key env {key_env} already present in .env ✓")
        else:
            print(f"  TODO: add to {ENV_FILE} ->  {hint}")
    print("  no code changes required — restart the bot to pick it up.")
    return 0


def remove_entry(name: str) -> int:
    path = registry_path()
    with open(path, "r", encoding="utf-8") as f:
        text = f.read()
    # remove the block starting at the matching "  - name: ..." line
    pat = re.compile(
        rf"(?ms)^[ \t]*-[ \t]*name:[ \t]*[\"']?{re.escape(name)}[\"']?[ \t]*\n"
        r"(?:(?!^[ \t]*-[ \t]*name:).*(?:\n|$))*"
    )
    new, n = pat.subn("", text, count=1)
    if not n:
        print(f"error: model {name!r} not found", file=sys.stderr)
        return 2
    with open(path, "w", encoding="utf-8") as f:
        f.write(new)
    print(f"removed model {name!r} from {path}")
    return 0


def list_entries() -> int:
    path = registry_path()
    print(f"registry: {path}")
    act = active_models(path)
    if not act:
        print("  (zero active models — as shipped)")
    for e in act:
        print(f"  - {e['name']}  type={e.get('type')}  "
              f"model={e.get('model')}  enabled={e.get('enabled', True)}")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--name")
    ap.add_argument("--type", choices=sorted(SUPPORTED_TYPES))
    ap.add_argument("--model", help="provider model id (default: --name)")
    ap.add_argument("--base-url")
    ap.add_argument("--key-env", help="env var name holding the API key")
    ap.add_argument("--temperature", type=float, default=0.0)
    ap.add_argument("--max-tokens", type=int, default=512)
    ap.add_argument("--timeout", type=float, default=30.0)
    ap.add_argument("--remove", metavar="NAME")
    ap.add_argument("--list", action="store_true")
    args = ap.parse_args()

    if args.remove:
        return remove_entry(args.remove)
    if args.list or not args.name:
        return list_entries()
    if not args.type:
        print("error: --type is required when adding", file=sys.stderr)
        return 2
    return add_entry(args)


if __name__ == "__main__":
    sys.exit(main())
