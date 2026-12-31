#!/usr/bin/env node
// Load a Game Boy game onto the cartridge in a connected ModRetro Chromatic.
// Run it without arguments for help. All the USB work is done by ModRetro's own
// chromatic-cli, which has to be installed separately. See README.md.

const HELP = `Usage: chromatic-cart <game.gb or game.gbc> [--yes]
       chromatic-cart <game.gb or game.gbc> --try [seconds]

Loads a game onto the cartridge in your Chromatic, replacing what is there.
It shows you what is on the cartridge and asks before erasing it.

  --yes            don't ask, just replace it
  --try [seconds]  play the game on the Chromatic without writing it (default 120)`;

const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { existsSync, readFileSync, realpathSync, statSync } = require('node:fs');
const { basename, delimiter, join, resolve } = require('node:path');
const { createInterface } = require('node:readline/promises');
const { setTimeout: sleep } = require('node:timers/promises');

const TOOL = findTool();

// Looks in $CHROMATIC_CLI, then in node_modules, then for a global install.
function findTool() {
    if (process.env.CHROMATIC_CLI) return process.env.CHROMATIC_CLI;
    try {
        return require.resolve('@modretro/chromatic-cli/bin/chromatic-cli.cjs');
    } catch {
        const found = (process.env.PATH ?? '').split(delimiter).map(folder => join(folder, 'chromatic-cli')).find(file => existsSync(file));
        return found && realpathSync(found);
    }
}

class Stop extends Error {}
const stop = message => { throw new Stop(message); };
const size = bytes => bytes < 1 << 20 ? `${Math.round(bytes / 1024)} KB` : `${bytes / (1 << 20)} MB`;

function readOptions(args) {
    const options = { yes: false, seconds: 0 };
    const files = [];
    while (args.length) {
        const arg = args.shift();
        if (arg === '--yes' || arg === '-y') options.yes = true;
        else if (arg === '--try') options.seconds = /^\d+$/.test(args[0]) ? Number(args.shift()) : 120;
        else if (arg.startsWith('-')) stop(`I don't know the option ${arg}.\n\n${HELP}`);
        else files.push(arg);
    }
    if (files.length !== 1) stop(files.length ? `One game at a time, please.\n\n${HELP}` : HELP);
    return { ...options, file: resolve(files[0]) };
}

function readRom(file) {
    if (!existsSync(file) || !statSync(file).isFile()) stop(`There is no file at ${file}`);
    if (!/\.gbc?$/i.test(file)) stop(`${basename(file)} is not a .gb or .gbc file.`);
    const rom = readFileSync(file);
    let sum = 0;
    for (let i = 0x134; i <= 0x14c; i++) sum = (sum - rom[i] - 1) & 0xff;
    if (rom.length < 0x8000 || sum !== rom[0x14d]) stop(`${basename(file)} is damaged or not a Game Boy game: its header is wrong, so it would not start.`);
    if (rom.length !== 0x8000 << rom[0x148]) stop(`${basename(file)} is ${size(rom.length)}, but its header says ${size(0x8000 << rom[0x148])}. It may be cut short.`);
    return {
        file,
        bytes: rom.length,
        title: rom.toString('latin1', 0x134, rom[0x143] & 0x80 ? 0x143 : 0x144).replace(/\0.*$/s, '').trim() || basename(file),
        headerSum: rom[0x14d],
        checksum: rom.readUInt16BE(0x14e),
        sha256: createHash('sha256').update(rom).digest('hex'),
        // No chip, or an MBC5: the kinds that are known to work on the Codex cartridge.
        usualChip: rom[0x147] === 0 || (rom[0x147] >= 0x19 && rom[0x147] <= 0x1e),
    };
}

// Runs one chromatic-cli command and gives back its JSON answer.
function chromatic(...args) {
    const run = spawnSync(process.execPath, [TOOL, ...args, '--yes', '--format', 'json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    try {
        return JSON.parse(run.stdout.trim().split('\n').pop());
    } catch {
        return { ok: false, error: { message: (run.stdout + run.stderr).trim() || `chromatic-cli stopped with exit code ${run.status}` } };
    }
}

// Whether the header read from the cartridge is this game's. Two games can share one
// of these checksums, so it takes both.
const matches = (header, rom) => header?.header_checksum === 'valid'
    && header.stored_header_checksum === rom.headerSum && header.global_checksum === rom.checksum;

const reason = ({ error }) => `${error?.message ?? 'no reason given'}${error?.code ? ` (${error.code})` : ''}`;

function findPlayer() {
    const { ok, result, error } = chromatic('list-devices');
    if (!ok) stop(`Could not look for the Chromatic: ${reason({ error })}`);
    if (result.devices.length > 1) stop('More than one Chromatic is connected. Unplug the others first.');
    if (result.devices.length) return result.devices[0].player;
    stop(result.unmatched.length ? 'The Chromatic is plugged in but switched off. Switch it on and try again.'
        : 'No Chromatic found. Plug it in with a USB-C data cable and switch it on.');
}

// Every command restarts the Chromatic. The next one fails until it has settled.
async function waitForPlayer(player) {
    for (let seen = 0, tries = 0; tries < 40; tries++) {
        await sleep(1000);
        const { ok, result } = chromatic('list-devices');
        seen = ok && result.devices.some(device => device.player === player) ? seen + 1 : 0;
        if (seen === 4) return true;
    }
    return false;
}

async function ask(question) {
    const lines = createInterface({ input: process.stdin, output: process.stdout });
    const closed = new Promise(done => lines.once('close', () => done(null)));
    const answer = await Promise.race([lines.question(question), closed]);
    lines.close();
    if (answer === null) console.log();         // Ctrl-C or Ctrl-D
    return /^y(es)?$/i.test(answer?.trim() ?? '');
}

async function tryOut(rom, player, seconds) {
    console.log(`Playing ${rom.title} on the Chromatic for ${seconds} seconds. The cartridge is not touched.`);
    const demo = chromatic('live-demo', rom.file, '--expect-sha256', rom.sha256, '--duration', `${seconds}`, '--no-save', '--player', `${player}`);
    if (!demo.ok) stop(`That did not work: ${reason(demo)}`);
    console.log('Done.');
}

async function load(rom, player, yes) {
    console.log('Reading the cartridge. This restarts the Chromatic.');
    const before = chromatic('detect-cart', '--all', '--player', `${player}`);
    if (!before.ok) stop(`Could not read the cartridge: ${reason(before)}\nNothing was erased. Take the cartridge out, put it back in and try again.`);
    const { flash, header } = before.result.cartridge;
    if (!flash) stop('This cartridge cannot be rewritten. Nothing was erased.');
    if (rom.bytes > flash.capacity_bytes) stop(`${rom.title} is ${size(rom.bytes)} and the cartridge only holds ${size(flash.capacity_bytes)}. Nothing was erased.`);

    const known = header?.header_checksum === 'valid';
    const old = known ? header.title || 'a game with no name' : 'something unreadable';
    const same = matches(header, rom);
    console.log(`\n  On the cartridge now:  ${old}${same ? ' (this same version)' : ''}`);
    console.log(`  Will be replaced with: ${rom.title}, ${size(rom.bytes)}\n`);
    if (!rom.usualChip) console.log('Note: this game was made for a different kind of cartridge, so it may not run on this one.\n');
    if (!yes && !await ask(`Erase ${old}? There is no way to get it back from the cartridge. [y/N] `)) stop('Stopped. Nothing was erased.');

    if (!await waitForPlayer(player)) stop('The Chromatic did not come back after restarting. Nothing was erased. Switch it off and on, then try again.');
    console.log(`Writing ${rom.title}. This takes half a minute or more. Don't unplug the Chromatic or switch it off.`);
    const write = chromatic('write-homebrew', rom.file, '--expect-sha256', rom.sha256, '--player', `${player}`);
    if (!write.ok) {
        const { code = '', message = '', details } = write.error ?? {};
        if (/developer.mode/i.test(code + message)) stop('This computer is not activated for writing cartridges. Open ModRetro\'s Chromatic Firmware Updater,\npress Cmd-I (Ctrl-I on Windows), enter the code that came with the Chromatic, quit the updater and try again.');
        stop(`The write failed: ${reason(write)}${details?.phase ? `, while ${details.phase}` : ''}\nThe cartridge may be half written. Run the same command again to finish the job.`);
    }

    console.log('Checking the cartridge.');
    await waitForPlayer(player);
    const after = chromatic('detect-cart', '--all', '--player', `${player}`);
    if (!after.ok) stop(`The write finished, but the cartridge could not be read back to check it: ${reason(after)}`);
    if (!matches(after.result.cartridge.header, rom)) stop('The cartridge does not match the game. Run the same command again.');
    console.log(`Done. ${rom.title} is on the cartridge, and you can unplug the Chromatic.`);
}

async function main() {
    const options = readOptions(process.argv.slice(2));
    const rom = readRom(options.file);
    if (!TOOL || !existsSync(TOOL)) stop('ModRetro\'s chromatic-cli is missing. Install it with:\n  npm install --global @modretro/chromatic-cli@1.2.1');
    if (!options.yes && !options.seconds && !process.stdin.isTTY) stop('Run this in a terminal so it can ask before erasing, or add --yes.');
    if (spawnSync('pgrep', ['-f', '/Contents/MacOS/(ChromaticFirmwareUpdater|MRUpdater)']).status === 0) stop('Quit the Chromatic Firmware Updater first. It keeps the USB connection busy.');
    const player = findPlayer();
    await (options.seconds ? tryOut(rom, player, options.seconds) : load(rom, player, options.yes));
}

main().catch(error => {
    console.error(error instanceof Stop ? error.message : error);
    process.exitCode = 1;
});
