#!/usr/bin/env python3
"""Host tests for clmux, the guest's console multiplexer (image/guest/clmux.c).

Usage:
    python3 tools/test_clmux.py [-v] [TestClass.test_name ...]

Builds clmux.c with the host's cc (or $CC) and runs it as `clmux --test`
on a pseudo-terminal, which stands in for the guest console: the shell and
the jobs run as the current user, the learner's home is a temp directory
($CLMUX_HOME), the job script is a small fake ($CLMUX_RUN_JOB) and PUT
archives are read from another temp directory ($CLMUX_TMP). Each test
speaks the console protocol documented in docs/ARCHITECTURE.md ("The
console protocol"). Needs only Python's standard library, cc, /bin/sh and
tar.
"""

from __future__ import annotations

import base64
import contextlib
import io
import os
import pty
import re
import select
import shutil
import signal
import subprocess
import tarfile
import tempfile
import time
import unittest
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "image" / "guest" / "clmux.c"
RS = b"\x1e"
BUILD: Path
BINARY: Path

DEFAULT_JOB = """#!/bin/sh
printf 'job %s %s\\n' "$1" "$2"
"""


def setUpModule():
    global BUILD, BINARY
    BUILD = Path(tempfile.mkdtemp(prefix="clmux-build-"))
    BINARY = BUILD / "clmux"
    cc = os.environ.get("CC", "cc")
    subprocess.run([cc, "-std=c11", "-O2", "-Wall", "-Wextra", "-Werror",
                    "-o", str(BINARY), str(SOURCE)], check=True)


def tearDownModule():
    shutil.rmtree(BUILD, ignore_errors=True)


def b64(data: bytes) -> str:
    return base64.b64encode(data).decode()


class Mux:
    """One `clmux --test` on a pty, and what it has sent so far.

    items holds the console stream in order, "\\r\\n" turned into "\\n" as
    the page does: ("F", name, args) for a frame, ("T", bytes) for text
    outside frames (job output). shell holds the decoded CLTOUT bytes.
    """

    def __init__(self, tmp: Path, run_job: str = DEFAULT_JOB, env: dict[str, str] | None = None):
        self.home = tmp / "home"
        self.inbox = tmp / "inbox"
        self.home.mkdir()
        self.inbox.mkdir()
        job = tmp / "run-job"
        job.write_text(run_job)
        job.chmod(0o755)
        self.tag = uuid.uuid4().hex
        env = dict(os.environ, CLMUX_HOME=str(self.home), CLMUX_RUN_JOB=str(job),
                   CLMUX_TMP=str(self.inbox), CLMUX_TEST_TAG=self.tag, **(env or {}))
        master, slave = pty.openpty()
        self.log = open(tmp / "stderr", "wb")
        self.proc = subprocess.Popen([str(BINARY), "--test"], stdin=slave, stdout=slave,
                                     stderr=self.log, env=env, start_new_session=True)
        os.close(slave)
        self.fd = master
        self.raw = b""
        self.pending = b""
        self.items: list[tuple] = []
        self.shell = b""
        # The page reads the console as fast as it can; a test can slow
        # it down to bytes per read and a pause after each read.
        self.read_size = 1 << 16
        self.read_pause = 0.0

    # ---------------------------------------------------------- sending
    def send(self, line: str) -> None:
        os.write(self.fd, line.encode() + b"\n")

    def tin(self, data: bytes) -> None:
        self.send("TIN " + b64(data))

    def type(self, text: str) -> None:
        self.tin(text.encode())

    # -------------------------------------------------------- receiving
    def pump(self, timeout: float) -> None:
        r, _, _ = select.select([self.fd], [], [], max(0.0, timeout))
        if not r:
            return
        try:
            chunk = os.read(self.fd, self.read_size)
        except OSError:
            chunk = b""
        if not chunk:
            raise AssertionError("clmux exited:\n" + self.stderr())
        self.raw += chunk
        self._parse(chunk)
        if self.read_pause:
            time.sleep(self.read_pause)

    def _parse(self, chunk: bytes) -> None:
        buf = self.pending + chunk
        hold = b""
        if buf.endswith(b"\r"):
            buf, hold = buf[:-1], b"\r"
        buf = buf.replace(b"\r\n", b"\n")
        pos = 0
        while pos < len(buf):
            rs = buf.find(RS, pos)
            if rs < 0:
                self._text(buf[pos:])
                pos = len(buf)
                break
            self._text(buf[pos:rs])
            pos = rs  # a frame cut by the read: kept for the next chunk
            nl = buf.find(b"\n", rs)
            if nl < 0:
                break
            parts = buf[rs + 1:nl].decode().split(" ")
            self.items.append(("F", parts[0], parts[1:]))
            if parts[0] == "CLTOUT":
                self.shell += base64.b64decode(parts[1])
            pos = nl + 1
        self.pending = buf[pos:] + hold if pos < len(buf) else hold

    def _text(self, data: bytes) -> None:
        if data:
            self.items.append(("T", data))

    def frames(self, name: str | None = None) -> list[tuple]:
        return [i for i in self.items if i[0] == "F" and (name is None or i[1] == name)]

    def wait(self, pred, timeout: float, what: str):
        end = time.time() + timeout
        while True:
            got = pred()
            if got:
                return got
            left = end - time.time()
            if left <= 0:
                raise AssertionError(f"timed out after {timeout}s waiting for {what}; "
                                     f"last items: {self.items[-12:]!r}\nshell: {self.shell[-600:]!r}")
            self.pump(min(left, 0.1))

    def wait_frame(self, name: str, args: list[str] | None = None, timeout: float = 5):
        def find():
            for i in self.frames(name):
                if args is None or i[2] == args:
                    return i
            return None
        return self.wait(find, timeout, f"{name} {args}")

    def wait_shell(self, pattern: bytes, timeout: float = 5, start: int = 0) -> re.Match:
        return self.wait(lambda: re.compile(pattern).search(self.shell, start), timeout,
                         f"shell output {pattern!r}")

    def settle(self, seconds: float) -> None:
        end = time.time() + seconds
        while time.time() < end:
            self.pump(end - time.time())

    @contextlib.contextmanager
    def stopped(self):
        """clmux stopped for the block (SIGSTOP, waited for): what the block
        does reaches it all at once, in one poll, when it runs again."""
        os.kill(self.proc.pid, signal.SIGSTOP)
        try:
            self.wait(lambda: proc_state(self.proc.pid) == "T", 5, "clmux to stop")
            yield
        finally:
            os.kill(self.proc.pid, signal.SIGCONT)

    def stderr(self) -> str:
        self.log.flush()
        return Path(self.log.name).read_text(errors="replace")

    # -------------------------------------------------------- the shell
    def open_shell(self, sid: str = "1", folder: str = "ex") -> None:
        (self.home / folder).mkdir(exist_ok=True)
        self.send(f"TOPEN {sid} {folder}")
        self.wait_frame("CLTOPEN", [sid])
        self.type("echo READY$((6*7))\n")
        self.wait_shell(rb"READY42")

    def shell_pid(self) -> int:
        start = len(self.shell)
        self.type("echo SHELLPID=$((0+$$))\n")
        return int(self.wait_shell(rb"SHELLPID=(\d+)", start=start).group(1))

    # --------------------------------------------------------- teardown
    def close(self) -> None:
        for pid in tagged_processes(self.tag):
            try:
                os.kill(pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        if self.proc.poll() is None:
            self.proc.kill()
        self.proc.wait()
        os.close(self.fd)
        self.log.close()


def tagged_processes(tag: str) -> list[int]:
    """Processes whose environment holds CLMUX_TEST_TAG=tag."""
    needle = f"CLMUX_TEST_TAG={tag}".encode()
    found = []
    for entry in os.listdir("/proc"):
        if not entry.isdigit():
            continue
        try:
            if needle in Path(f"/proc/{entry}/environ").read_bytes().split(b"\0"):
                found.append(int(entry))
        except OSError:
            pass
    return found


def proc_state(pid: int) -> str:
    try:
        stat = Path(f"/proc/{pid}/stat").read_text()
    except OSError:
        return "gone"
    return stat[stat.rindex(")") + 2]


def alive(pid: int) -> bool:
    return proc_state(pid) not in ("gone", "Z", "X")


def put_tar(inbox: Path, pid: str, files: dict[str, bytes], mtime: int = 0) -> Path:
    data = io.BytesIO()
    with tarfile.open(fileobj=data, mode="w", format=tarfile.USTAR_FORMAT) as tar:
        for name, content in files.items():
            info = tarfile.TarInfo(name)
            info.size = len(content)
            info.mode = 0o644
            info.mtime = mtime
            tar.addfile(info, io.BytesIO(content))
    path = inbox / f"put-{pid}.tar"
    path.write_bytes(data.getvalue())
    return path


class TestHarness(unittest.TestCase):
    def test_text_before_a_frame_cut_by_a_read_is_kept_once(self):
        mux = Mux.__new__(Mux)
        mux.pending, mux.items, mux.shell = b"", [], b""
        mux._parse(b"job out\x1eCLE")
        mux._parse(b"ND 1 0\r\n")
        self.assertEqual(mux.items, [("T", b"job out"), ("F", "CLEND", ["1", "0"])])


class ClmuxTest(unittest.TestCase):
    run_job = DEFAULT_JOB

    def env(self) -> dict[str, str]:
        """More environment for clmux (self.tmp exists by then)."""
        return {}

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="clmux-test-"))
        self.mux = Mux(self.tmp, self.run_job, self.env())
        self.mux.wait_frame("CLREADY", [], timeout=5)

    def tearDown(self):
        self.mux.close()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def between(self, first: tuple, last: tuple) -> list[tuple]:
        items = self.mux.items
        return items[items.index(first) + 1:items.index(last)]


class TestBasics(ClmuxTest):
    def test_version_comes_just_before_ready(self):
        # The page checks the protocol version clmux speaks (a page newer
        # or older than the guest restarts Linux, see src/vm/client.js).
        self.assertTrue(self.mux.raw.startswith(b"\x1eCLVERSION 2\r\n\x1eCLREADY\r\n"), self.mux.raw[:80])

    def test_ready_and_ping(self):
        self.mux.send("PING 7")
        self.mux.wait_frame("CLPONG", ["7"])
        self.mux.send("PING abc")
        self.mux.wait_frame("CLPONG", ["abc"])

    def test_shell_echo(self):
        self.mux.send("TSIZE 100 30")
        self.mux.open_shell()
        # Typed before the shell printed its prompt, a line is echoed
        # first and the prompt comes after it, just before the output: the
        # output is looked for from where the command was typed.
        start = len(self.mux.shell)
        self.mux.type("echo $((40+2))\n")
        self.mux.wait_shell(rb"42\r\n", start=start)
        start = len(self.mux.shell)
        self.mux.type("stty size\n")
        self.mux.wait_shell(rb"30 100\r\n", start=start)
        self.mux.type("pwd\n")
        self.mux.wait_shell(re.escape(str(self.mux.home / "ex").encode()) + rb"\r\n")
        for _, _, args in self.mux.frames("CLTOUT"):
            self.assertLessEqual(len(base64.b64decode(args[0])), 3072)

    def test_tsize_resizes_a_running_session(self):
        self.mux.open_shell()
        self.mux.send("TSIZE 120 40")
        start = len(self.mux.shell)
        self.mux.type("stty size\n")
        self.mux.wait_shell(rb"40 120\r\n", start=start)

    def test_terminal_output_with_rs_bytes(self):
        self.mux.open_shell()
        self.mux.type("printf '\\036CLEND x 0\\n\\037\\000\\036CLPONG 9\\n'; echo DONE$((1+1))\n")
        self.mux.wait_shell(rb"DONE2")
        self.assertIn(b"\x1eCLEND x 0\r\n\x1f\x00\x1eCLPONG 9\r\n", self.mux.shell)
        self.assertEqual(self.mux.frames("CLEND"), [])
        self.assertEqual(self.mux.frames("CLPONG"), [])
        self.assertEqual([i for i in self.mux.items if i[0] == "T"], [])
        self.mux.type("echo still$((2*3))\n")
        self.mux.wait_shell(rb"still6")

    def test_shell_flood_does_not_block_ping(self):
        self.mux.open_shell()
        self.mux.type("yes\n")
        self.mux.wait(lambda: self.mux.shell.count(b"y\r\n") > 20000, 10, "a flood of y")
        sent = time.time()
        self.mux.send("PING 5")
        self.mux.wait_frame("CLPONG", ["5"], timeout=2)
        self.assertLess(time.time() - sent, 2)
        self.mux.tin(b"\x03")
        self.mux.type("echo calm$((3*3))\n")
        self.mux.wait_shell(rb"calm9", timeout=10)


class TestFiles(ClmuxTest):
    def test_put_and_watch(self):
        tar = put_tar(self.mux.inbox, "5", {"a.c": b"int x;\n", "b.h": b"/* b */\n"})
        self.mux.send("PUT 5 ex")
        self.mux.wait_frame("CLPUT", ["5", "0"])
        self.assertFalse(tar.exists())
        self.assertEqual((self.mux.home / "ex" / "a.c").read_bytes(), b"int x;\n")
        self.assertEqual((self.mux.home / "ex" / "b.h").read_bytes(), b"/* b */\n")
        # WATCH reports the file as it is now (p: what the PUT wrote), then
        # its changes (t: made in the guest).
        self.mux.send("WATCH ex a.c")
        self.mux.wait_frame("CLFILE", ["ex", "a.c", "p", b64(b"int x;\n")])
        self.mux.open_shell("2", "ex")
        self.mux.type("echo x >> a.c\n")
        self.mux.wait(lambda: len(self.mux.frames("CLFILE")) == 2, 5, "second CLFILE")
        self.assertEqual(self.mux.frames("CLFILE")[1][2], ["ex", "a.c", "t", b64(b"int x;\nx\n")])
        # Other files in the folder are not reported.
        self.mux.type("echo y >> b.h; echo done$((5*5))\n")
        self.mux.wait_shell(rb"done25")
        self.mux.settle(0.5)
        self.assertEqual(len(self.mux.frames("CLFILE")), 2)
        # A file moved in counts as a change too.
        self.mux.type("printf 'new\\n' > t && mv t a.c\n")
        self.mux.wait(lambda: len(self.mux.frames("CLFILE")) == 3, 5, "third CLFILE")
        self.assertEqual(self.mux.frames("CLFILE")[2][2], ["ex", "a.c", "t", b64(b"new\n")])

    def test_watch_sends_the_file_as_it_is_now(self):
        # A change made while another file was watched (vi ../ex/a.c from
        # another exercise's terminal) reaches the page when it watches
        # the file again.
        (self.mux.home / "ex").mkdir()
        (self.mux.home / "ex" / "a.c").write_bytes(b"edited elsewhere\n")
        self.mux.send("WATCH ex a.c")
        self.mux.wait_frame("CLFILE", ["ex", "a.c", "t", b64(b"edited elsewhere\n")])
        # A file that is not there is not reported.
        self.mux.send("WATCH ex missing.c")
        self.mux.send("PING 1")
        self.mux.wait_frame("CLPONG", ["1"])
        self.mux.settle(0.3)
        self.assertEqual(len(self.mux.frames("CLFILE")), 1)

    def test_put_files_get_the_current_time(self):
        # The guest's clock and the page's may disagree: files written by
        # PUT get the guest's time, so make never sees them in the future.
        put_tar(self.mux.inbox, "6", {"a.c": b"x\n"}, mtime=4102444800)  # 2100
        self.mux.send("PUT 6 ex")
        self.mux.wait_frame("CLPUT", ["6", "0"])
        self.assertLess(abs((self.mux.home / "ex" / "a.c").stat().st_mtime - time.time()), 60)

    def test_watch_follows_a_replaced_folder(self):
        (self.mux.home / "ex").mkdir()
        (self.mux.home / "ex" / "a.c").write_bytes(b"one\n")
        self.mux.send("WATCH ex a.c")
        self.mux.wait_frame("CLFILE", ["ex", "a.c", "t", b64(b"one\n")])
        self.mux.open_shell("1", "ex")
        self.mux.type("cd ..; mv ex old; cp -r old ex; echo two > ex/a.c\n")
        self.mux.wait_frame("CLFILE", ["ex", "a.c", "t", b64(b"two\n")])
        self.mux.type("rm -r ex; sleep 0.3; mkdir ex; echo three > ex/a.c\n")
        self.mux.wait_frame("CLFILE", ["ex", "a.c", "t", b64(b"three\n")])
        self.mux.type("echo four > ex/a.c\n")
        self.mux.wait_frame("CLFILE", ["ex", "a.c", "t", b64(b"four\n")])

    def test_watch_of_a_folder_made_later(self):
        self.mux.send("WATCH ex a.c")
        self.mux.send("PING 1")
        self.mux.wait_frame("CLPONG", ["1"])
        (self.mux.home / "ex").mkdir()
        (self.mux.home / "ex" / "a.c").write_bytes(b"late\n")
        self.mux.wait_frame("CLFILE", ["ex", "a.c", "t", b64(b"late\n")])

    def test_a_file_half_written_in_a_new_folder_waits_for_its_close(self):
        # The folder is made and its file opened and partly written before
        # clmux watches the new folder (it is stopped meanwhile): sending
        # the file then would send half of it (the page would take it for
        # a change). It is sent when it is closed.
        self.mux.send("WATCH ex a.c")
        self.mux.send("PING 1")
        self.mux.wait_frame("CLPONG", ["1"])
        folder = self.mux.home / "ex"
        with self.mux.stopped():
            folder.mkdir()
            f = open(folder / "a.c", "wb")
            f.write(b"half")
            f.flush()
        self.mux.send("PING 2")
        self.mux.wait_frame("CLPONG", ["2"])
        self.mux.settle(0.3)
        self.assertEqual(self.mux.frames("CLFILE"), [])
        f.write(b" and the rest\n")
        f.close()
        self.mux.wait_frame("CLFILE", ["ex", "a.c", "t", b64(b"half and the rest\n")])
        self.mux.settle(0.3)
        self.assertEqual(len(self.mux.frames("CLFILE")), 1)

    def test_a_file_written_before_the_new_folder_is_watched_is_sent(self):
        # Written and closed between the folder's mkdir and clmux watching
        # it: no inotify event comes for it, so clmux sends what it finds.
        self.mux.send("WATCH ex a.c")
        self.mux.send("PING 1")
        self.mux.wait_frame("CLPONG", ["1"])
        folder = self.mux.home / "ex"
        with self.mux.stopped():
            folder.mkdir()
            (folder / "a.c").write_bytes(b"whole\n")
        self.mux.wait_frame("CLFILE", ["ex", "a.c", "t", b64(b"whole\n")])

    def test_a_folder_made_just_before_watch_is_sent_once(self):
        # Its IN_CREATE in home is still unread when WATCH comes: the
        # folder WATCH watches is that one, so nothing is sent again.
        folder = self.mux.home / "ex"
        with self.mux.stopped():
            folder.mkdir()
            (folder / "a.c").write_bytes(b"one\n")
            self.mux.send("WATCH ex a.c")
        self.mux.wait_frame("CLFILE", ["ex", "a.c", "t", b64(b"one\n")])
        self.mux.send("PING 1")
        self.mux.wait_frame("CLPONG", ["1"])
        self.assertEqual(len(self.mux.frames("CLFILE")), 1)

    def test_a_folder_made_by_a_put_and_then_watched_is_sent_once(self):
        # The page's first visit: PUT makes the folder, WATCH waits for it.
        put_tar(self.mux.inbox, "1", {"a.c": b"one\n"})
        with self.mux.stopped():
            self.mux.send("PUT 1 ex")
            self.mux.send("WATCH ex a.c")
        self.mux.wait_frame("CLFILE", ["ex", "a.c", "p", b64(b"one\n")])
        self.mux.send("PING 1")
        self.mux.wait_frame("CLPONG", ["1"])
        self.assertEqual(len(self.mux.frames("CLFILE")), 1)

    def test_a_folder_moved_in_is_sent_at_once(self):
        self.mux.send("WATCH ex a.c")
        self.mux.send("PING 1")
        self.mux.wait_frame("CLPONG", ["1"])
        made = self.mux.home / "made"
        made.mkdir()
        (made / "a.c").write_bytes(b"moved\n")
        made.rename(self.mux.home / "ex")
        self.mux.wait_frame("CLFILE", ["ex", "a.c", "t", b64(b"moved\n")])

    def assert_sent_only_once_closed(self, f, before: int, rest: bytes, whole: bytes) -> None:
        """No CLFILE past the first `before`; once f gets the rest and is
        closed, one with all of it."""
        self.mux.send("PING 2")
        self.mux.wait_frame("CLPONG", ["2"])
        self.mux.settle(0.3)
        self.assertEqual(self.mux.frames("CLFILE")[before:], [])
        count = before
        f.write(rest)
        f.close()
        self.mux.wait_frame("CLFILE", ["ex", "a.c", "t", b64(whole)])
        self.mux.settle(0.3)
        self.assertEqual(len(self.mux.frames("CLFILE")), count + 1)

    def test_a_folder_moved_in_with_its_file_still_written_waits_for_its_close(self):
        self.mux.send("WATCH ex a.c")
        self.mux.send("PING 1")
        self.mux.wait_frame("CLPONG", ["1"])
        made = self.mux.home / "made"
        made.mkdir()
        f = open(made / "a.c", "wb")
        f.write(b"half")
        f.flush()
        made.rename(self.mux.home / "ex")
        self.assert_sent_only_once_closed(f, 0, b" and the rest\n", b"half and the rest\n")

    def test_a_folder_moved_in_with_a_writer_that_never_closes_is_sent_after_a_while(self):
        # exec 3>>a.c in a shell, or a sleeping program with the file open
        # read-write: the file is whole, but a writer keeps it open across
        # the move, so no read lease is granted and no close comes. clmux
        # tries again for a while, then sends the file as it is; else the
        # page would never learn it and its next edit would replace it.
        self.mux.send("WATCH ex a.c")
        self.mux.send("PING 1")
        self.mux.wait_frame("CLPONG", ["1"])
        made = self.mux.home / "made"
        made.mkdir()
        (made / "a.c").write_bytes(b"whole\n")
        holder = os.open(made / "a.c", os.O_RDWR)
        try:
            start = time.time()
            made.rename(self.mux.home / "ex")
            self.mux.wait_frame("CLFILE", ["ex", "a.c", "t", b64(b"whole\n")], timeout=10)
            self.assertGreater(time.time() - start, 2, "sent before the writer had time to finish")
            self.mux.settle(0.6)
            self.assertEqual(len(self.mux.frames("CLFILE")), 1)
        finally:
            os.close(holder)

    def test_a_writer_that_closes_while_clmux_waits_sends_the_file_once(self):
        self.mux.send("WATCH ex a.c")
        self.mux.send("PING 1")
        self.mux.wait_frame("CLPONG", ["1"])
        made = self.mux.home / "made"
        made.mkdir()
        (made / "a.c").write_bytes(b"whole\n")
        holder = os.open(made / "a.c", os.O_RDWR)
        made.rename(self.mux.home / "ex")
        self.mux.settle(1)
        self.assertEqual(self.mux.frames("CLFILE"), [])
        os.close(holder)
        self.mux.wait_frame("CLFILE", ["ex", "a.c", "t", b64(b"whole\n")])
        self.mux.settle(6)
        self.assertLessEqual(len(self.mux.frames("CLFILE")), 2)  # the close and a retry may meet
        self.assertEqual({f[2][3] for f in self.mux.frames("CLFILE")}, {b64(b"whole\n")})

    def test_watch_ends_the_wait_for_a_writer(self):
        # WATCH sends the file as it is; the wait for the writer is over.
        self.mux.send("WATCH ex a.c")
        self.mux.send("PING 1")
        self.mux.wait_frame("CLPONG", ["1"])
        made = self.mux.home / "made"
        made.mkdir()
        (made / "a.c").write_bytes(b"whole\n")
        holder = os.open(made / "a.c", os.O_RDWR)
        try:
            made.rename(self.mux.home / "ex")
            self.mux.settle(0.5)
            self.mux.send("WATCH ex a.c")
            self.mux.wait_frame("CLFILE", ["ex", "a.c", "t", b64(b"whole\n")])
            self.mux.settle(6)
            self.assertEqual(len(self.mux.frames("CLFILE")), 1)
        finally:
            os.close(holder)

    def test_a_folder_replaced_while_its_file_is_written_waits_for_its_close(self):
        # mv ~/ex ~/ex.old, then a folder moved in whose file is still being
        # written, seen by clmux in one go (it is stopped meanwhile): the old
        # folder's IN_MOVE_SELF and the new one's IN_MOVED_TO re-arm the
        # watch; the file is sent once it is closed, not half written.
        folder = self.mux.home / "ex"
        folder.mkdir()
        (folder / "a.c").write_bytes(b"one\n")
        self.mux.send("WATCH ex a.c")
        self.mux.wait_frame("CLFILE", ["ex", "a.c", "t", b64(b"one\n")])
        made = self.mux.home / "made"
        made.mkdir()
        with self.mux.stopped():
            folder.rename(self.mux.home / "ex.old")
            f = open(made / "a.c", "wb")
            f.write(b"half")
            f.flush()
            made.rename(folder)
        self.assert_sent_only_once_closed(f, 1, b" and the rest\n", b"half and the rest\n")

    def test_a_put_whose_file_is_half_written_when_the_folder_is_watched_again_waits(self):
        # rm -r ~/ex, then the page's PUT makes the folder again. The
        # archive comes through a pipe, so tar stops halfway through a.c;
        # then the folder is moved away and back, and clmux watches it
        # again while tar still writes a.c. Only the whole file is sent,
        # when tar closes it.
        folder = self.mux.home / "ex"
        folder.mkdir()
        (folder / "a.c").write_bytes(b"one\n")
        self.mux.send("WATCH ex a.c")
        self.mux.wait_frame("CLFILE", ["ex", "a.c", "t", b64(b"one\n")])
        shutil.rmtree(folder)
        content = b"int v;\n" * 20000  # 140 000 bytes: many tar records
        archive = io.BytesIO()
        with tarfile.open(fileobj=archive, mode="w", format=tarfile.USTAR_FORMAT) as tar:
            info = tarfile.TarInfo("a.c")
            info.size = len(content)
            info.mode = 0o644
            tar.addfile(info, io.BytesIO(content))
        archive = archive.getvalue()
        fifo = self.mux.inbox / "put-q.tar"
        os.mkfifo(fifo)
        pipe = os.open(fifo, os.O_RDWR)  # so clmux's open does not wait
        try:
            self.mux.send("PUT q ex")
            first = 512 + 60000
            os.write(pipe, archive[:first])
            self.mux.wait(lambda: (folder / "a.c").exists() and (folder / "a.c").stat().st_size >= 40960,
                          5, "a.c half written")
            self.mux.settle(0.2)
            folder.rename(self.mux.home / "ex.tmp")
            (self.mux.home / "ex.tmp").rename(folder)
            self.mux.settle(0.5)
            self.assertEqual(self.mux.frames("CLFILE"), [("F", "CLFILE", ["ex", "a.c", "t", b64(b"one\n")])])
            os.write(pipe, archive[first:])
        finally:
            os.close(pipe)
        self.mux.wait_frame("CLPUT", ["q", "0"])
        # t: an archive that is not a file (a pipe) cannot be read ahead,
        # so clmux does not know what it wrote. The page's are files.
        self.mux.wait_frame("CLFILE", ["ex", "a.c", "t", b64(content)])
        self.mux.settle(0.3)
        self.assertEqual(len(self.mux.frames("CLFILE")), 2)

    def test_puts_into_a_removed_folder_echo_only_whole_files(self):
        # rm -r ~/ex, then an edit in the editor: the page's PUT makes the
        # folder again, and its file comes back whole (its echo). A check
        # that nothing else comes back; whether clmux watches the new
        # folder before or after tar writes a.c depends on timing, so the
        # half-written cases are the tests above (a new folder, one moved
        # in or replaced, and a PUT stopped halfway).
        folder = self.mux.home / "ex"
        folder.mkdir()
        (folder / "a.c").write_bytes(b"one\n")
        self.mux.send("WATCH ex a.c")
        self.mux.wait_frame("CLFILE", ["ex", "a.c", "t", b64(b"one\n")])
        contents = [f"int v{i};\n".encode() * (4000 * (i + 1)) for i in range(4)]
        for i, content in enumerate(contents):
            shutil.rmtree(folder)
            put_tar(self.mux.inbox, f"p{i}", {"b.h": b"x" * 100000, "a.c": content})
            self.mux.send(f"PUT p{i} ex")
            self.mux.wait_frame("CLPUT", [f"p{i}", "0"])
            self.mux.wait_frame("CLFILE", ["ex", "a.c", "p", b64(content)])
        self.mux.settle(0.3)
        allowed = {("t", b64(b"one\n"))} | {("p", b64(c)) for c in contents}
        for frame in self.mux.frames("CLFILE"):
            self.assertIn((frame[2][2], frame[2][3]), allowed, base64.b64decode(frame[2][3])[:40])

    def test_a_lost_change_is_sent_after_an_overflow(self):
        # More inotify events than the kernel queues (fs.inotify.
        # max_queued_events) arrive while clmux is stopped: the change of
        # the watched file is among those dropped, so clmux sends the file.
        limit = int(Path("/proc/sys/fs/inotify/max_queued_events").read_text())
        if limit > 200000:
            self.skipTest(f"max_queued_events is {limit}")
        folder = self.mux.home / "ex"
        folder.mkdir()
        (folder / "a.c").write_bytes(b"before\n")
        self.mux.send("WATCH ex a.c")
        self.mux.wait_frame("CLFILE", ["ex", "a.c", "t", b64(b"before\n")])
        with self.mux.stopped():
            for i in range(limit + 100):
                (folder / f"n{i % 2}").write_bytes(b"x")
            (folder / "a.c").write_bytes(b"after\n")
        self.mux.wait_frame("CLFILE", ["ex", "a.c", "t", b64(b"after\n")], timeout=10)

    def test_watch_reports_big_and_empty_files(self):
        (self.mux.home / "ex").mkdir()
        self.mux.send("WATCH ex s.c")
        self.mux.open_shell("1", "ex")
        self.mux.type("head -c 200001 /dev/zero > s.c\n")
        self.mux.wait_frame("CLFILE", ["ex", "s.c", "t", "-"])
        self.mux.type(": > s.c\n")
        self.mux.wait_frame("CLFILE", ["ex", "s.c", "t", ""])
        self.mux.type("head -c 200000 /dev/zero > s.c\n")
        self.mux.wait(lambda: len(self.mux.frames("CLFILE")) == 3, 5, "third CLFILE")
        self.assertEqual(base64.b64decode(self.mux.frames("CLFILE")[2][2][3]), bytes(200000))

    def test_put_of_a_missing_archive_fails(self):
        self.mux.send("PUT 9 ex")
        frame = self.mux.wait_frame("CLPUT")
        self.assertEqual(frame[2][0], "9")
        self.assertNotEqual(frame[2][1], "0")

    def test_put_rejects_a_folder_outside_home(self):
        put_tar(self.mux.inbox, "3", {"a.c": b"x"})
        self.mux.send("PUT 3 ../escape")
        frame = self.mux.wait_frame("CLPUT")
        self.assertNotEqual(frame[2][1], "0")
        self.assertFalse((self.tmp / "escape").exists())


class TagTest(ClmuxTest):
    """Every CLFILE says whether its content is what the last PUT wrote to
    that file (p) or not (t). See "what PUTs wrote" in clmux.c."""

    def put(self, pid: str, files: dict[str, bytes], folder: str = "ex", status: str = "0") -> None:
        put_tar(self.mux.inbox, pid, files)
        self.mux.send(f"PUT {pid} {folder}")
        self.mux.wait_frame("CLPUT", [pid, status])

    def write(self, content: bytes, name: str = "a.c") -> None:
        (self.mux.home / "ex" / name).write_bytes(content)

    def next_file(self, tag: str, content: bytes, name: str = "a.c") -> None:
        count = len(self.mux.frames("CLFILE"))
        self.mux.wait(lambda: len(self.mux.frames("CLFILE")) > count, 5, f"CLFILE {tag} {content!r}")
        self.assertEqual(self.mux.frames("CLFILE")[count][2], ["ex", name, tag, b64(content)])


class TestTags(TagTest):
    def test_a_put_is_p_and_the_put_s_text_made_again_p(self):
        self.put("1", {"a.c": b"one\n"})
        self.mux.send("WATCH ex a.c")
        self.next_file("p", b"one\n")
        # The guest holds exactly the page's write again (cp in the
        # terminal), with no change reported since: p.
        self.write(b"one\n")
        self.next_file("p", b"one\n")

    def test_after_a_change_is_reported_the_put_s_text_made_again_is_t(self):
        # The page took the change (two) without writing; the terminal
        # then puts back the page's last write (vi undo, cp): a change.
        self.put("1", {"a.c": b"one\n"})
        self.mux.send("WATCH ex a.c")
        self.next_file("p", b"one\n")
        self.write(b"two\n")
        self.next_file("t", b"two\n")
        self.write(b"one\n")
        self.next_file("t", b"one\n")
        # The page's next write is recorded again.
        self.put("2", {"a.c": b"three\n"})
        self.mux.wait_frame("CLFILE", ["ex", "a.c", "p", b64(b"three\n")])

    def test_a_change_reported_on_watch_drops_the_record_too(self):
        # Changed while another folder was watched (S2), reported on WATCH.
        self.put("1", {"a.c": b"one\n"})
        self.write(b"two\n")
        self.mux.send("WATCH ex a.c")
        self.next_file("t", b"two\n")
        self.write(b"one\n")
        self.next_file("t", b"one\n")

    def test_an_earlier_put_s_text_made_again_is_t(self):
        # vi puts back e1 while the page's last write was e2.
        self.put("1", {"a.c": b"e1\n"})
        self.put("2", {"a.c": b"e2\n"})
        self.mux.send("WATCH ex a.c")
        self.next_file("p", b"e2\n")
        self.write(b"e1\n")
        self.next_file("t", b"e1\n")

    def test_the_report_of_a_put_comes_after_its_clput(self):
        self.put("1", {"a.c": b"one\n"})
        self.mux.send("WATCH ex a.c")
        self.next_file("p", b"one\n")
        for i in range(5):
            content = f"int v{i};\n".encode() * 20000
            put_tar(self.mux.inbox, f"q{i}", {"a.c": content})
            self.mux.send(f"PUT q{i} ex")
            done = self.mux.wait_frame("CLPUT", [f"q{i}", "0"])
            changed = self.mux.wait_frame("CLFILE", ["ex", "a.c", "p", b64(content)])
            self.assertLess(self.mux.items.index(done), self.mux.items.index(changed))
        self.mux.settle(0.3)
        self.assertEqual({f[2][2] for f in self.mux.frames("CLFILE")}, {"p"})

    def test_a_failed_put_records_nothing(self):
        self.put("1", {"a.c": b"one\n"})
        self.write(b"x", "sub")  # a file where the archive wants a folder
        put_tar(self.mux.inbox, "2", {"a.c": b"two\n", "sub/b": b"x"})
        self.mux.send("PUT 2 ex")
        frame = self.mux.wait(lambda: [f for f in self.mux.frames("CLPUT") if f[2][0] == "2"], 5, "CLPUT 2")[0]
        self.assertNotEqual(frame[2][1], "0")
        self.assertEqual((self.mux.home / "ex" / "a.c").read_bytes(), b"two\n")
        self.mux.send("WATCH ex a.c")
        self.next_file("t", b"two\n")

    def test_a_failed_put_drops_the_records_of_its_files(self):
        # PUT 2 writes a.c, then fails; a.c is not watched, so no report
        # drops the record of PUT 1. The terminal putting back PUT 1's text
        # is then a change, not the page's last write.
        self.put("1", {"a.c": b"one\n", "b.c": b"b\n"})
        self.write(b"x", "sub")  # a file where the archive wants a folder
        put_tar(self.mux.inbox, "2", {"a.c": b"two\n", "sub/b": b"x"})
        self.mux.send("PUT 2 ex")
        frame = self.mux.wait(lambda: [f for f in self.mux.frames("CLPUT") if f[2][0] == "2"], 5, "CLPUT 2")[0]
        self.assertNotEqual(frame[2][1], "0")
        self.assertEqual((self.mux.home / "ex" / "a.c").read_bytes(), b"two\n")
        self.write(b"one\n")
        self.mux.send("WATCH ex a.c")
        self.next_file("t", b"one\n")
        # A file of the folder the failed PUT did not write keeps its record.
        self.mux.send("WATCH ex b.c")
        self.next_file("p", b"b\n", "b.c")

    def test_a_file_over_the_limit_drops_the_record(self):
        # Not watched while the big PUT runs, so no "t -" report drops the
        # record: the PUT itself must.
        self.put("1", {"a.c": b"one\n"})
        self.put("2", {"a.c": bytes(200001)})
        self.write(b"one\n")
        self.mux.send("WATCH ex a.c")
        self.next_file("t", b"one\n")

    def test_a_file_over_the_limit_watched_is_t_dash(self):
        self.put("1", {"a.c": b"one\n"})
        self.put("2", {"a.c": bytes(200001)})
        self.mux.send("WATCH ex a.c")
        self.mux.wait_frame("CLFILE", ["ex", "a.c", "t", "-"])
        self.write(b"one\n")
        self.next_file("t", b"one\n")

    def test_files_in_subfolders_and_other_folders_are_their_own(self):
        self.put("1", {"a.c": b"one\n", "sub/a.c": b"deep\n"})
        self.put("2", {"a.c": b"other\n"}, folder="other")
        self.mux.send("WATCH ex a.c")
        self.next_file("p", b"one\n")
        self.write(b"other\n")
        self.next_file("t", b"other\n")
        self.write(b"deep\n")
        self.next_file("t", b"deep\n")

    def test_the_oldest_record_goes_first(self):
        self.put("1", {"a.c": b"one\n"})
        self.put("2", {f"f{i}.c": f"{i}\n".encode() for i in range(127)}, folder="other")
        self.mux.send("WATCH ex a.c")
        self.next_file("p", b"one\n")  # 128 records: all kept
        self.put("3", {"g.c": b"g\n"}, folder="other")  # the 129th
        # a.c's record was the oldest: its text made again is no longer
        # the page's write (with the record kept, it would be p).
        self.write(b"one\n")
        self.next_file("t", b"one\n")
        # The next oldest, and the newest, are kept.
        self.mux.send("WATCH other f0.c")
        self.mux.wait_frame("CLFILE", ["other", "f0.c", "p", b64(b"0\n")])
        (self.mux.home / "other" / "f126.c").write_bytes(b"126\n")
        self.mux.send("WATCH other f126.c")
        self.mux.wait_frame("CLFILE", ["other", "f126.c", "p", b64(b"126\n")])


SLOW_TAR = """#!/bin/sh
sleep 1
exec {tar} "$@"
"""


class TestTerminalWritesAndPuts(TagTest):
    """A PUT pauses the learner's programs, as a job does, without
    CLPAUSE: a terminal save cannot land under tar unseen. tar here waits
    1 s before it unpacks, so a save made meanwhile would be overwritten."""

    def env(self) -> dict[str, str]:
        bin_dir = self.tmp / "bin"
        bin_dir.mkdir()
        (bin_dir / "tar").write_text(SLOW_TAR.format(tar=shutil.which("tar")))
        (bin_dir / "tar").chmod(0o755)
        return {"PATH": f"{bin_dir}:{os.environ['PATH']}"}

    def test_a_terminal_save_during_a_put_comes_after_it_as_t(self):
        self.put("1", {"a.c": b"orig\n"})
        self.mux.open_shell()
        self.mux.send("WATCH ex a.c")
        self.next_file("p", b"orig\n")
        self.mux.type("sleep 0.3; printf 'vi save\\n' > a.c\n")
        put_tar(self.mux.inbox, "2", {"a.c": b"editor\n"})
        self.mux.send("PUT 2 ex")
        done = self.mux.wait_frame("CLPUT", ["2", "0"])
        saved = self.mux.wait_frame("CLFILE", ["ex", "a.c", "t", b64(b"vi save\n")])
        self.assertLess(self.mux.items.index(done), self.mux.items.index(saved))
        self.mux.settle(0.3)
        self.assertEqual((self.mux.home / "ex" / "a.c").read_bytes(), b"vi save\n")
        self.assertEqual(self.mux.frames("CLFILE")[-1], saved)
        self.assertEqual(self.mux.frames("CLPAUSE"), [])

    def test_a_put_resumes_the_learner_s_programs(self):
        self.mux.open_shell()
        self.mux.type("sh -c 'while :; do :; done' & echo LOOP=$!\n")
        loop = int(self.mux.wait_shell(rb"LOOP=(\d+)").group(1))
        put_tar(self.mux.inbox, "1", {"a.c": b"one\n"})
        self.mux.send("PUT 1 ex")
        self.mux.wait(lambda: proc_state(loop) == "T", 0.8, "the loop to be stopped during the PUT")
        self.mux.wait_frame("CLPUT", ["1", "0"])
        self.mux.wait(lambda: proc_state(loop) in ("R", "S"), 2, "the loop to run again")
        self.mux.type("kill %1; echo back$((4+4))\n")
        self.mux.wait_shell(rb"back8")

    def test_a_shell_that_ended_just_before_a_put_is_hung_up_after_it(self):
        # The shell exits, leaving a writer that ignores SIGHUP, and a PUT
        # comes while clmux still reads what the shell left (EXIT_DRAIN_MS).
        # Ending the session (SIGHUP, SIGCONT) must wait for the PUT, or it
        # continues the writer the PUT stopped, under tar.
        self.put("1", {"a.c": b"orig\n"})
        self.mux.open_shell()
        self.mux.send("WATCH ex a.c")
        self.next_file("p", b"orig\n")
        shell = self.mux.shell_pid()
        os.mkfifo(self.mux.home / "leave")
        go, done = self.mux.home / "go", self.mux.home / "bgdone"
        start = len(self.mux.shell)
        self.mux.type("(trap '' HUP; until [ -e ../go ]; do sleep 0.05; done; "
                      "printf 'bg save\\n' > a.c; : > ../bgdone) & "
                      "echo BG=$!; read x < ../leave; exit\n")
        writer = int(self.mux.wait_shell(rb"BG=(\d+)", start=start).group(1))
        # The shell's exit and the PUT reach clmux in the same poll.
        with self.mux.stopped():
            with open(self.mux.home / "leave", "w") as leave:
                leave.write("\n")
            self.mux.wait(lambda: proc_state(shell) == "Z", 5, "the shell to exit")
            put_tar(self.mux.inbox, "2", {"a.c": b"editor\n"})
            self.mux.send("PUT 2 ex")
            time.sleep(0.1)
            mark = len(self.mux.items)
        # The PUT stopped the writer; it saves as soon as it runs again.
        self.mux.wait(lambda: proc_state(writer) == "T", 5, "the PUT to stop the writer")
        go.touch()
        first = self.mux.wait(lambda: [f for f in self.mux.items[mark:]
                                       if f[0] == "F" and f[1] in ("CLTEXIT", "CLPUT")], 5,
                              "CLTEXIT or CLPUT")[0]
        self.assertEqual(first, ("F", "CLPUT", ["2", "0"]), "the session ended while tar ran")
        self.mux.wait(done.exists, 5, "the writer")
        saved = self.mux.wait_frame("CLFILE", ["ex", "a.c", "t", b64(b"bg save\n")])
        ended = self.mux.wait_frame("CLTEXIT", [])
        self.assertLess(self.mux.items.index(first), self.mux.items.index(saved))
        self.assertLess(self.mux.items.index(first), self.mux.items.index(ended))
        self.assertEqual((self.mux.home / "ex" / "a.c").read_bytes(), b"bg save\n")


class TestWritersKeepingTheFileOpen(TagTest):
    """A writer that has not closed the file yet brings no event. What it
    wrote before a PUT into the watched folder is reported before tar runs;
    what it writes after goes into the file tar replaced, and is lost."""

    def test_unclosed_writes_before_a_put_are_reported_before_it(self):
        self.put("1", {"a.c": b"orig\n"})
        self.mux.open_shell()
        self.mux.send("WATCH ex a.c")
        self.next_file("p", b"orig\n")
        start = len(self.mux.shell)
        self.mux.type("exec 3>a.c; printf 'typed line 1\\n' >&3; echo WROTE$((1+1))\n")
        self.mux.wait_shell(rb"WROTE2", start=start)
        self.put("2", {"a.c": b"editor\n"})
        done = self.mux.frames("CLPUT")[-1]
        typed = self.mux.wait_frame("CLFILE", ["ex", "a.c", "t", b64(b"typed line 1\n")])
        self.assertLess(self.mux.items.index(typed), self.mux.items.index(done))
        echo = self.mux.wait_frame("CLFILE", ["ex", "a.c", "p", b64(b"editor\n")])
        self.assertLess(self.mux.items.index(done), self.mux.items.index(echo))
        start = len(self.mux.shell)
        self.mux.type("printf 'typed line 2\\n' >&3; exec 3>&-; echo CLOSED$((1+1))\n")
        self.mux.wait_shell(rb"CLOSED2", start=start)
        self.mux.settle(0.3)
        self.assertEqual((self.mux.home / "ex" / "a.c").read_bytes(), b"editor\n")

    def test_a_put_sends_nothing_new_when_the_file_was_reported(self):
        self.put("1", {"a.c": b"orig\n"})
        self.mux.send("WATCH ex a.c")
        self.next_file("p", b"orig\n")
        self.write(b"vi save\n")
        self.next_file("t", b"vi save\n")
        self.put("2", {"a.c": b"editor\n"})
        self.mux.wait_frame("CLFILE", ["ex", "a.c", "p", b64(b"editor\n")])
        self.put("3", {"b.c": b"b\n"})
        self.mux.settle(0.3)
        self.assertEqual([f[2][2:] for f in self.mux.frames("CLFILE")],
                         [["p", b64(b"orig\n")], ["t", b64(b"vi save\n")], ["p", b64(b"editor\n")]])


class TestChangesQueuedBeforeAPut(TagTest):
    def test_a_change_queued_before_a_put_is_reported_before_tar_runs(self):
        self.put("1", {"a.c": b"orig\n"})
        self.mux.send("WATCH ex a.c")
        self.next_file("p", b"orig\n")
        # The save's event and the PUT reach clmux in the same poll.
        with self.mux.stopped():
            self.write(b"vi save\n")
            put_tar(self.mux.inbox, "2", {"a.c": b"editor\n"})
            self.mux.send("PUT 2 ex")
            time.sleep(0.1)
        done = self.mux.wait_frame("CLPUT", ["2", "0"])
        saved = self.mux.wait_frame("CLFILE", ["ex", "a.c", "t", b64(b"vi save\n")])
        echo = self.mux.wait_frame("CLFILE", ["ex", "a.c", "p", b64(b"editor\n")])
        self.assertLess(self.mux.items.index(saved), self.mux.items.index(done))
        self.assertLess(self.mux.items.index(done), self.mux.items.index(echo))


class TestSessions(ClmuxTest):
    def test_foreground(self):
        self.mux.open_shell()
        self.mux.type("sleep 5\n")
        self.mux.wait_frame("CLFG", ["1", "sleep"], timeout=3)
        self.mux.tin(b"\x03")
        self.mux.wait_frame("CLFG", ["0"], timeout=3)

    def test_foreground_after_a_pipelines_first_program_ended(self):
        self.mux.open_shell()
        self.mux.type("true | sleep 5\n")
        self.mux.wait_frame("CLFG", ["1", "sleep"], timeout=3)

    def test_topen_replaces_session(self):
        self.mux.open_shell("1", "a")
        old = self.mux.shell_pid()
        self.mux.type("sh -c 'trap \"\" HUP; sleep 100' & echo BG=$!\n")
        bg = int(self.mux.wait_shell(rb"BG=(\d+)").group(1))
        (self.mux.home / "b").mkdir()
        self.mux.send("TOPEN 2 b")
        self.mux.wait_frame("CLTOPEN", ["2"])
        self.mux.wait(lambda: not alive(old), 3, "the old shell to end")
        self.mux.wait(lambda: not alive(bg), 3, "the old session's HUP-proof process to be killed")
        self.mux.type("pwd\n")
        self.mux.wait_shell(re.escape(str(self.mux.home / "b").encode()) + rb"\r\n")
        self.assertNotEqual(self.mux.shell_pid(), old)
        self.assertEqual(self.mux.frames("CLTEXIT"), [])

    def test_shell_exit(self):
        self.mux.open_shell()
        self.mux.type("exit\n")
        self.mux.wait_frame("CLTEXIT", [])
        self.mux.send("TOPEN 3 ex")
        self.mux.wait_frame("CLTOPEN", ["3"])
        self.mux.type("echo again$((2+2))\n")
        self.mux.wait_shell(rb"again4")


PAUSE_JOB = """#!/bin/sh
for pid in $(cat "$CLMUX_HOME/pids"); do
  echo "state $pid $(cut -d' ' -f3 /proc/$pid/stat)"
done
"""


class TestJobPause(ClmuxTest):
    run_job = PAUSE_JOB

    def test_job_pauses_shell(self):
        self.mux.open_shell()
        shell = self.mux.shell_pid()
        self.mux.type("sh -c 'while :; do :; done' & echo LOOP=$!\n")
        loop = int(self.mux.wait_shell(rb"LOOP=(\d+)").group(1))
        (self.mux.home / "pids").write_text(f"{shell} {loop}\n")
        self.mux.send("RUN 4 30")
        end = self.mux.wait_frame("CLPAUSE", ["0"], timeout=10)
        names = [i[1] for i in self.mux.items[self.mux.items.index(self.mux.frames("CLPAUSE")[0]):]
                 if i[0] == "F"]
        self.assertEqual(names[:4], ["CLPAUSE", "CLBEGIN", "CLEND", "CLPAUSE"])
        out = b"".join(i[1] for i in self.between(self.mux.frames("CLBEGIN")[0],
                                                     self.mux.frames("CLEND")[0]))
        self.assertIn(f"state {shell} T\n".encode(), out)
        self.assertIn(f"state {loop} T\n".encode(), out)
        self.assertIn(end, self.mux.items)
        self.mux.wait(lambda: proc_state(loop) in ("R", "S"), 2, "the loop to run again")
        self.mux.type("kill %1; echo back$((4+4))\n")
        self.mux.wait_shell(rb"back8")


ORDER_JOB = """#!/bin/sh
sleep 1
printf 'job out\\n\\037\\000end'
exit 3
"""


class TestJobOrdering(ClmuxTest):
    run_job = ORDER_JOB

    def test_job_frames_are_never_interleaved(self):
        (self.mux.home / "ex").mkdir()
        self.mux.send("WATCH ex w.c")
        self.mux.open_shell()
        self.mux.type("while :; do echo tick; sleep 0.05; done &\n")
        self.mux.wait(lambda: self.mux.shell.count(b"tick") > 5, 5, "ticks")
        self.mux.type("sleep 0.3; echo w > w.c\n")
        self.mux.send("RUN 6 10")
        begin = self.mux.wait_frame("CLBEGIN", ["6"])
        self.mux.send("PING 1")
        self.mux.send("TOPEN 2 ex")
        self.mux.type("echo during\n")
        self.mux.send("PING 2")
        self.mux.wait_frame("CLPONG", ["2"], timeout=10)
        first = self.mux.frames("CLPAUSE")[0]
        last = self.mux.wait_frame("CLPAUSE", ["0"])
        inside = self.between(first, last)
        self.assertEqual(inside[0], begin)
        end = self.mux.frames("CLEND")[0]
        self.assertEqual(end[2], ["6", "3"])
        self.assertEqual(inside[-1], end)
        self.assertIn(b"\x1eCLBEGIN 6\r\njob out\r\n\x1f\x00end\r\n\x1eCLEND 6 3\r\n", self.mux.raw)
        self.assertEqual([i for i in inside if i[0] == "F" and i not in (begin, end)], [])
        after = self.mux.items[self.mux.items.index(last) + 1:]
        names = [i[1] for i in after if i[0] == "F" and i[1] in ("CLPONG", "CLTOPEN")]
        self.assertEqual(names[:3], ["CLPONG", "CLTOPEN", "CLPONG"])
        self.mux.wait_frame("CLFILE", ["ex", "w.c", "t", b64(b"w\n")])
        self.mux.type("echo fresh$((7*6))\n")
        self.mux.wait_shell(rb"fresh42")


class TestJobAndPendingShellOutput(ClmuxTest):
    def test_output_waiting_with_the_run_stays_out_of_the_job(self):
        # clmux reads RUN and finds the shell's terminal (or the watch)
        # readable in the same poll; in a flood that is the normal case.
        # clmux is stopped while all of them arrive, so that they do.
        self.mux.open_shell()
        self.mux.send("WATCH ex w.c")
        self.mux.type("sleep 0.5; echo LATE$((1+1))\n")
        self.mux.settle(0.1)
        with self.mux.stopped():
            time.sleep(1)
            (self.mux.home / "ex" / "w.c").write_text("w\n")
            self.mux.send("RUN 12 5")
            time.sleep(0.2)
        end = self.mux.wait_frame("CLEND", ["12", "0"])
        self.mux.wait_shell(rb"LATE2")
        changed = self.mux.wait_frame("CLFILE", ["ex", "w.c", "t", b64(b"w\n")])
        begin = self.mux.frames("CLBEGIN")[0]
        inside = self.between(begin, end)
        self.assertEqual([i for i in inside if i[0] == "F"], [])
        self.assertEqual(b"".join(i[1] for i in inside), b"job 12 5\n\n")
        after = self.mux.items[self.mux.items.index(end):]
        self.assertIn(changed, after)
        self.assertIn(self.mux.frames("CLTOUT")[-1], after)


FRAMING_JOB = """#!/bin/sh
case "$1" in
  bad) exit 254 ;;
  quiet) exit 0 ;;
  *) printf 'a\\nb'; exit 7 ;;
esac
"""


class TestJobFraming(ClmuxTest):
    run_job = FRAMING_JOB

    def test_job_bytes_are_unchanged(self):
        self.mux.send("RUN 11 5")
        self.mux.wait_frame("CLPAUSE", ["0"])
        self.assertIn(b"\x1eCLPAUSE 1\r\n\x1eCLBEGIN 11\r\na\r\nb\r\n\x1eCLEND 11 7\r\n\x1eCLPAUSE 0\r\n",
                      self.mux.raw)

    def test_unpack_failure_has_nothing_between_the_frames(self):
        self.mux.send("RUN bad 5")
        self.mux.wait_frame("CLEND", ["bad", "254"])
        self.assertIn(b"\x1eCLBEGIN bad\r\n\x1eCLEND bad 254\r\n", self.mux.raw)
        self.mux.send("RUN quiet 5")
        self.mux.wait_frame("CLEND", ["quiet", "0"])
        self.assertIn(b"\x1eCLBEGIN quiet\r\n\r\n\x1eCLEND quiet 0\r\n", self.mux.raw)


LEFTOVER_JOB = """#!/bin/sh
sh -c 'trap "" HUP; while :; do echo leftover; sleep 0.05; done' &
echo "$!" > "$CLMUX_HOME/leftover"
sleep 0.3
echo done
exit 5
"""


class TestJobLeftover(ClmuxTest):
    run_job = LEFTOVER_JOB

    def test_a_leftover_writer_does_not_hold_back_clend(self):
        # A process that outlives run-job and keeps writing to the job's
        # terminal must not delay CLEND past a short drain: the page's
        # watchdog would reboot Linux and report a crash.
        self.mux.send("RUN 8 5")
        self.mux.wait_frame("CLBEGIN", ["8"])
        started = time.time()
        end = self.mux.wait_frame("CLEND", ["8", "5"], timeout=4)
        self.assertLess(time.time() - started, 2.5)
        self.mux.wait_frame("CLPAUSE", ["0"])
        writer = int((self.mux.home / "leftover").read_text())
        self.assertTrue(alive(writer))
        self.mux.settle(0.6)
        after = self.mux.items[self.mux.items.index(end) + 1:]
        self.assertEqual(after, [("F", "CLPAUSE", ["0"])])
        self.mux.send("PING 3")
        self.mux.wait_frame("CLPONG", ["3"])


FLOOD_JOB = """#!/bin/sh
sh -c 'trap "" HUP; while :; do yes; sleep 0.01; done' &
echo "$!" > "$CLMUX_HOME/leftover"
sleep 0.3
exit 5
"""


class TestJobLeftoverFlood(ClmuxTest):
    run_job = FLOOD_JOB

    def check_clend_is_prompt(self, limit: float) -> None:
        # The leftover writer fills the queue as fast as the console
        # empties it: the drain still ends, with CLEND, about a second
        # after run-job exits plus what the console needs for the queue.
        self.mux.send("RUN 9 5")
        self.mux.wait_frame("CLBEGIN", ["9"])
        started = time.time()
        end = self.mux.wait_frame("CLEND", ["9", "5"], timeout=limit + 10)
        self.assertLess(time.time() - started, limit)
        self.mux.read_size, self.mux.read_pause = 1 << 16, 0.0
        self.mux.wait_frame("CLPAUSE", ["0"])
        self.mux.settle(0.6)
        after = self.mux.items[self.mux.items.index(end) + 1:]
        self.assertEqual(after, [("F", "CLPAUSE", ["0"])])
        self.mux.send("PING 3")
        self.mux.wait_frame("CLPONG", ["3"])

    def test_a_fast_console(self):
        self.check_clend_is_prompt(2.5)

    def test_a_slow_console(self):
        # About 400 KB/s: the full queue alone takes 0.65 s to go out.
        self.mux.read_size, self.mux.read_pause = 4096, 0.01
        self.check_clend_is_prompt(3.5)


BIG_JOB = """#!/bin/sh
head -c "$1" /dev/zero | tr '\\0' x
echo the-end
"""


class TestJobSlowConsole(ClmuxTest):
    run_job = BIG_JOB

    def test_a_slow_console_loses_no_job_output(self):
        # The console takes nothing for 2 s: run-job ends with the queue
        # full and the rest of its output still in the job's terminal.
        # That wait does not use up the drain. Several sizes, as where the
        # rest lands depends on the kernel's pty buffers.
        for size in range(270000, 300001, 10000):
            with self.subTest(size=size):
                self.mux.send(f"RUN {size} 5")
                time.sleep(2)
                end = self.mux.wait_frame("CLEND", [str(size), "0"], timeout=10)
                begin = self.mux.frames("CLBEGIN")[-1]
                self.assertEqual(begin[2], [str(size)])
                out = b"".join(i[1] for i in self.between(begin, end))
                self.assertEqual(out, b"x" * size + b"the-end\n\n")


TTY_JOB = """#!/bin/sh
[ -t 1 ] && echo tty=yes || echo tty=no
"""


class TestJobTerminal(ClmuxTest):
    run_job = TTY_JOB

    def test_job_stdout_is_a_terminal(self):
        # Job output went straight to the console tty before clmux, so
        # programs saw a terminal (line-buffered stdio); they still do.
        self.mux.send("RUN 1 5")
        self.mux.wait_frame("CLEND", ["1", "0"])
        self.assertIn(b"\x1eCLBEGIN 1\r\ntty=yes\r\n\r\n\x1eCLEND 1 0\r\n", self.mux.raw)


if __name__ == "__main__":
    unittest.main()
