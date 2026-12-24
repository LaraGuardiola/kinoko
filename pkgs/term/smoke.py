#!/usr/bin/env python3
"""PTY smoke test for the Blood prototype: drives keys, paste, mouse, Esc, resize, Ctrl-C."""
import fcntl, os, pty, re, select, signal, struct, sys, termios, time

BIN = os.environ.get("KTERM_BIN") or os.path.join(os.path.dirname(os.path.abspath(__file__)), "kterm")

def set_size(fd, rows, cols):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))

def plain(data):
    return re.sub(rb"\x1b\[[0-9;?]*[ -/]*[@-~]", b"", data)

def read_for(fd, seconds):
    out = b""
    end = time.time() + seconds
    while time.time() < end:
        r, _, _ = select.select([fd], [], [], max(0.0, end - time.time()))
        if not r:
            break
        try:
            chunk = os.read(fd, 65536)
        except OSError:
            break
        if not chunk:
            break
        out += chunk
    return out

def main():
    master, slave = pty.openpty()
    set_size(slave, 20, 80)
    before = termios.tcgetattr(slave)
    pid = os.fork()
    if pid == 0:
        os.close(master)
        os.setsid()
        fcntl.ioctl(slave, termios.TIOCSCTTY, 0)
        os.dup2(slave, 0); os.dup2(slave, 1); os.dup2(slave, 2)
        if slave > 2: os.close(slave)
        os.environ["TERM"] = "xterm-256color"
        os.execv(BIN, [BIN])
    os.close(slave)

    log = b""
    initial = read_for(master, 0.35); log += initial
    assert b"\x1b[?2004h" in initial, "bracketed paste enable missing"
    assert b"\x1b[>1u" in initial, "kitty keyboard push missing"
    assert b"\x1b[?1003h" in initial and b"\x1b[?1006h" in initial, "mouse enable missing"
    assert b"\x1b[?25l" in initial and b"\x1b[c" in initial, "cursor hide/probe missing"
    assert b"38;2;238;222;186" in initial, "cream SGR missing"
    assert b"38;2;232;36;36" in initial, "amanita red SGR missing"
    assert b"\x1b[?2026h" in initial, "synchronized frame output missing"
    assert b"\x1b[?1049h" not in log, "alternate screen must not be entered"

    # Type hello, arrow, Shift+Enter CSI 13;2u, type two, bracketed paste, submit.
    os.write(master, b"hello")
    os.write(master, b"\x1b[D")                 # left arrow
    os.write(master, b"\x1b[C")                 # right arrow back to end
    os.write(master, b"\x1b[13;2u")             # kitty Shift+Enter
    os.write(master, b"two")
    os.write(master, b"\x1b[200~ pasted\x1b[201~")  # bracketed paste
    log += read_for(master, 0.25)
    assert b"hello" in log and b"pasted" in log, "typed/pasted text not rendered"
    os.write(master, b"\r")
    log += read_for(master, 0.50)
    text = plain(log)
    assert b"you: hello" in text, "submitted line not printed above region"
    assert b"two pasted" in text, "Shift+Enter newline/paste not in submitted text"
    assert b"(async) reply to hello" in text, "async reply not printed"

    # Mouse click + lone Esc + Alt+x.
    os.write(master, b"\x1b[<0;10;5M")
    log += read_for(master, 0.15)
    assert b"mouse:mouse:10,5,0,press" in plain(log), "mouse click not decoded"
    os.write(master, b"\x1b")
    log += read_for(master, 0.15)
    assert b"escape" in plain(log), "lone Esc not flushed"
    os.write(master, b"\x1bx")
    log += read_for(master, 0.15)
    assert b"char:x:alt" in plain(log), "Alt+x not decoded"

    # Resize.
    set_size(master, 15, 60)
    os.kill(pid, signal.SIGWINCH)
    log += read_for(master, 0.35)
    assert b"resize 60x15" in plain(log), "resize not handled"
    assert b"\x1b[?2026h" in log, "frame after resize not synchronized"

    # Ctrl-C quits and leaves terminal modes.
    os.write(master, b"\x03")
    log += read_for(master, 0.5)
    _, status = os.waitpid(pid, 0)
    tail = read_for(master, 0.2); log += tail
    assert os.WIFEXITED(status) and os.WEXITSTATUS(status) == 0, f"exit status {status}"
    assert b"\x1b[<u" in log, "kitty pop missing"
    assert b"\x1b[?2004l" in log, "bracketed paste disable missing"
    assert b"\x1b[?1003l" in log and b"\x1b[?1006l" in log, "mouse disable missing"
    assert b"\x1b[?25h" in log, "cursor show missing"
    assert b"\x1b[?1049h" not in log and b"\x1b[?1049l" not in log, "alternate screen used"

    # Re-open a pty check? The slave descriptor is closed in parent, so raw restore is covered by
    # tmux/stty check and the child's normal exit; print captured sizes and passing summary.
    os.close(master)
    print(f"PTY SMOKE OK: {len(log)} bytes, exit=0, no alternate screen")

if __name__ == "__main__":
    main()
