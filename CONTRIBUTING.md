# Contributing to Graphiq Studio

Thanks for helping. Bug reports, ideas and pull requests are all welcome.

## Reporting a bug

Open an issue with the bug report form. The most useful things to include: your Windows version, the
Graphiq Studio version (Help › About), your graphics card, the size of the image, what you did, what you
expected, and what happened instead. A sample file helps a lot.

## Working on the code

See [README.md](README.md#build-it-yourself) for the tools and commands. In short:

- `npm run tauri dev` runs the app with live reload.
- `npm run dev` runs only the interface in a browser.
- `npm test` and `cd src-tauri && cargo test` run the tests; CI runs them, the TypeScript check and a
  release build on every pull request.

A few habits the code follows:

- **The GPU draws, the CPU thinks.** Pixel work belongs in a shader over tiles; never read a whole image back
  to the CPU to change it.
- **Measure on big images.** Try what you add on an 8000 × 6000 image with 20 layers; the budgets are in
  [ROADMAP.md](ROADMAP.md).
- **Every change can be undone**, as one step, and a step only keeps the tiles it changed.
- **Paint.NET's keys** for anything Paint.NET has; commands live in `src/state/commands.ts` with their keys.
- Interface text is plain and specific, and goes through `t()`.

## Pull requests

Keep them focused, describe what changed and why, and add a line to the top of CHANGELOG.md for anything a
user would notice.

By contributing you agree that your contributions are licensed under the [MIT License](LICENSE).
