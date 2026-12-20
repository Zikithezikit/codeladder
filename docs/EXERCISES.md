# Adding an exercise

Each exercise lives in `exercises/<slug>/`, where `<slug>` matches the
exercise in Exercism's
[problem-specifications](https://github.com/exercism/problem-specifications)
(MIT License), pinned in `tools/problem-specifications.sha`.

```
exercises/<slug>/
  description.he.md      Hebrew description shown to the student
  <module>.h             header: prototypes, types (read-only for students)
  <module>.c             stub the student edits
  test_<module>.c        GENERATED from canonical data, do not edit
  .meta/config.json      metadata + generator config
  .meta/example.c        reference solution
  .meta/hooks.py         optional: custom test rendering
```

`<module>` is the slug with `-` replaced by `_` (e.g. `space_age`).

## Workflow

```bash
git clone https://github.com/exercism/problem-specifications .problem-specifications
git -C .problem-specifications checkout "$(cat tools/problem-specifications.sha)"
python3 tools/generate_tests.py <slug>        # writes test_<module>.c
python3 tools/check_exercises.py <slug>       # gcc + sanitizers
python3 tools/check_exercises.py --xcc <slug> # also the in-browser compiler
```

Also add the slug to the right unit in `exercises/units.json`.

## config.json

```json
{
  "slug": "leap",
  "module": "leap",
  "unit": 1,
  "order": 2,
  "title_he": "שנה מעוברת",
  "title_en": "Leap",
  "difficulty": 1,
  "concepts_he": ["תנאים (if)", "שארית (%)"],
  "properties": {
    "leapYear": {
      "function": "leap_year",
      "args": [{"key": "year", "type": "int"}],
      "returns": {"type": "bool"}
    }
  },
  "exclude": []
}
```

- `unit`: 1-based index of the unit in `units.json`; `order`: position in it.
- `difficulty`: 1 (easy) to 3.
- `properties`: one entry per canonical `property` the tests use.
  - `function`: the C function name (snake_case).
  - `args`: input keys in call order with their C type. Array types add
    a length argument right after the array (`size_t`). For `enum` give
    `"map": {"canonical value": "C_IDENTIFIER"}`. For `struct` give
    `"ctype"`, `"fields"` (list of keys or `{key, type}`), and optionally
    `"path"` (keys to descend into first, e.g. `["position"]`).
    An arg may give `"default"` for when the case's input lacks the key.
  - `returns`: `{"type": ...}`: `int`, `long`, `size_t`, `uint64`,
    `double` (`"tolerance"`, default 0.01), `bool`, `enum` (`"map"`),
    `string` (returns a pointer the test must not free), `string_owned`
    (returns a `malloc`'d string the test frees), `string_buffer` (writes
    into a caller buffer: `"out_size"`, `"out_position"`: `"first"` or
    `"last"`), `int_array_out` / `uint64_array_out` (writes into a caller
    array, returns the count as `size_t`).
  - `error`: how the function reports a canonical `{"error": ...}` case:
    `{"value": "-1"}` (compared with `ASSERT_EQ_INT`), `{"value": "NULL"}`,
    or an enum identifier. Document the convention in the description.
- `exclude`: canonical case uuids to skip (say why in the description's
  notes if it changes the task).

If a case does not fit, write `.meta/hooks.py`:

```python
def transform_case(case):
    """Return the case (possibly changed) or None to drop it."""
    return case

def render_case(case, helpers):
    """Return C statements for the test body, or None for the default."""
    return None
```

## Conventions for C exercises

- C11. Only the standard library. Headers use include guards named
  `<MODULE>_H`.
- The stub compiles with `gcc -Wall -Werror` and returns a placeholder
  (`0`, `false`, `NULL`, empty string) so tests run and fail cleanly.
  Unused parameters are fine. Each function body has the comment
  `/* כתבו כאן את הפתרון שלכם */`.
- The reference solution is idiomatic, readable beginner-level C: no
  clever tricks, compiles with `-Wall -Wextra -Wpedantic -Werror` and runs
  clean under AddressSanitizer and UBSan.
- Strings the function returns: prefer writing into a caller buffer
  (`string_buffer`) for early units, and `malloc` (`string_owned`) only in
  units that have taught dynamic memory. Say who frees what in the
  description.

## description.he.md

Write it in Hebrew for a first-year student. Adapt, don't transliterate:
base it on the canonical `description.md` (and `introduction.md` /
`instructions.md` if present), then make it fit C.

```markdown
# <Hebrew title>

## הקדמה            (optional: the story)
## המשימה           (what to implement, with examples)
## חתימת הפונקציה    (the prototypes from the header, in a ```c block)
## רמזים            (2-4 hints aimed at C learners: which construct, a pitfall)
```

- The first time a technical term appears, give the English in
  parentheses: "מערך (array)", "מצביע (pointer)", "מחרוזת (string)".
- Code, identifiers and values go in backticks so they render
  left-to-right: `leap_year`, `true`, `'\0'`.
- Keep examples from the canonical data so the description matches the
  tests.
