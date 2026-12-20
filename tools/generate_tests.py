#!/usr/bin/env python3
"""Generate C test files for each exercise from Exercism's canonical data.

Usage:
    python3 tools/generate_tests.py [--spec-dir DIR] [--check] [slug ...]

For every exercises/<slug>/.meta/config.json this reads
<spec-dir>/exercises/<spec_slug>/canonical-data.json and writes
exercises/<slug>/test_<module>.c, which uses harness/ladder.h.

--check exits non-zero when a generated file differs from the one on disk
(CI uses it to make sure the committed tests match the generator).

See docs/EXERCISES.md for the full config.json reference. In short:

    "module": "leap",                       student files: leap.c / leap.h
    "properties": {
      "leapYear": {
        "function": "leap_year",
        "args": [{"key": "year", "type": "int"}],
        "returns": {"type": "bool"},
        "error": {"value": "-1"}            optional, for {"error": ...} cases
      }
    },
    "exclude": ["<uuid>", ...]               cases to leave out

Argument types: int, long, uint64, double, bool, char, string, enum
(with "map"), int_array / uint64_array / string_array (each passes the
array and then its length), struct (with "ctype" and "fields").

Return types: int, long, size_t, uint64, double (with "tolerance"), bool,
enum (with "map"), string (static, not freed), string_owned (malloc'd,
freed by the test), string_buffer (an output char buffer; "out_size",
"out_position": "first"|"last"), int_array_out / uint64_array_out
(an output array plus returned count; "out_size", "out_position").

An exercise can take over rendering with .meta/hooks.py, which may define
    transform_case(case) -> case | None       (None drops the case)
    render_case(case, helpers) -> list[str]   (C statements for the body)
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EXERCISES = ROOT / "exercises"
DEFAULT_SPEC = ROOT / ".problem-specifications"

HEADER = """\
/*
 * Generated from Exercism problem-specifications (MIT License) by
 * tools/generate_tests.py. Do not edit by hand.
 * קובץ זה נוצר אוטומטית. אל תערכו אותו ידנית.
 */
"""


# ---------------------------------------------------------------- helpers


def iter_cases(cases):
    for case in cases:
        if "cases" in case:
            yield from iter_cases(case["cases"])
        else:
            yield case


def select_cases(data, exclude):
    cases = list(iter_cases(data["cases"]))
    superseded = {c["reimplements"] for c in cases if "reimplements" in c}
    return [
        c for c in cases if c["uuid"] not in superseded and c["uuid"] not in exclude
    ]


def snake(text: str) -> str:
    s = re.sub(r"(?<=[a-z0-9])(?=[A-Z])", "_", text).lower()
    s = re.sub(r"[^a-z0-9]+", "_", s).strip("_")
    return s


def test_name(description: str, used: set[str]) -> str:
    base = ("test_" + (snake(description) or "case"))[:72].rstrip("_")
    name, n = base, 2
    while name in used:
        name = f"{base}_{n}"
        n += 1
    used.add(name)
    return name


def c_string(value: str) -> str:
    out = ['"']
    for ch in value:
        code = ord(ch)
        if ch == "\\":
            out.append("\\\\")
        elif ch == '"':
            out.append('\\"')
        elif ch == "\n":
            out.append("\\n")
        elif ch == "\t":
            out.append("\\t")
        elif ch == "\r":
            out.append("\\r")
        elif code < 0x20 or code == 0x7F:
            out.append(f"\\{code:03o}")
        elif code > 0x7F:
            # Emit UTF-8 bytes as octal escapes so any compiler accepts them.
            out.extend(f"\\{b:03o}" for b in ch.encode("utf-8"))
        else:
            out.append(ch)
    out.append('"')
    return "".join(out)


def c_char(value: str) -> str:
    if value == "'":
        return "'\\''"
    if value == "\\":
        return "'\\\\'"
    return f"'{value}'"


def c_number(value, ctype: str) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    if ctype == "double":
        text = repr(float(value))
        return text
    if ctype == "uint64":
        return f"{int(value)}ULL"
    if ctype == "long":
        return f"{int(value)}LL"
    if isinstance(value, float):
        if value.is_integer():
            return str(int(value))
        return repr(value)
    return str(int(value))


class Ctx:
    """Helpers passed to custom render hooks; also used by the renderer."""

    def __init__(self):
        self.counter = 0

    def fresh(self, prefix: str) -> str:
        self.counter += 1
        return f"{prefix}_{self.counter}"

    c_string = staticmethod(c_string)
    c_char = staticmethod(c_char)
    c_number = staticmethod(c_number)


def render_arg(spec: dict, value, ctx: Ctx, decls: list[str]) -> list[str]:
    """Return the C argument expressions for one input value."""
    t = spec.get("type", "int")
    if t in ("int", "long", "uint64", "double", "size_t"):
        return [c_number(value, t)]
    if t == "bool":
        return ["true" if value else "false"]
    if t == "char":
        return [c_char(value)]
    if t == "string":
        return ["NULL" if value is None else c_string(value)]
    if t == "enum":
        return [spec["map"][str(value)]]
    if t in ("int_array", "uint64_array", "string_array", "double_array"):
        elem = {
            "int_array": "const int",
            "uint64_array": "const uint64_t",
            "string_array": "const char *",
            "double_array": "const double",
        }[t]
        if not value:
            return ["NULL", "0"]
        name = ctx.fresh(spec.get("name", spec["key"].lower()))
        if t == "string_array":
            items = ", ".join(c_string(v) for v in value)
        else:
            et = {"int_array": "int", "uint64_array": "uint64", "double_array": "double"}[t]
            items = ", ".join(c_number(v, et) for v in value)
        decls.append(f"{elem} {name}[] = {{{items}}};")
        return [name, f"{len(value)}"]
    if t == "struct":
        name = ctx.fresh(spec.get("name", spec["key"].lower()))
        fields = spec["fields"]
        src = value
        for part in spec.get("path", []):
            src = src[part]
        vals = []
        for f in fields:
            fspec = f if isinstance(f, dict) else {"key": f, "type": "int"}
            vals.append(render_arg(fspec, src[fspec["key"]], ctx, decls)[0])
        decls.append(f"{spec['ctype']} {name} = {{{', '.join(vals)}}};")
        return [name]
    raise ValueError(f"unknown arg type {t!r}")


def is_error(expected) -> bool:
    return isinstance(expected, dict) and set(expected) == {"error"}


def render_assert(prop: dict, case: dict, call_args: list[str], ctx: Ctx,
                  decls: list[str]) -> list[str]:
    fn = prop["function"]
    ret = prop.get("returns", {"type": "int"})
    rt = ret.get("type", "int")
    expected = case["expected"]
    lines: list[str] = []

    if rt in ("string_buffer", "int_array_out", "uint64_array_out"):
        out_size = ret.get("out_size", 256)
        out = ctx.fresh("actual")
        elem = {"string_buffer": "char", "int_array_out": "int",
                "uint64_array_out": "uint64_t"}[rt]
        decls.append(f"{elem} {out}[{out_size}] = {{0}};")
        args = [out] + call_args if ret.get("out_position", "last") == "first" \
            else call_args + [out]
        call = f"{fn}({', '.join(args)})"
        if is_error(expected):
            err = prop.get("error")
            if not err:
                raise ValueError(f"{fn}: error case without an 'error' config")
            lines.append(f"ASSERT_EQ_INT({err['value']}, {call});")
            return lines
        if rt == "string_buffer":
            lines.append(f"{call};")
            lines.append(f"ASSERT_EQ_STR({c_string(expected)}, {out});")
            return lines
        count = ctx.fresh("count")
        lines.append(f"size_t {count} = {call};")
        if expected:
            exp = ctx.fresh("expected")
            et = "int" if rt == "int_array_out" else "uint64"
            ct = "int" if rt == "int_array_out" else "uint64_t"
            items = ", ".join(c_number(v, et) for v in expected)
            decls.append(f"const {ct} {exp}[] = {{{items}}};")
            macro = "ASSERT_EQ_INT_ARRAY" if rt == "int_array_out" else "ASSERT_EQ_U64_ARRAY"
            lines.append(f"{macro}({exp}, {len(expected)}, {out}, {count});")
        else:
            lines.append(f"ASSERT_EQ_INT(0, {count});")
        return lines

    call = f"{fn}({', '.join(call_args)})"

    if is_error(expected):
        err = prop.get("error")
        if not err:
            raise ValueError(f"{fn}: error case without an 'error' config")
        if err.get("value") == "NULL":
            if rt == "string_owned":
                res = ctx.fresh("result")
                lines.append(f"char *{res} = {call};")
                lines.append(f"ASSERT_NULL({res});")
            else:
                lines.append(f"ASSERT_NULL({call});")
        elif rt == "uint64":
            lines.append(f"ASSERT_EQ_U64({err['value']}, {call});")
        else:
            lines.append(f"ASSERT_EQ_INT({err['value']}, {call});")
        return lines

    if rt == "bool":
        lines.append(f"ASSERT_{'TRUE' if expected else 'FALSE'}({call});")
    elif rt in ("int", "long", "size_t"):
        lines.append(f"ASSERT_EQ_INT({c_number(expected, 'long' if rt == 'long' else 'int')}, {call});")
    elif rt == "uint64":
        lines.append(f"ASSERT_EQ_U64({c_number(expected, 'uint64')}, {call});")
    elif rt == "double":
        tol = ret.get("tolerance", 0.01)
        lines.append(f"ASSERT_EQ_DOUBLE({c_number(expected, 'double')}, {call}, {tol});")
    elif rt == "enum":
        lines.append(f"ASSERT_EQ_INT({ret['map'][str(expected)]}, {call});")
    elif rt == "string":
        lines.append(f"ASSERT_EQ_STR({c_string(expected)}, {call});")
    elif rt == "string_owned":
        res = ctx.fresh("result")
        lines.append(f"char *{res} = {call};")
        lines.append(f"ASSERT_NOT_NULL({res});")
        # Free before asserting so a failure does not leak.
        lines.append(f"int {res}_ok = strcmp({res}, {c_string(expected)}) == 0;")
        lines.append(f"if (!{res}_ok) {{")
        lines.append(f"    ladder_fail_str(__LINE__, \"{fn}(...)\", {c_string(expected)}, {res});")
        lines.append(f"    free({res});")
        lines.append("    return;")
        lines.append("}")
        lines.append(f"free({res});")
    else:
        raise ValueError(f"unknown return type {rt!r}")
    return lines


def load_hooks(meta: Path):
    path = meta / "hooks.py"
    if not path.exists():
        return None
    spec = importlib.util.spec_from_file_location(f"hooks_{meta.parent.name}", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def render(slug: str, config: dict, data: dict, hooks) -> str:
    module = config["module"]
    props = config.get("properties", {})
    cases = select_cases(data, set(config.get("exclude", [])))
    if hooks and hasattr(hooks, "transform_case"):
        cases = [c for c in (hooks.transform_case(dict(c)) for c in cases) if c]
    custom = getattr(hooks, "render_case", None) if hooks else None

    out = [HEADER, '#include <stdlib.h>', '#include <string.h>', "",
           '#include "ladder.h"', f'#include "{module}.h"', ""]
    used: set[str] = set()
    tests: list[tuple[str, str]] = []
    for case in cases:
        ctx = Ctx()
        name = test_name(case["description"], used)
        decls: list[str] = []
        if custom is not None:
            body = custom(case, ctx)
            if body is None:
                body = None
        else:
            body = None
        if body is None:
            prop = props.get(case["property"])
            if prop is None:
                raise ValueError(f"{slug}: no config for property {case['property']!r}")
            args: list[str] = []
            for spec in prop.get("args", []):
                key = spec["key"]
                value = case["input"][key] if key in case["input"] else spec.get("default")
                args += render_arg(spec, value, ctx, decls)
            body = render_assert(prop, case, args, ctx, decls)
        out.append(f"static void {name}(void) {{")
        for line in decls + body:
            out.append(f"    {line}" if line else "")
        out.append("}")
        out.append("")
        tests.append((name, case["description"]))

    out.append("int main(void) {")
    for name, desc in tests:
        out.append(f"    RUN_TEST({name}, {c_string(desc)});")
    out.append("    return ladder_done();")
    out.append("}")
    out.append("")
    return "\n".join(out)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--spec-dir", type=Path, default=DEFAULT_SPEC)
    ap.add_argument("--check", action="store_true")
    ap.add_argument("slugs", nargs="*")
    args = ap.parse_args()

    slugs = args.slugs or sorted(
        p.parent.parent.name for p in EXERCISES.glob("*/.meta/config.json")
    )
    stale = []
    for slug in slugs:
        meta = EXERCISES / slug / ".meta"
        config = json.loads((meta / "config.json").read_text(encoding="utf-8"))
        spec_slug = config.get("spec_slug", slug)
        data_path = args.spec_dir / "exercises" / spec_slug / "canonical-data.json"
        data = json.loads(data_path.read_text(encoding="utf-8"))
        text = render(slug, config, data, load_hooks(meta))
        target = EXERCISES / slug / f"test_{config['module']}.c"
        if args.check:
            if not target.exists() or target.read_text(encoding="utf-8") != text:
                stale.append(str(target.relative_to(ROOT)))
        else:
            target.write_text(text, encoding="utf-8")
            print(f"wrote {target.relative_to(ROOT)}")
    if stale:
        print("Generated tests are out of date:\n  " + "\n  ".join(stale))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
