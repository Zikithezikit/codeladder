#!/usr/bin/env python3
"""Regenerate the TinyCC message fixtures in this folder.

Each <name>.c here is a deliberately broken snippet; <name>.txt is what the
website's compiler (tcc in the RISC-V Linux guest) printed for it with
`tcc -Wall -c <name>.c`. The link_*.txt files come from linking
test_copy_file.c with one of the sol_*.c files (or defined_twice_a.c with
defined_twice_b.c, or no_main.c / undefined_symbol.c alone), as the site does.
The job_*.txt files are complete outputs of the website's run.sh for the
copy-file exercise with the solution in job_*.c (captured once by hand).

Usage (needs Docker and a guest VM directory, see tools/check_exercises.py):
    CODELADDER_VM_DIR=image/out/native python3 test/fixtures/tcc/collect.py
"""

import os
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent.parent
sys.path.insert(0, str(ROOT / "tools"))
from check_exercises import Guest  # noqa: E402

LINKED = {"test_copy_file.c", "defined_twice_a.c", "defined_twice_b.c", "no_main.c",
          "undefined_symbol.c"}


def main() -> int:
    files = {p.name: p.read_bytes() for p in HERE.iterdir() if p.suffix in (".c", ".h")}
    script = []
    for name in sorted(files):
        if (not name.endswith(".c") or name in LINKED or name.startswith("sol_")
                or name.startswith("job_")):
            continue
        out = name[:-2]
        script.append(f'echo "@@SNIP {out}"; tcc -Wall -c {name} -o /dev/null 2>&1; echo "@@RC $?"')
    for sol in sorted(n for n in files if n.startswith("sol_")):
        script.append(f'echo "@@SNIP link_{sol[:-2]}"; tcc -Wall -o test test_copy_file.c {sol} '
                      f'-lpthread 2>&1; echo "@@RC $?"')
    script.append('echo "@@SNIP link_defined_twice"; tcc -Wall -o p defined_twice_a.c '
                  'defined_twice_b.c 2>&1; echo "@@RC $?"')
    script.append('echo "@@SNIP no_main"; tcc -Wall -o p no_main.c 2>&1; echo "@@RC $?"')
    script.append('echo "@@SNIP undefined_symbol"; tcc -Wall -o p undefined_symbol.c 2>&1; '
                  'echo "@@RC $?"')
    script.append('echo "@@SNIP tcc_version"; tcc -v 2>&1; echo "@@RC $?"')
    files["run.sh"] = ("\n".join(script) + "\n").encode()

    vm_dir = Path(os.environ.get("CODELADDER_VM_DIR", ROOT / "image" / "out" / "native"))
    guest = Guest(vm_dir)
    try:
        output = guest.run(files, 300)
    finally:
        guest.close()
    current, lines = None, []
    for line in output.split("\n"):
        if line.startswith("@@SNIP "):
            current, lines = line[7:].strip(), []
        elif line.startswith("@@RC ") and current:
            (HERE / f"{current}.txt").write_text("".join(x + "\n" for x in lines))
            current = None
        elif current:
            lines.append(line)
    return 0


if __name__ == "__main__":
    sys.exit(main())
