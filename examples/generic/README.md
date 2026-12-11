# Generic profile: any stack

The factory runs three commands you give it (install, check, test) and manages nothing else. `init` fills them in.
Good for Node, Python, Go, Rust or anything with a test command. Replace a function in `project/hooks.sh` when your
project needs more (a local database, a dev server for UI checks).
