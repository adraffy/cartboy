# AGENTS.md

Notes for coding agents working on cartboy. User-facing docs are in [README.md](README.md).

cartboy is a command that puts Game Boy homebrew on the rewritable cartridge in a ModRetro Chromatic. It is a friendlier layer over ModRetro's closed-source `chromatic-cli`, which does all the USB work.

## Commands

```sh
npm install
npm test                       # every test, on a pretend Chromatic (about 20 s)
RUNTIME=bun npm test           # the same, running cartboy with Bun
node cli.js help
```

Run both test commands before calling work done.

## The real console

- **Loading a game erases the cartridge, and there is no way to back it up.** Never write to a real one, with or without `--yes`, unless the user asked for that write.
- `info`, `verify`, `--try`, `reset` and loading all restart the console. Someone may be playing, or another session may be streaming to it, so ask first. `check` and `help` don't touch it.
- To see whether a Chromatic is connected without disturbing it, run `npx chromatic-cli list-devices --format json`.
- Never ask for, print, log or store an activation code. `activate` is for the user to run.

## Layout

```
cli.js                   the whole program
screenshot.swift         takes one picture from the Chromatic's camera, for cartboy screenshot
test/cli.test.js         runs cli.js as a user would; expect(1) types the answers
test/fake-chromatic.cjs  stands in for chromatic-cli; $FAKE_MODE picks what goes wrong
test/fake-mac/           stands in for swift, xcode-select and open, the same way
```

## Conventions

- Plain CommonJS with no build step, on Node 22.13+ and Bun. `chromatic-cli` is the only dependency. Don't copy its files into this repo: it has no open license.
- `$CHROMATIC_CLI` runs another copy of `chromatic-cli`. The tests use it to swap in the pretend one.
- Messages are short and plain, and say what to do next. A failure before the write says that nothing was erased.
- Problems go through `stop()`: stderr, first line red, exit code 1. Help and results go to stdout.
- Colors and the timer only appear in a terminal. Use `color()`, which also respects `NO_COLOR`.
- A new way to fail gets a new `$FAKE_MODE` and a test. `refuses()` also checks that nothing was written.

## What the Chromatic does

Learned from a real one with `chromatic-cli` 1.2.1:

- Every command restarts it. It stays listed for about 0.1 s, then for about a second only its USB bridge shows, which looks the same as switched off. Hence `waitForRestart()`, and `chromaticAgain()` for commands that write nothing.
- When it runs a cartridge, it is also a USB camera showing its own screen. `screenshot.swift` finds it by ModRetro's USB vendor number, so it can't pick another camera. The camera sends the 160x144 screen doubled, with every second column blended, so the script keeps only the exact pixels. From an agent's shell, macOS can refuse the camera without asking anyone, so the user has to run `cartboy screenshot` in their own terminal.
- While a game streams to it, it is called "Chromatic Game Streaming", its player number becomes 15 and the camera goes away. So don't use the player number to find it again.
- `write-homebrew` doesn't report progress. That is why there is a timer and not a progress bar.
- `write-homebrew` alone took 31 s for 64 KB (Sario). A whole load, which also reads the cartridge before and checks it after, took 45 s for the same game and 124 s for 2 MB (Boombox). Each is one run on the same 4 MB cartridge, so a rough guide and not a formula.
- Headers are compared by both checksums. The global one alone can't tell apart two games whose headers differ but whose bytes add up the same.
