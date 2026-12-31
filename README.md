# cartboy

Put your own Game Boy games on the rewritable cartridge in a ModRetro Chromatic, with one command:

```bash
cartboy path/to/game.gbc
```

> [!NOTE]
> This is unofficial, and not made or endorsed by ModRetro. It runs their [`chromatic-cli`](https://www.npmjs.com/package/@modretro/chromatic-cli), which is closed source and has its own terms. Only load games you made or have the right to use.

## Requirements

- [ModRetro Chromatic: Codex Edition](https://openai.com/supply/co-lab/chromatic/), which comes with the rewritable cartridge and an activation code
- A USB-C data cable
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
| `cartboy screenshot` | Saves the Chromatic's screen as a PNG, in this folder or where you say. `--open` opens it, and `--up 4` makes it 4 times the Game Boy's 160×144 instead of 2. Mac only |
| `cartboy reset` | Restarts the Chromatic |

## Good to know

- **Erasing is permanent.** There is no way to copy a game off the cartridge first.
- Everything that talks to the Chromatic restarts it, except `screenshot`. Save your game first.
- Quit the Chromatic Firmware Updater before using this. It keeps the USB connection busy.
- `verify`, and the check after writing, compare the game's header, not every byte.
- Screenshots work when the game runs from the cartridge, not during `--try`. They need Apple's command line tools (`xcode-select --install`) and permission for your terminal to use cameras. Only the Chromatic's camera is ever used.

## License

[MIT](LICENSE). ModRetro's `chromatic-cli` is not covered by it.
