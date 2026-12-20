#!/usr/bin/env python3
"""Check every exercise: the reference solution passes its tests, the stub
compiles, and the files are where the site expects them.

Usage:
    python3 tools/check_exercises.py [--xcc] [slug ...]

For each exercise this:
  1. compiles .meta/example.c with the generated tests using gcc with
     -Wall -Wextra -Wpedantic -Werror and AddressSanitizer/UBSan, runs it,
     and requires every test to pass;
  2. compiles the stub <module>.c with the tests (gcc -Wall -Werror) and
     requires it to build and run to the end without crashing (its tests
     are expected to fail);
  3. with --xcc, also compiles and runs the reference solution with the
     vendored in-browser compiler (vendor/xcc via tools/run_xcc.mjs) and
     requires every test to pass there too.
"""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EXERCISES = ROOT / "exercises"
HARNESS = ROOT / "harness" / "ladder.h"
US = "\x1f"

REQUIRED_CONFIG = ["slug", "module", "unit", "order", "title_he", "title_en", "difficulty"]


def parse(stdout: str) -> tuple[int, int, int, list[str]]:
    """Return (started, passed, failed, failure lines) from ladder output."""
    started = passed = failed = 0
    failures = []
    done = None
    for raw in stdout.split("\n"):
        idx = raw.find("@@LADDER" + US)
        if idx < 0:
            continue
        fields = raw[idx:].split(US)
        kind = fields[1]
        if kind == "START":
            started += 1
        elif kind == "PASS":
            passed += 1
        elif kind == "FAIL":
            failed += 1
            failures.append(" | ".join(fields[2:]))
        elif kind == "DONE":
            done = (int(fields[2]), int(fields[3]))
    if done is None:
        failures.append("no DONE record: the test program did not finish")
    return started, passed, failed, failures


def stage(slug: str, module: str, impl: Path, tmp: Path) -> Path:
    work = tmp / impl.stem
    if work.exists():
        shutil.rmtree(work)
    work.mkdir()
    ex = EXERCISES / slug
    shutil.copy(ex / f"test_{module}.c", work)
    shutil.copy(ex / f"{module}.h", work)
    shutil.copy(HARNESS, work)
    shutil.copy(impl, work / f"{module}.c")
    return work


def gcc(work: Path, module: str, flags: list[str]) -> tuple[bool, str]:
    cmd = ["gcc", "-std=c11", *flags, "-o", str(work / "t"),
           str(work / f"test_{module}.c"), str(work / f"{module}.c"), "-lm"]
    r = subprocess.run(cmd, capture_output=True, text=True)
    return r.returncode == 0, r.stderr


def run(cmd: list[str], timeout: int = 60) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)


def check(slug: str, use_xcc: bool) -> list[str]:
    errors: list[str] = []
    ex = EXERCISES / slug
    cfg_path = ex / ".meta" / "config.json"
    if not cfg_path.exists():
        return [f"{slug}: missing .meta/config.json"]
    config = json.loads(cfg_path.read_text(encoding="utf-8"))
    for key in REQUIRED_CONFIG:
        if key not in config:
            errors.append(f"{slug}: config.json lacks {key!r}")
    if config.get("slug") != slug:
        errors.append(f"{slug}: config slug {config.get('slug')!r} != folder name")
    module = config.get("module", slug.replace("-", "_"))
    for rel in [f"{module}.c", f"{module}.h", f"test_{module}.c",
                ".meta/example.c", "description.he.md"]:
        if not (ex / rel).exists():
            errors.append(f"{slug}: missing {rel}")
    if errors:
        return errors

    with tempfile.TemporaryDirectory() as t:
        tmp = Path(t)

        # 1. Reference solution with gcc + sanitizers.
        work = stage(slug, module, ex / ".meta" / "example.c", tmp)
        ok, err = gcc(work, module, ["-Wall", "-Wextra", "-Wpedantic", "-Werror",
                                     "-fsanitize=address,undefined",
                                     "-fno-sanitize-recover=all", "-g"])
        if not ok:
            errors.append(f"{slug}: example.c does not compile cleanly:\n{err}")
        else:
            r = run([str(work / "t")])
            started, passed, failed, failures = parse(r.stdout)
            if r.returncode != 0 or failed or passed == 0 or passed != started:
                errors.append(
                    f"{slug}: example.c fails its tests (exit {r.returncode}, "
                    f"{passed}/{started} passed)\n  " + "\n  ".join(failures)
                    + (f"\n{r.stderr[-2000:]}" if r.stderr else ""))

        # 2. Stub must build and run to completion.
        work = stage(slug, module, ex / f"{module}.c", tmp)
        ok, err = gcc(work, module, ["-Wall", "-Werror"])
        if not ok:
            errors.append(f"{slug}: stub {module}.c does not compile with -Wall -Werror:\n{err}")
        else:
            try:
                r = run([str(work / "t")], timeout=20)
                started, passed, failed, failures = parse(r.stdout)
                if not any("DONE" in line for line in r.stdout.split("\n")):
                    errors.append(f"{slug}: stub crashes or never finishes (exit {r.returncode})")
            except subprocess.TimeoutExpired:
                errors.append(f"{slug}: stub hangs (timeout)")

        # 3. Reference solution with the in-browser compiler.
        if use_xcc:
            work = stage(slug, module, ex / ".meta" / "example.c", tmp)
            cmd = ["node", str(ROOT / "tools" / "run_xcc.mjs"),
                   str(work / f"test_{module}.c"), str(work / f"{module}.c"),
                   str(work / f"{module}.h"), str(work / "ladder.h")]
            try:
                r = run(cmd, timeout=120)
                started, passed, failed, failures = parse(r.stdout)
                if r.returncode != 0 or failed or passed == 0 or passed != started:
                    errors.append(
                        f"{slug}: example.c fails under xcc (exit {r.returncode}, "
                        f"{passed}/{started} passed)\n  " + "\n  ".join(failures)
                        + f"\n{r.stderr[-3000:]}")
            except subprocess.TimeoutExpired:
                errors.append(f"{slug}: xcc run timed out")
    return errors


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--xcc", action="store_true",
                    help="also run with the vendored in-browser compiler")
    ap.add_argument("slugs", nargs="*")
    args = ap.parse_args()
    slugs = args.slugs or sorted(p.parent.parent.name
                                 for p in EXERCISES.glob("*/.meta/config.json"))
    all_errors = []
    for slug in slugs:
        errs = check(slug, args.xcc)
        status = "ok" if not errs else "FAIL"
        print(f"{status:4} {slug}")
        all_errors += errs
    if all_errors:
        print("\n" + "\n\n".join(all_errors))
        return 1
    print(f"\nall {len(slugs)} exercises ok")
    return 0


if __name__ == "__main__":
    sys.exit(main())
