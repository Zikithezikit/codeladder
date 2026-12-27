# One manual page per busybox command, from the package's single busybox(1)
# page, which describes each command in a section of its own (".SS ls", its
# usage, a few words, and its options in verbatim blocks). Used by
# image/man_pages.sh:
#
#   awk -f busybox_pages.awk -v out=MANDIR -v commands=FILE -v posix=FILE \
#       -v functions=FILE -v extra=FILE BUSYBOX.1
#
# commands: "name section" lines, the busybox commands of the guest; others
# get no page. For SEE ALSO, posix: the names that have a POSIX (1p) page, and
# functions: "name section" lines, the system calls and C functions.
# extra: "name|description|usage" lines (see busybox_pages.txt).
# Writes MANDIR/man<section>/<name>.<section> and prints how many.

BEGIN {
  while ((getline line < commands) > 0) { split(line, f, " "); section[f[1]] = f[2] }
  while ((getline line < posix) > 0) has_posix[line] = 1
  while ((getline line < functions) > 0) { split(line, f, " "); also[f[1]] = also[f[1]] ".BR " f[1] " (" f[2] "),\n" }
  while ((getline line < extra) > 0) {
    if (line ~ /^#/ || line == "") continue
    split(line, f, "|")
    about[f[1]] = f[2]
    usage[f[1]] = substr(line, length(f[1]) + length(f[2]) + 3)
  }
}

/^\.TH / { version = $0; sub(/^[^"]*"version /, "", version); sub(/".*/, "", version); date = $4 }
/^\.SH / { flush_page(); in_commands = ($0 ~ /COMMAND DESCRIPTIONS/); next }
!in_commands { next }
/^\.SS / {
  flush_page()
  name = plain(substr($0, 5))
  gsub(/"/, "", name)
  next
}
name == "" || /^\.IX / { next }
{ lines[++n] = $0 }
END {
  flush_page()
  # Commands the busybox page leaves out.
  for (name in usage) if (usage[name] !~ /^-?$/ && !(name in done)) { n = 0; lines[++n] = usage[name]; flush_page() }
  print pages " busybox pages"
}

# Text as it reads on the screen: busybox's page is written with these escapes.
function plain(s) {
  gsub(/\\\*\(Aq/, "'", s)
  gsub(/\\\*\(C[`']/, "", s)
  gsub(/\\f(\(..|.)/, "", s)
  gsub(/\\[|&]/, "", s)
  gsub(/\\-/, "-", s)
  gsub(/\\`/, "`", s)
  gsub(/\\e/, "\\", s)
  return s
}

# And back to a manual page's source.
function roff(s) {
  gsub(/\\/, "\\e", s)
  gsub(/-/, "\\-", s)
  gsub(/'/, "\\(aq", s)
  if (s ~ /^\./) s = "\\&" s
  return s
}

function trim(s) { gsub(/^ +| +$/, "", s); return s }

function add(s) { page = page s "\n" }

function flush_page(   i, s, cmd, d, words) {
  if (name == "" || !(name in section) || (name in done)) { name = ""; n = 0; return }
  i = 1
  # The usage: up to the first .PP; continued lines start with a tab.
  synopsis = ""
  for (; i <= n && lines[i] != ".PP"; i++) {
    s = plain(lines[i])
    sub(/^or: /, "", s)
    if (s ~ /^\t/) { sub(/^\t+/, "", s); synopsis = synopsis ".RS 4\n" roff(s) "\n.RE\n"; continue }
    if (index(s, name " ") == 1 || s == name) synopsis = synopsis "\\fB" roff(name) "\\fR" roff(substr(s, length(name) + 1)) "\n"
    else synopsis = synopsis roff(s) "\n"
  }
  body = ""
  description = ""
  options(i)
  d = (name in about) ? about[name] : description
  sub(/\.? *$/, "", d)
  if (d == "") { print "no description for " name > "/dev/stderr"; exit 1 }
  # "List directory contents" -> "list directory contents", but "FILE", "I/O".
  if (d ~ /^[A-Z][a-z]/) d = tolower(substr(d, 1, 1)) substr(d, 2)
  page = ""
  add(".\\\" Made from BusyBox's busybox.1 by CodeLadder's image/busybox_pages.awk, December 2026.")
  add(".\\\" SPDX-License-Identifier: GPL-2.0-only")
  add(".TH \"" toupper(roff(name)) "\" " section[name] " \"" date "\" \"BusyBox " version "\" \"BusyBox commands\"")
  add(".SH NAME")
  add(roff(name) " \\- " roff(d))
  add(".SH SYNOPSIS")
  add(".nf")
  page = page synopsis
  add(".fi")
  add(".SH DESCRIPTION")
  if (name in about && usage[name] != "-") add(roff(toupper(substr(about[name], 1, 1)) substr(about[name], 2)) ".")
  page = page body
  add(".SH NOTES")
  add("This Linux uses BusyBox: one small program that does the work of most commands.")
  add("Its")
  add(".B " roff(name))
  add("may have fewer options than the one on a larger system.")
  if (name in has_posix) {
    add("For a longer description, from the POSIX standard, type")
    add(".BR \"man 1p " roff(name) "\" .")
  }
  add(".SH SEE ALSO")
  add(also[name] ".BR busybox (1)" (name in has_posix ? ",\n.BR " roff(name) " (1p)" : ""))
  file = out "/man" section[name] "/" name "." section[name]
  printf "%s", page > file
  close(file)
  done[name] = 1
  pages++
  name = ""
  n = 0
}

# The rest of a section: paragraphs, and verbatim blocks that are mostly
# lists of options.
function options(i,   s, j, para, tabs) {
  for (; i <= n; i++) {
    if (lines[i] == ".PP") { para = (body != ""); tabs = 0; continue }
    if (lines[i] ~ /^\.Vb/) { i = block(i + 1); para = 0; continue }
    if (para || body == "") {
      # A paragraph with tabs is a table or an example: its lines stay. The
      # tables of dc and init have none.
      for (j = i; j <= n && lines[j] !~ /^\.(PP|Vb)/; j++) if (lines[j] ~ /\t/ || name == "dc" || name == "init") tabs = 1
      if (para) body = body ".PP\n"
      if (tabs) body = body ".nf\n"
      para = 0
    }
    s = plain(lines[i])
    if (description == "") {
      description = s
      for (j = i + 1; j <= n && lines[j] ~ /^[a-z]/; j++) description = description " " plain(lines[j])
    }
    body = body roff(s) "\n"
    if (tabs && (i == n || lines[i + 1] ~ /^\.(PP|Vb)/)) { body = body ".fi\n"; tabs = 0 }
  }
}

# A verbatim block from line i to .Ve: options with their texts become a
# list, other lines stay as they are. Returns the line of the .Ve.
function block(i,   s, col, tag, state, blank) {
  state = "" # "list" or "lines", what the last line belongs to
  for (; i <= n && lines[i] != ".Ve"; i++) {
    s = plain(lines[i])
    sub(/^        /, "", s)
    if (s ~ /^ *$/) { blank = 1; continue }
    col = split_at(s)
    if (col) {
      if (state == "lines") body = body ".fi\n"
      if (state != "list") body = body ".PP\n.PD 0\n"
      else if (blank) body = body ".PD\n.PD 0\n"
      state = "list"
      tag = roff(quoted(trim(substr(s, 1, col))))
      body = body ".TP 12\n.B " (tag ~ / / ? "\"" tag "\"" : tag) "\n" roff(trim(substr(s, col + 1))) "\n"
    } else if (s ~ /^-[^ ]*$/ && state == "list") {
      body = body ".TP 12\n.B " roff(s) "\n" # an option without a text
    } else if (s ~ /^        / && state == "list") {
      body = body roff(trim(s)) "\n" # more of the option's text
    } else {
      if (state == "list") body = body ".PD\n"
      if (state != "lines") body = body ".PP\n.nf\n"
      else if (blank) body = body "\n"
      state = "lines"
      body = body "\\&" roff(s) "\n"
    }
    blank = 0
  }
  if (state == "lines") body = body ".fi\n"
  if (state == "list") body = body ".PD\n"
  return i
}

# How many columns of "-c      Count bytes" are the option: its text starts at
# a multiple of 8 columns, and after one more space when the option (with its
# argument, in capitals) fills them. 0: a line without such a text.
function split_at(s,   col) {
  if (s ~ /^ /) return 0
  for (col = 8; col < length(s); col += 8) if (substr(s, col - 1, 2) == "  " && substr(s, col + 1, 1) != " ") return col
  if (match(s, /^-[^ ]*( [A-Z][^a-z ]*)? /) && RLENGTH % 8 <= 1) return RLENGTH
  if (s ~ /^[-+]|^[^ ]*=/) for (col = 8; col < length(s); col += 8) if (substr(s, col, 1) == " " && substr(s, col + 1, 1) != " ") return col
  return 0
}

# A macro's argument: a double quote is written twice.
function quoted(s) { gsub(/"/, "\"\"", s); return s }
