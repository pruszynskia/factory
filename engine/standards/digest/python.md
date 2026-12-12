# Python
- Type hints on public functions; run the project's type checker. No bare `except:`; catch the specific error.
- No mutable default arguments (`def f(x=[])`). Use `None` and create inside.
- Paths with `pathlib`, files with `with`, text as UTF-8 explicitly.
- f-strings, comprehensions and `enumerate` / `zip` over index loops; generators for large data.
- Dataclasses or pydantic models instead of loose dicts passed around.
- Validate input at the edge. No `eval`/`exec`, no `shell=True` with user data, no `pickle` of untrusted bytes.
- Log with `logging`, not `print`. Raise exceptions with a clear message; do not return error strings.
- One module, one purpose; no `from x import *`; no circular imports.
