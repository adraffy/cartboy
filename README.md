# cartboy

Put a Game Boy game you made onto the rewritable cartridge in a [ModRetro Chromatic](https://modretro.com/), with one command:

```bash
cartboy path/to/game.gbc
```

It checks the file, shows what is on the cartridge, asks before erasing it, writes the game, and checks the result.

This is an unofficial tool, not made or endorsed by ModRetro. The writing itself is done by ModRetro's own [`chromatic-cli`](https://www.npmjs.com/package/@modretro/chromatic-cli), which is closed source and has its own terms. Use it for homebrew you made or have the right to use.

## What you need

- A Chromatic with a rewritable Codex cartridge in it, and a USB-C data cable.
- The activation code that came with the console, to write cartridges. `--try` works without it.
- Node 22.13 or later.

## Setup

This installs cartboy and ModRetro's tool:

```bash
npm install --global github:adraffy/cartboy
```

Or with [Bun](https://bun.sh), though the command itself still runs on Node:

```bash
bun install --global github:adraffy/cartboy
```

Then activate the computer, once. It asks for the code, passes it to ModRetro's tool and doesn't keep it:

```bash
cartboy activate
```

Entering the code in ModRetro's [Chromatic Firmware Updater](https://support.modretro.com/en_us/articles/chromatic-firmware-updater-ryhoYnzCx) works too. You also need that app to update the console itself.

It has been used for real on macOS with an Apple chip. Linux and Windows are untested.

## Other commands

| Command | What it does |
|---|---|
| `cartboy check game.gbc` | Looks a game file over for problems. It doesn't need a Chromatic |
| `cartboy verify game.gbc` | Says whether the cartridge holds this version of the game |
| `cartboy info` | Shows what is on the cartridge |
| `cartboy reset` | Restarts the Chromatic |
| `cartboy activate` | Lets this computer write cartridges |
| `cartboy help` | Lists everything |

None of these change the cartridge.

## Options

These go after the game you are loading.

| Option | What it does |
|---|---|
| `--yes` | Replaces the game without asking |
| `--try [seconds]` | Plays the game on the Chromatic without writing it, for two minutes unless you say. Your computer runs the game, and activation is not needed |

## Good to know

- **Erasing is permanent.** There is no way to copy a game off the cartridge first.
- Reading the cartridge restarts the Chromatic, so save your game first. That goes for `info` and `verify` too.
- It won't interrupt a game that is streaming to the Chromatic, except with `reset`.
- Quit the Chromatic Firmware Updater before using this. It keeps the USB connection busy.
- `verify`, and the check after writing, compare the two checksums in the cartridge's header with your file. They do not read back the whole game.
- Colors are left out when the output goes to a file or another program, or when `NO_COLOR` is set.
- To use another copy of `chromatic-cli`, put its path in the `CHROMATIC_CLI` environment variable.

## Working on it

```bash
git clone https://github.com/adraffy/cartboy.git
```

In that folder, `npm install` gets ModRetro's tool, and `npm link` makes your copy the one that `cartboy` runs. Bun works too, without Node: run `bun install`, then `bun cli.js` in place of `cartboy`.

`npm test` runs everything against a pretend Chromatic, so it needs no console and touches nothing. `RUNTIME=bun npm test` does the same with Bun.

## License

[MIT](LICENSE). ModRetro's `chromatic-cli` is not covered by it.
