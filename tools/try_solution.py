#!/usr/bin/env python3
"""Run your own solution to an exercise, the way the website does.

Usage:
    python3 tools/try_solution.py <slug> <solution.c> [--host]

Without --host the solution is compiled by TinyCC and tested inside the
website's 64-bit RISC-V Linux guest (booted with the native TinyEMU from
$CODELADDER_VM_DIR, default image/out/native), and the raw job output is
printed: compiler messages, then one @@LADDER record per test.

With --host it is built with the host gcc (-Wall -Wextra, AddressSanitizer
and UBSan) and the test program prints its human-readable report, like
`make test` in a downloaded exercise.
"""

from __future__ import annotations

import os
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import check_exercises as ce  # noqa: E402


def main() -> int:
    args = [a for a in sys.argv[1:] if a != "--host"]
    host = "--host" in sys.argv[1:]
    if len(args) != 2:
        print(__doc__.strip(), file=sys.stderr)
        return 2
    slug, solution = args[0], Path(args[1]).resolve()
    config, errs = ce.load(slug)
    if errs:
        print("\n".join(errs), file=sys.stderr)
        return 2
    if host:
        with tempfile.TemporaryDirectory(prefix="ladder-try-") as tmp:
            work = Path(tmp)
            ce.stage(slug, config, solution, work)
            files = config["files"]
            r = subprocess.run(["gcc", "-std=gnu11", "-Wall", "-Wextra", "-g",
                                "-fsanitize=address,undefined", "-pthread", "-o", "test",
                                files["test"], files["solution"]], cwd=work)
            if r.returncode != 0:
                return 1
            env = dict(os.environ, TMPDIR=str(work))
            timeout = int(config.get("timeout_seconds", 10)) * 3
            try:
                return subprocess.run(["./test"], cwd=work, env=env, timeout=timeout).returncode
            except subprocess.TimeoutExpired:
                print(f"\n(the test program was still running after {timeout} s)")
                return 1
    vm_dir = Path(os.environ.get("CODELADDER_VM_DIR", ce.ROOT / "image" / "out" / "native"))
    guest = ce.Guest(vm_dir)
    try:
        job, timeout = ce.guest_job(slug, config, solution)
        out = guest.run(job, timeout * 4)
    finally:
        guest.close()
    print(out.replace(ce.US, " | ").replace(ce.RS, ""))
    res = ce.parse(out)
    print(f"\n{res['passed']}/{res['started']} passed")
    return 0 if res["done"] is not None and res["passed"] == res["started"] > 0 else 1


if __name__ == "__main__":
    sys.exit(main())
