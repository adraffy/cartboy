# cartboy

Put a Game Boy game you made onto the rewritable cartridge in a [ModRetro Chromatic](https://modretro.com/), with one command:

```bash
cartboy path/to/game.gbc
```

It checks the file, shows what is on the cartridge, asks before erasing it, writes the game, and checks the result.

This is an unofficial tool, not made or endorsed by ModRetro. The writing itself is done by ModRetro's own [`chromatic-cli`](https://www.npmjs.com/package/@modretro/chromatic-cli), which is closed source and has its own terms. Use it for homebrew you made or have the right to use.

## Requirements

- A Chromatic with a rewritable Codex cartridge, and a USB-C data cable
- The activation code that came with it, to write cartridges
- Node 22.13+ or [Bun](https://bun.sh) (without Node, type `bunx cartboy`)

It has been used on macOS with an Apple chip. Linux and Windows are untested.

## Setup

```bash
npm install --global github:adraffy/cartboy
```

`bun` works in place of `npm`.

Then activate your computer, once. The code goes to ModRetro's tool and isn't saved:

```bash
cartboy activate
```

If you already entered the code in ModRetro's Chromatic Firmware Updater, skip this.

## Commands

| Command | What it does |
|---|---|
| `cartboy game.gbc` | Loads a game. Add `--yes` to skip the question |
| `cartboy game.gbc --try` | Plays it on the Chromatic for two minutes without writing it. Add a number for more or fewer seconds. No activation needed |
| `cartboy check game.gbc` | Looks a game file over for problems, without a Chromatic |
| `cartboy verify game.gbc` | Says whether the cartridge holds this version of the game |
| `cartboy info` | Shows what is on the cartridge |
| `cartboy reset` | Restarts the Chromatic |

## Good to know

- **Erasing is permanent.** There is no way to copy a game off the cartridge first.
- Everything that talks to the Chromatic restarts it. Save your game first.
- Quit the Chromatic Firmware Updater before using this. It keeps the USB connection busy.
- `verify`, and the check after writing, compare the game's header, not every byte.

## License

[MIT](LICENSE). ModRetro's `chromatic-cli` is not covered by it.
