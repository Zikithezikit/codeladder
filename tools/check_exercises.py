#!/usr/bin/env python3
"""Check exercises: reference solutions pass, stubs build, files are complete.

Usage:
    python3 tools/check_exercises.py [--guest] [slug ...]

For each exercise (exercises/<slug>/ with .meta/config.json):
  1. the reference solution (.meta/example.c) passes every test when built
     with the host gcc: -std=gnu11 -Wall -Wextra -Werror plus
     AddressSanitizer and UBSan, without harness warnings (leaked file
     descriptors, unreaped children);
  2. the stub builds with gcc -Wall -Werror and its test program runs to
     the end (its tests are expected to fail);
  3. the README follows the lesson format (docs/EXERCISES.md): its
     sections are in order, every whole program in it (a ```c name.c
     block) compiles and links with gcc -Wall -Wextra -Werror and does
     not contain the exercise's own functions, and lesson links lead to
     real exercises;
  4. with --guest, the reference solution also passes inside the website's
     64-bit RISC-V Linux guest, compiled by TinyCC, exactly as the site
     runs it. This boots the guest once with the native TinyEMU build in a
     Docker container. The VM directory (temu, vm.cfg, bbl64.bin,
     kernel-riscv64.bin, rootfs/) comes from $CODELADDER_VM_DIR, default
     image/out/native.
     The guest also has to compile every README program with its gcc
     (a wrapper for TinyCC), so the lesson's Example step can run it, and
     must provide make and the terminal user learner (uid 1001). Every
     program a lesson's commands (the `$ ` lines of its ```console blocks)
     run must exist in the guest (`command -v`), and each option they give
     a busybox applet must appear in its --help text, which names them all.
     The option check is rough: an option is a word that starts with - or
     -- and a letter; the words after it (its arguments) are not checked,
     and combined short options (-la) are split into letters, each of
     which must appear in the help text. Program names must be plain
     (letters, digits, _ . + -): they go into the guest's job script.
"""

from __future__ import annotations

import argparse
import io
import json
import os
import re
import select
import shlex
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EXERCISES = ROOT / "exercises"
HARNESS = ROOT / "harness" / "ladder.h"
US = "\x1f"
RS = "\x1e"

REQUIRED_CONFIG = ["slug", "title", "unit", "difficulty", "concepts", "files"]
GCC_STRICT = ["-std=gnu11", "-Wall", "-Wextra", "-Werror", "-g",
              "-fsanitize=address,undefined", "-fno-sanitize-recover=all", "-pthread"]
GCC_STUB = ["-std=gnu11", "-Wall", "-Werror", "-pthread"]

# The job script the website sends to the guest. Keep in sync with
# src/runner (docs/ARCHITECTURE.md, "Running a job").
RUN_SH = """\
mkdir -p tmp
echo "@@COMPILE"
if tcc -Wall -o test {test} {solution} -lpthread 2>&1; then
  echo "@@COMPILED 0"
else
  echo "@@COMPILED 1"
  exit 0
fi
TMPDIR=$PWD/tmp LADDER_FORMAT=machine LADDER_TIMEOUT={per_test} ./test
"""


def parse(stdout: str) -> dict:
    """Summarize ladder machine output."""
    res = {"started": 0, "passed": 0, "failed": [], "warnings": [], "done": None}
    for raw in stdout.split("\n"):
        i = raw.find("@@LADDER" + US)
        if i < 0:
            continue
        f = raw[i:].rstrip("\r").split(US)
        kind = f[1]
        if kind == "START":
            res["started"] += 1
        elif kind == "PASS":
            res["passed"] += 1
        elif kind in ("FAIL", "CRASH", "TIMEOUT"):
            res["failed"].append(" | ".join(f[1:]))
        elif kind == "WARN":
            res["warnings"].append(" | ".join(f[2:]))
        elif kind == "DONE":
            res["done"] = (int(f[2]), int(f[3]))
    return res


def load(slug: str) -> tuple[dict, list[str]]:
    ex = EXERCISES / slug
    errors = []
    cfg_path = ex / ".meta" / "config.json"
    if not cfg_path.exists():
        return {}, [f"{slug}: missing .meta/config.json"]
    config = json.loads(cfg_path.read_text(encoding="utf-8"))
    for key in REQUIRED_CONFIG:
        if key not in config:
            errors.append(f"{slug}: config.json lacks {key!r}")
    if config.get("slug") != slug:
        errors.append(f"{slug}: config slug {config.get('slug')!r} != folder name")
    files = config.get("files", {})
    for key in ("solution", "header", "test", "example"):
        if key not in files:
            errors.append(f"{slug}: config.files lacks {key!r}")
        elif not (ex / files[key]).exists():
            errors.append(f"{slug}: missing {files[key]}")
    if not (ex / "README.md").exists():
        errors.append(f"{slug}: missing README.md")
    return config, errors


def stage(slug: str, config: dict, impl: Path, dest: Path) -> None:
    ex = EXERCISES / slug
    files = config["files"]
    dest.mkdir(parents=True, exist_ok=True)
    shutil.copy(ex / files["test"], dest / files["test"])
    shutil.copy(ex / files["header"], dest / files["header"])
    for extra in config.get("extra_files", []):
        shutil.copy(ex / extra, dest / Path(extra).name)
    shutil.copy(HARNESS, dest / "ladder.h")
    shutil.copy(impl, dest / files["solution"])


def gcc_run(work: Path, config: dict, flags: list[str], timeout: int):
    files = config["files"]
    exe = work / "test"
    r = subprocess.run(["gcc", *flags, "-o", str(exe), str(work / files["test"]),
                        str(work / files["solution"])], capture_output=True, text=True)
    if r.returncode != 0:
        return f"does not compile:\n{r.stderr}", None
    env = dict(os.environ, LADDER_FORMAT="machine", TMPDIR=str(work),
               ASAN_OPTIONS="detect_leaks=1")
    try:
        r = subprocess.run([str(exe)], capture_output=True, text=True, cwd=work, env=env,
                           timeout=timeout)
    except subprocess.TimeoutExpired:
        return "test program hangs", None
    res = parse(r.stdout)
    res["exit"] = r.returncode
    res["stderr"] = r.stderr
    return "", res


def check_host(slug: str, config: dict) -> list[str]:
    errors = []
    ex = EXERCISES / slug
    files = config["files"]
    timeout = int(config.get("timeout_seconds", 10)) * 6
    with tempfile.TemporaryDirectory() as t:
        work = Path(t) / "example"
        stage(slug, config, ex / files["example"], work)
        err, res = gcc_run(work, config, GCC_STRICT, timeout)
        if err:
            errors.append(f"{slug}: reference solution {err}")
        elif res["failed"] or res["done"] is None or res["passed"] != res["started"] \
                or res["passed"] == 0 or res["exit"] != 0:
            errors.append(f"{slug}: reference solution fails on the host "
                          f"({res['passed']}/{res['started']} passed, exit {res['exit']})\n  "
                          + "\n  ".join(res["failed"]) + "\n" + res["stderr"][-3000:])
        elif res["warnings"]:
            errors.append(f"{slug}: reference solution triggers harness warnings:\n  "
                          + "\n  ".join(res["warnings"]))

        work = Path(t) / "stub"
        stage(slug, config, ex / files["solution"], work)
        err, res = gcc_run(work, config, GCC_STUB, timeout)
        if err:
            errors.append(f"{slug}: stub {err}")
        elif res["done"] is None:
            errors.append(f"{slug}: stub's test run never finished (exit {res['exit']})")
        else:
            errors += stub_problems(slug, res, "on the host")
    return errors


# Lesson sections, in order. A Demo heading reads "## Demo: <what it shows>".
LESSON_SECTIONS = ["## In this lesson", "## Demo", "## Your turn", "## Things to know",
                   "## Summary", "## Useful man pages"]
GCC_DEMO = ["-std=gnu11", "-Wall", "-Wextra", "-Werror", "-pthread"]


def demo_programs(readme: str) -> list[tuple[str, str]]:
    """The README's whole programs: (name, source) of every ```c name.c block."""
    return re.findall(r"^```c ([\w.-]+\.c)\n(.*?)^```$", readme, re.M | re.S)


def lesson_commands(readme: str) -> list[str]:
    """The README's commands: every `$ ` line of its ```console blocks."""
    blocks = re.findall(r"^```console\n(.*?)^```$", readme, re.M | re.S)
    return [line[2:] for block in blocks for line in block.splitlines() if line.startswith("$ ")]


SEPARATORS = {"|", "||", "&&", ";", "&", "(", ")"}
REDIRECTS = {"<", ">", ">>", "<<", ">&", "<&", ">|", "<>"}


def command_programs(command: str) -> list[tuple[str, list[str]]]:
    """(program, options) for every program a shell command line runs.

    Programs the lesson builds (./name) are left out. The program a
    wrapper runs (time, exec, nohup, timeout) counts too.
    """
    lex = shlex.shlex(command, posix=True, punctuation_chars=True)
    lex.whitespace_split = True
    simple: list[list[str]] = [[]]
    skip = False
    for token in lex:
        if skip:
            skip = False
        elif token in SEPARATORS:
            simple.append([])
        elif token in REDIRECTS:
            skip = True
        else:
            simple[-1].append(token)
    found: list[tuple[str, list[str]]] = []

    def add(words: list[str]) -> None:
        while words and re.match(r"^[A-Za-z_]\w*=", words[0]):
            words = words[1:]
        if not words or "/" in words[0]:
            return
        name, args = words[0], words[1:]
        if name in ("time", "exec", "nohup"):
            found.append((name, []))
            add(args)
            return
        if name == "timeout":
            options, i = [], 0
            while i < len(args) and args[i].startswith("-"):
                options.append(args[i])
                i += 2 if args[i] in ("-s", "-k") else 1
            found.append((name, options))
            add(args[i + 1:])
            return
        found.append((name, [a for a in args if re.match(r"^--?[A-Za-z]", a)]))

    for words in simple:
        add(words)
    return found


def check_lesson(slug: str, config: dict) -> list[str]:
    errors = []
    ex = EXERCISES / slug
    readme = (ex / "README.md").read_text()
    headings = [line for line in readme.splitlines() if line.startswith("## ")]
    at = 0
    for want in LESSON_SECTIONS:
        found = next((i for i, h in enumerate(headings) if i >= at and h.startswith(want)), None)
        if found is None:
            errors.append(f"{slug}: README has no '{want}' section after the previous one")
        else:
            at = found + 1
    if not readme.startswith("# "):
        errors.append(f"{slug}: README must start with '# <title>'")

    known = {p.parent.parent.name for p in EXERCISES.glob("*/.meta/config.json")}
    for target in re.findall(r"\]\(#/ex/([^)\s]+)\)", readme):
        if target not in known:
            errors.append(f"{slug}: README links to #/ex/{target}, which is not an exercise")

    header = (ex / config["files"]["header"]).read_text()
    own = set(re.findall(r"^[A-Za-z_][\w\s\*]*?\b([a-z_][a-z0-9_]*)\s*\([^;{]*\)\s*;", header, re.M))
    programs = demo_programs(readme)
    with tempfile.TemporaryDirectory() as t:
        for name, source in programs:
            used = sorted(f for f in own if re.search(rf"\b{re.escape(f)}\s*\(", source))
            if used:
                errors.append(f"{slug}: README program {name} contains the exercise's own "
                              f"function(s) {', '.join(used)}: the demo must not solve the exercise")
            src = Path(t) / name
            src.write_text(source)
            r = subprocess.run(["gcc", *GCC_DEMO, "-o", str(Path(t) / "demo"), str(src)],
                               capture_output=True, text=True)
            if r.returncode != 0:
                errors.append(f"{slug}: README program {name} does not compile:\n{r.stderr}")
    return errors


def stub_problems(slug: str, res: dict, where: str) -> list[str]:
    """The untouched stub must fail cleanly: some test fails, none hangs."""
    errors = []
    if res["passed"] == res["started"]:
        errors.append(f"{slug}: the stub passes every test {where}")
    hangs = [f for f in res["failed"] if f.startswith("TIMEOUT")]
    if hangs:
        errors.append(f"{slug}: the stub makes tests hang {where} (students wait for the "
                      f"time limit on their first run):\n  " + "\n  ".join(hangs))
    return errors


# ------------------------------------------------------------- guest runs


class Guest:
    """The website's Linux guest, booted with native TinyEMU in Docker.

    The job inbox (a host temp dir) is mounted over the guest's /tmp, which
    is where the website imports job archives too. Copying the guest's
    root file system into the container makes the inbox (and whatever the
    guest leaves in it) owned by root, so it lives in a temp dir of our
    own and close() empties it through Docker.
    """

    IMAGE = "debian:bookworm"

    def __init__(self, vm_dir: Path):
        self.vm_dir = vm_dir.resolve()
        self.workdir = Path(tempfile.mkdtemp(prefix="ladder-guest-"))
        self.inbox = self.workdir / "inbox"
        self.inbox.mkdir()
        os.chmod(self.inbox, 0o1777)
        self.proc = subprocess.Popen(
            ["docker", "run", "--rm", "-i",
             "-v", f"{self.vm_dir}:/vm:ro",
             "-v", f"{self.inbox}:/run/vm/rootfs/tmp",
             self.IMAGE, "sh", "-c",
             "cp -a /vm/. /run/vm/ && cd /run/vm && exec ./temu vm.cfg"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        self.buf = b""
        self.read_until(f"{RS}CLREADY".encode(), 240)
        self.next_id = 1

    def read_until(self, marker: bytes, timeout: float) -> bytes:
        end = time.time() + timeout
        while marker not in self.buf:
            left = end - time.time()
            if left <= 0:
                raise TimeoutError(f"guest: no {marker!r} after {timeout}s:\n"
                                   + self.buf[-2000:].decode(errors="replace"))
            r, _, _ = select.select([self.proc.stdout], [], [], left)
            if r:
                chunk = os.read(self.proc.stdout.fileno(), 65536)
                if not chunk:
                    raise RuntimeError("guest exited:\n"
                                       + self.buf[-2000:].decode(errors="replace"))
                self.buf += chunk
        i = self.buf.index(marker) + len(marker)
        out, self.buf = self.buf[:i], self.buf[i:]
        return out

    def run(self, files: dict, timeout: int) -> str:
        job = self.next_id
        self.next_id += 1
        data = io.BytesIO()
        with tarfile.open(fileobj=data, mode="w", format=tarfile.USTAR_FORMAT) as tar:
            for name, content in files.items():
                info = tarfile.TarInfo(name)
                info.size = len(content)
                info.mode = 0o644
                tar.addfile(info, io.BytesIO(content))
        path = self.inbox / f"job-{job}.tar"
        path.write_bytes(data.getvalue())
        os.chmod(path, 0o666)
        self.proc.stdin.write(f"RUN {job} {timeout}\n".encode())
        self.proc.stdin.flush()
        self.read_until(f"{RS}CLBEGIN {job}".encode(), 60)
        out = self.read_until(f"{RS}CLEND {job} ".encode(), timeout + 60)
        self.read_until(b"\n", 10)
        return out.decode(errors="replace").replace("\r\n", "\n")

    def close(self):
        self.proc.kill()
        self.proc.wait()
        remove_root_owned(self.workdir, "inbox", self.IMAGE)
        shutil.rmtree(self.workdir, ignore_errors=True)
        if self.workdir.exists():
            print(f"warning: could not remove {self.workdir}", file=sys.stderr)


def remove_root_owned(parent: Path, name: str, image: str) -> None:
    """rm -rf parent/name as root, in a container (for files the guest made)."""
    subprocess.run(["docker", "run", "--rm", "-v", f"{parent}:/x", image,
                    "rm", "-rf", f"/x/{name}"],
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)


def guest_job(slug: str, config: dict, solution: Path) -> tuple[dict, int]:
    ex = EXERCISES / slug
    files = config["files"]
    timeout = int(config.get("timeout_seconds", 10))
    job = {
        files["test"]: (ex / files["test"]).read_bytes(),
        files["header"]: (ex / files["header"]).read_bytes(),
        files["solution"]: solution.read_bytes(),
        "ladder.h": HARNESS.read_bytes(),
        "run.sh": RUN_SH.format(test=files["test"], solution=files["solution"],
                                per_test=max(2, timeout // 2)).encode(),
    }
    for extra in config.get("extra_files", []):
        job[Path(extra).name] = (ex / extra).read_bytes()
    return job, timeout


def check_guest(guest: Guest, slug: str, config: dict) -> list[str]:
    ex = EXERCISES / slug
    files = config["files"]
    job, timeout = guest_job(slug, config, ex / files["solution"])
    out = guest.run(job, timeout * 4)
    if "@@COMPILED 0" not in out:
        return [f"{slug}: the stub does not compile with tcc in the guest:\n{out[-3000:]}"]
    res = parse(out)
    if res["done"] is None:
        return [f"{slug}: the stub's test run never finished in the guest:\n{out[-2000:]}"]
    errors = stub_problems(slug, res, "in the guest")
    if errors:
        return errors

    job, timeout = guest_job(slug, config, ex / files["example"])
    out = guest.run(job, timeout * 4)
    if "@@COMPILED 0" not in out:
        return [f"{slug}: reference solution does not compile with tcc in the guest:\n"
                f"{out[-3000:]}"]
    res = parse(out)
    if res["failed"] or res["done"] is None or res["passed"] != res["started"] \
            or res["passed"] == 0:
        return [f"{slug}: reference solution fails in the guest "
                f"({res['passed']}/{res['started']} passed)\n  " + "\n  ".join(res["failed"])
                + "\n" + out[-2000:]]
    if res["warnings"]:
        return [f"{slug}: reference solution triggers harness warnings in the guest:\n  "
                + "\n  ".join(res["warnings"])]
    return []


# Compiles the README programs the way the lesson tells the learner to,
# with the guest's gcc, and checks the terminal's tools and user.
DEMO_RUN_SH = """\
if make --version >/dev/null 2>&1; then echo "@@MAKE 0"; else echo "@@MAKE 1"; fi
echo "@@ID $(id learner 2>&1)"
for f in {names}; do
  echo "@@DEMO $f"
  gcc -std=gnu11 -Wall -Wextra -o demo "$f" -lpthread 2>&1
  echo "@@DEMOEND $f $?"
done
for p in {programs}; do
  if path=$(command -v "$p"); then
    echo "@@CMD $p 0"
    case $path in
      /*) echo "@@HELP $p"; timeout 5 "$p" --help </dev/null 2>&1 | head -200; echo "@@HELPEND $p" ;;
    esac
  else
    echo "@@CMD $p 1"
  fi
done
"""


PROGRAM_NAME = re.compile(r"[\w.+-]+")


def option_problems(name: str, options: list[str], help_text: str) -> list[str]:
    """The options that a busybox applet's --help text does not name.

    A long option counts without its =value; a short option word (-la) is
    split into its letters, each of which the help text must name. Option
    arguments (the 5 of -n 5) are not options and are not checked.
    """
    if not help_text.startswith("BusyBox"):
        return []
    letters = set("".join(re.findall(r"(?<![\w-])-([A-Za-z0-9]+)", help_text)))
    longs = set(re.findall(r"--[A-Za-z][\w-]*", help_text))
    bad = []
    for option in options:
        if option.startswith("--"):
            if option.split("=")[0] not in longs:
                bad.append(option)
        elif not set(option[1:]) <= letters:
            bad.append(option)
    return bad


def check_guest_demos(guest: Guest, slug: str) -> list[str]:
    readme = (EXERCISES / slug / "README.md").read_text()
    programs = demo_programs(readme)
    commands = [(command, command_programs(command)) for command in lesson_commands(readme)]
    errors = []
    odd = sorted({name for _, found in commands for name, _ in found
                  if not PROGRAM_NAME.fullmatch(name)})
    for name in odd:
        errors.append(f"{slug}: a lesson command runs {name!r}, which is not a plain program name")
    commands = [(command, [(n, o) for n, o in found if n not in odd]) for command, found in commands]
    used = sorted({name for _, found in commands for name, _ in found})
    job = {name: source.encode() for name, source in programs}
    job["run.sh"] = DEMO_RUN_SH.format(names=" ".join(shlex.quote(name) for name, _ in programs),
                                       programs=" ".join(shlex.quote(p) for p in used)).encode()
    out = guest.run(job, 60 + 30 * len(programs) + 5 * len(used))
    missing = set(re.findall(r"^@@CMD (\S+) 1$", out, re.M))
    helps = dict(re.findall(r"^@@HELP (\S+)\n(.*?)^@@HELPEND \1$", out, re.M | re.S))
    for command, found in commands:
        for name, options in found:
            if name in missing:
                errors.append(f"{slug}: lesson command `{command}` runs {name}, "
                              f"which the guest does not have")
            elif not re.search(rf"^@@CMD {re.escape(name)} 0$", out, re.M):
                errors.append(f"{slug}: lesson command `{command}`: no result for {name} "
                              f"from the guest:\n{out[-2000:]}")
            else:
                for option in option_problems(name, options, helps.get(name, "")):
                    errors.append(f"{slug}: lesson command `{command}` gives {name} {option}, "
                                  f"which the guest's {name} does not take")
    if "@@MAKE 0" not in out:
        errors.append(f"{slug}: make --version fails in the guest:\n{out[-2000:]}")
    if not re.search(r"^@@ID uid=1001\(learner\)", out, re.M):
        errors.append(f"{slug}: the guest has no user learner with uid 1001:\n{out[-2000:]}")
    for name, _ in programs:
        m = re.search(rf"^@@DEMO {re.escape(name)}\n(.*?)^@@DEMOEND {re.escape(name)} (\d+)$",
                      out, re.M | re.S)
        if m is None:
            errors.append(f"{slug}: README program {name}: no result from the guest:\n"
                          f"{out[-2000:]}")
        elif m.group(2) != "0":
            errors.append(f"{slug}: README program {name} does not compile with gcc (TinyCC) "
                          f"in the guest:\n{m.group(1)}")
    return errors


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--guest", action="store_true",
                    help="also run in the website's RISC-V Linux guest")
    ap.add_argument("slugs", nargs="*")
    args = ap.parse_args()
    slugs = args.slugs or sorted(p.parent.parent.name
                                 for p in EXERCISES.glob("*/.meta/config.json"))
    guest = None
    if args.guest:
        vm_dir = Path(os.environ.get("CODELADDER_VM_DIR", ROOT / "image" / "out" / "native"))
        print(f"booting guest from {vm_dir} ...", flush=True)
        guest = Guest(vm_dir)
    all_errors = []
    try:
        for slug in slugs:
            config, errs = load(slug)
            if not errs:
                errs = check_lesson(slug, config) + check_host(slug, config)
            if not errs and guest is not None:
                errs = check_guest(guest, slug, config) + check_guest_demos(guest, slug)
            print(f"{'ok' if not errs else 'FAIL':4} {slug}", flush=True)
            all_errors += errs
    finally:
        if guest is not None:
            guest.close()
    if all_errors:
        print("\n" + "\n\n".join(all_errors))
        return 1
    print(f"\nall {len(slugs)} exercises ok")
    return 0


if __name__ == "__main__":
    sys.exit(main())
