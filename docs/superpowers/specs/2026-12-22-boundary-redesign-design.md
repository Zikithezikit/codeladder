# Design: Boundary, a new look and layout

Date: 2026-12-22. Status: direction chosen by the owner from three mocked-up
directions (Boundary, Handbook, Workbench).

## Intent

The owner asked for "a totally different UI", following good UI/UX practice
and "not AI looking". The old page has two practical faults and a generic
look:

- On the Exercise step the title, tags, hook and step pills take almost 40%
  of a 1440x900 screen; Run tests and the terminal are below the fold.
- On the Learn step the right 40% of the screen is empty.
- System fonts, one rounded card style for everything, pills, soft shadows.

## The idea

A system call crosses the line between user space and the kernel. The page is
drawn the same way:

- **Your side** (light): what the learner reads and writes. Lessons, titles,
  the task, the editor.
- **Linux's side** (petrol): what the kernel offers or answers. Calls and
  their parts, commands, test results, the terminal.
- **The boundary**: one yellow line between them. Run tests sits on it. A
  finished lesson crosses it.

The rule that keeps it honest: *anything Linux runs, offers or says is on
petrol; everything else is not.* Yellow marks only the boundary, the one main
action of a screen and the current position. It is never text on white.

## Goals

- At 1440x900 and 1280x720 the Exercise step shows the task, editor, Run
  tests, results and terminal together, with no page scroll.
- On Learn, each call diagram stands beside the paragraph that introduces it.
- The lesson list shows all 30 lessons compactly, with the calls each uses.
- Light and dark themes, phone to ultrawide, WCAG 2.2 AA.

## Non-goals

- No lesson text changes, no change to the README format, the guest, the
  protocol, sync, progress format, routes or the service worker's strategy.
- No theme switch: the theme follows the system, as before.
- No new features except the resizable boundary (below).

## Anti-goals

- A regression in saving, sync, running tests or the leave question.
- A page that looks right only at 1440 px.

## Approaches considered

1. **Boundary** (chosen): the layout itself teaches what a system call is.
   Most work, since the page is recomposed.
2. **Handbook**: a printed manual with margin notes. Calm to read, weaker for
   the coding step.
3. **Workbench**: tiled panes after Plan 9's acme. Dense, daunting to
   beginners.

## Tokens

| Token | Light | Dark | Use |
|---|---|---|---|
| `--user` | `#ffffff` | `#1b2426` | your side |
| `--user-2` | `#eff3f2` | `#243033` | task column, code on your side |
| `--ink` | `#10262b` | `#eef3f2` | text |
| `--muted` | `#4d6267` | `#a9b8b8` | secondary text |
| `--rule` | `#cfd9d8` | `#36464a` | hairlines |
| `--kernel` | `#0e3b43` | `#082a31` | Linux's side |
| `--kernel-2` | `#174d57` | `#0f3a43` | raised on petrol |
| `--kernel-ink` | `#eaf5f3` | `#e4f1ef` | text on petrol |
| `--kernel-muted` | `#a9cfcf` | `#9cc3c4` | secondary on petrol |
| `--line` | `#ffc400` | `#ffc400` | boundary, main action, position |
| `--on-line` | `#10262b` | `#10262b` | text on yellow |
| `--link` | `#0a5a6b` | `#8fd0dc` | links, keywords |
| `--ok` / `--bad` / `--warn` | chosen per side, 4.5:1 on that side | | state |

A component on petrol uses the kernel tokens through a `.kernel` scope that
remaps the generic names, so the same markup works on both sides.

Type: **Atkinson Hyperlegible Next** (text, 400-800) and **Atkinson
Hyperlegible Mono** (code, terminal). They were drawn so that `0 O`, `1 l I`
and similar pairs cannot be confused, which matters in C. Both are OFL-1.1
and self-hosted (the CSP allows only same-origin fonts), from the
`@fontsource-variable` packages; their licenses go in
THIRD_PARTY_LICENSES.txt. Body 18px/1.58 in lessons, about 65 characters a
line; 16px in the workbench; code 15px; terminal 14px. No text under 14px.

Shape: square corners, except 4px on buttons and inputs. No shadows except on
floating layers (dialog, tooltips). No pills, no all-caps labels, no arrows
appended to links. Hairlines separate only where a color change does not.

## Screens

### Header

One 52px bar. Home, Work locally, About: mark and "CodeLadder" on the left;
Lessons, Work locally, About on the right. On Home the right part is petrol
and lines up with the Linux column.

On an exercise: mark (link home), "3. Copy a File", the steps Learn, Example,
Exercise in the middle (current: bold with a yellow underline), "All lessons"
on the right. On narrow screens the steps take their own row.

### Home

Two columns, 1.25 to 1, with the boundary running the full height.

- Hero: "You write the C. A real Linux kernel answers.", one sentence, the
  one main button ("Start with lesson 1: Write a Message", "Continue lesson
  3: Copy a File", or a finished message), "2 of 30 done", and the link to
  working locally. Opposite: a short sample session
  (later a real shell: docs/ARCHITECTURE.md, "Home's shell").
- Each unit: title and summary on your side, "2 of 6 done" on Linux's side.
- Each lesson is one row and one link across both sides: number, title,
  difficulty or state in words | the calls it uses. A done row has a yellow
  stroke crossing the boundary; the current lesson's row is yellow. State is
  always also in words.
- Export and import of progress at the end, on your side.

### Learn

Your column holds title, hook and prose. Call diagrams stand in the Linux
column, level with the text that introduces them (floated out of the prose, so
the DOM keeps the reading order for phones and screen readers). A call never
runs past the end of its section. "On this page" (links to the sections) heads
the Linux column. Flow diagrams and code stay in the prose. The lesson ends
with "See the example".

### Example

The demo and its explanation on your side; the terminal fills the Linux
column and stays in view. Command blocks inside the prose are petrol and keep
their Run buttons. Ends with "Start the exercise".

### Exercise

At 1100px wide and 600px high or more, a workbench that fills the window:

    | header                                                        |
    | task      | copy_file.c  copy_file.h  test...   Vim  C assist |
    | (scrolls) | editor                                            |
    |           |=============================== [ Run tests ] =====|
    |           | results (scrolls)        | terminal               |

- The task column holds title, hook, "Your turn" to the end of the lesson,
  Work locally and the keyboard help.
- Tabs row: files, then Vim keys, C assistant and Reset.
- The boundary is a splitter: drag it, or focus it and use Up, Down, Home,
  End; Enter toggles. A button next to Run tests does the same for people who
  cannot drag (WCAG 2.5.7). The size is remembered in this browser.
- Results lead with the outcome, then failing tests, then the rest.
- Terminal column is wider than results (about 1.2 to 0.8). At 14px the
  mono face gives it about 57 columns at 1280 and 65 at 1440; 70 would need
  a smaller face.

Below that size the parts stack in the same order and the page scrolls. Run
tests stays on the boundary between editor and results.

### Work locally, About, errors

One reading column on your side. Commands are petrol.

## Behavior that must not change

Saving, sync and its notes, leave question, step memory, focus on step change,
`Ctrl/Cmd+Enter`, `:w`, Esc then Tab out of the editor and terminal, screen
reader announcements, results content, the restart dialog, export and import,
storage banner, offline start.

## Left to the builder

Exact spacing, hover states, how the stylesheet is split, and small copy that
follows the rule "a control says what happens".
