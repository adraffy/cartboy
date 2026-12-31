#!/usr/bin/env node
// Load a Game Boy game onto the cartridge in a connected ModRetro Chromatic.
// Run it without arguments for help. All the USB work is done by ModRetro's own
// chromatic-cli, which has to be installed separately. See README.md.

const HELP = `Usage: chromatic-cart <game.gb or game.gbc> [--yes]
       chromatic-cart <game.gb or game.gbc> --try [seconds]
       chromatic-cart info
       chromatic-cart reset

Loads a game onto the cartridge in your Chromatic, replacing what is there.
It shows you what is on the cartridge and asks before erasing it.

  info             show what is on the cartridge, without changing it
  reset            restart the Chromatic
  help             show this

  --yes            don't ask, just replace it
  --try [seconds]  play the game on the Chromatic without writing it (default 120)`;

const SEE_HELP = 'Run "chromatic-cart help" to see how to use it.';

const { spawn, spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { existsSync, readFileSync, realpathSync, statSync } = require('node:fs');
const { basename, delimiter, join, resolve } = require('node:path');
const { createInterface } = require('node:readline/promises');
const { setTimeout: sleep } = require('node:timers/promises');
const { styleText } = require('node:util');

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

// Plain text when the output isn't a terminal, or when NO_COLOR is set.
const color = (name, text, stream = process.stdout) => styleText(name, text, { stream });

class Stop extends Error {}
const stop = message => { throw new Stop(message); };
const size = bytes => bytes < 1 << 20 ? `${Math.round(bytes / 1024)} KB` : `${bytes / (1 << 20)} MB`;

function readOptions(args) {
    const [command] = args;
    if (!args.length || command === 'help' || args.includes('--help') || args.includes('-h')) return { command: 'help' };
    if (command === 'info' || command === 'reset') {
        if (args.length > 1) stop(`Use ${command} on its own.\n${SEE_HELP}`);
        return { command };
    }
    const options = { yes: false, seconds: 0 };
    const files = [];
    while (args.length) {
        const arg = args.shift();
        if (arg === '--yes' || arg === '-y') options.yes = true;
        else if (arg === '--try') options.seconds = /^\d+$/.test(args[0]) ? Number(args.shift()) : 120;
        else if (arg.startsWith('-')) stop(`I don't know the option ${arg}.\n${SEE_HELP}`);
        else files.push(arg);
    }
    if (files.length !== 1) stop(`${files.length ? 'One game at a time, please.' : 'Which game?'}\n${SEE_HELP}`);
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
async function chromatic(...args) {
    const run = spawn(process.execPath, [TOOL, ...args, '--yes', '--format', 'json'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let answer = '', errors = '';
    run.stdout.setEncoding('utf8').on('data', text => answer += text);
    run.stderr.setEncoding('utf8').on('data', text => errors += text);
    const status = await new Promise((done, fail) => run.on('close', done).on('error', fail));
    try {
        return JSON.parse(answer.trim().split('\n').pop());
    } catch {
        return { ok: false, error: { message: (answer + errors).trim() || `chromatic-cli stopped with exit code ${status}` } };
    }
}

// Counts the seconds on one line while something slow runs. chromatic-cli doesn't
// say how far it has got, so this can't be a progress bar.
async function timed(text, hint, work) {
    if (!process.stdout.isTTY) {
        console.log(`${text}${hint}`);
        return work;
    }
    const start = Date.now();
    const show = note => process.stdout.write(`\r\x1b[K${text}... ${Math.floor((Date.now() - start) / 1000)} s${note}`);
    show(hint);
    const timer = setInterval(show, 1000, hint);
    try {
        return await work;
    } finally {
        clearInterval(timer);
        show('\n');
    }
}

// Whether the header read from the cartridge is this game's. Two games can share one
// of these checksums, so it takes both.
const matches = (header, rom) => header?.header_checksum === 'valid'
    && header.stored_header_checksum === rom.headerSum && header.global_checksum === rom.checksum;

const reason = ({ error }) => `${error?.message ?? 'no reason given'}${error?.code ? ` (${error.code})` : ''}`;

// While a game streams to it, the Chromatic goes by another name and player number.
const isStreaming = device => /streaming/i.test(device.player_function?.product ?? '');

async function findChromatic() {
    let found;
    // While the Chromatic restarts it looks switched off, so give it a few seconds.
    for (let tries = 0; tries < 6; tries++) {
        if (tries) await sleep(1000);
        found = await chromatic('list-devices');
        if (!found.ok) stop(`Could not look for the Chromatic: ${reason(found)}`);
        if (found.result.devices.length || !found.result.unmatched.length) break;
    }
    const { result } = found;
    if (result.devices.length > 1) stop('More than one Chromatic is connected. Unplug the others first.');
    if (result.devices.length) return result.devices[0];
    stop(result.unmatched.length ? 'The Chromatic is plugged in but switched off. Switch it on and try again.'
        : 'No Chromatic found. Plug it in with a USB-C data cable and switch it on.');
}

// Every command restarts the Chromatic. The next one fails until it has settled.
async function waitForRestart() {
    for (let seen = 0, tries = 0; tries < 40; tries++) {
        await sleep(1000);
        const { ok, result } = await chromatic('list-devices');
        seen = ok && result.devices.length === 1 && !isStreaming(result.devices[0]) ? seen + 1 : 0;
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

async function tryOut(rom, seconds) {
    console.log(`Playing ${rom.title} on the Chromatic for ${seconds} seconds. The cartridge is not touched.`);
    const demo = await chromatic('live-demo', rom.file, '--expect-sha256', rom.sha256, '--duration', `${seconds}`, '--no-save');
    if (!demo.ok) stop(`That did not work: ${reason(demo)}`);
    console.log(color('green', 'Done.'));
}

async function readCartridge() {
    console.log('Reading the cartridge. This restarts the Chromatic.');
    const read = await chromatic('detect-cart', '--all');
    if (!read.ok) stop(`Could not read the cartridge: ${reason(read)}\nNothing was erased. Take the cartridge out, put it back in and try again.`);
    return read.result.cartridge;
}

async function showInfo(player) {
    const { flash, header } = await readCartridge();
    const rows = [
        ['Chromatic', `player ${player}`],
        ['Cartridge', flash ? `${size(flash.capacity_bytes)}, rewritable (${flash.make} ${flash.model})` : 'cannot be rewritten'],
    ];
    if (header?.header_checksum === 'valid') {
        const { title, cgb_flag, cartridge_type, rom_size, ram_size } = header;
        const saves = /BATTERY/.test(cartridge_type);
        rows.push(
            ['Game', `${title || 'no name'}${rom_size?.bytes ? `, ${size(rom_size.bytes)}` : ''}`],
            ['Runs on', cgb_flag === 0xc0 ? 'Game Boy Color only' : cgb_flag === 0x80 ? 'Game Boy and Game Boy Color' : 'Game Boy'],
            ['Made for', cartridge_type ?? 'an unknown kind of cartridge'],
            ['Save memory', !saves ? 'none' : ram_size?.bytes ? size(ram_size.bytes) : 'built in'],
        );
    } else rows.push(['Game', 'something unreadable']);
    console.log(`\n${rows.map(([name, value]) => `  ${color('cyan', `${name}:`.padEnd(14))}${value}`).join('\n')}\n`);
}

async function restart() {
    console.log('Restarting the Chromatic.');
    const reset = await chromatic('reset-device');
    if (!reset.ok) stop(`That did not work: ${reason(reset)}`);
    if (!await waitForRestart()) stop('The Chromatic did not come back. Switch it off and on.');
    console.log(color('green', 'Done. It is back.'));
}

async function load(rom, yes) {
    const { flash, header } = await readCartridge();
    if (!flash) stop('This cartridge cannot be rewritten. Nothing was erased.');
    if (rom.bytes > flash.capacity_bytes) stop(`${rom.title} is ${size(rom.bytes)} and the cartridge only holds ${size(flash.capacity_bytes)}. Nothing was erased.`);

    const known = header?.header_checksum === 'valid';
    const old = known ? header.title || 'a game with no name' : 'something unreadable';
    const same = matches(header, rom);
    console.log(`\n  On the cartridge now:  ${old}${same ? ' (this same version)' : ''}`);
    console.log(`  Will be replaced with: ${rom.title}, ${size(rom.bytes)}\n`);
    if (!rom.usualChip) console.log(`${color('yellow', 'Note: this game was made for a different kind of cartridge, so it may not run on this one.')}\n`);
    if (!yes && !await ask(`${color('yellow', `Erase ${old}? There is no way to get it back from the cartridge.`)} [y/N] `)) {
        console.log('Stopped. Nothing was erased.');
        process.exitCode = 1;
        return;
    }

    if (!await waitForRestart()) stop('The Chromatic did not come back after restarting. Nothing was erased. Switch it off and on, then try again.');
    console.log(color('yellow', 'Don\'t unplug the Chromatic or switch it off.'));
    // Only games up to 64 KB have been timed.
    const write = await timed(`Writing ${rom.title}`, rom.bytes <= 0x10000 ? ' (usually about 30 s)' : '',
        chromatic('write-homebrew', rom.file, '--expect-sha256', rom.sha256));
    if (!write.ok) {
        const { code = '', message = '', details } = write.error ?? {};
        if (/developer.mode/i.test(code + message)) stop('This computer is not activated for writing cartridges. Open ModRetro\'s Chromatic Firmware Updater,\npress Cmd-I (Ctrl-I on Windows), enter the code that came with the Chromatic, quit the updater and try again.');
        stop(`The write failed: ${reason(write)}${details?.phase ? `, while ${details.phase}` : ''}\nThe cartridge may be half written. Run the same command again to finish the job.`);
    }

    console.log('Checking the cartridge.');
    await waitForRestart();
    const after = await chromatic('detect-cart', '--all');
    if (!after.ok) stop(`The write finished, but the cartridge could not be read back to check it: ${reason(after)}`);
    if (!matches(after.result.cartridge.header, rom)) stop('The cartridge does not match the game. Run the same command again.');
    console.log(color('green', `Done. ${rom.title} is on the cartridge, and you can unplug the Chromatic.`));
}

async function main() {
    const options = readOptions(process.argv.slice(2));
    if (options.command === 'help') return console.log(HELP);
    const rom = options.command ? null : readRom(options.file);
    if (!TOOL || !existsSync(TOOL)) stop('ModRetro\'s chromatic-cli is missing. Install it with:\n  npm install --global @modretro/chromatic-cli@1.2.1');
    if (rom && !options.yes && !options.seconds && !process.stdin.isTTY) stop('Run this in a terminal so it can ask before erasing, or add --yes.');
    if (spawnSync('pgrep', ['-f', '/Contents/MacOS/(ChromaticFirmwareUpdater|MRUpdater)']).status === 0) stop('Quit the Chromatic Firmware Updater first. It keeps the USB connection busy.');
    const device = await findChromatic();
    if (options.command !== 'reset' && isStreaming(device)) stop('A game is streaming to the Chromatic, and this would cut it off. Stop that first.\nIf nothing is streaming, run "chromatic-cart reset" and try again.');
    if (options.command === 'info') await showInfo(device.player);
    else if (options.command === 'reset') await restart();
    else await (options.seconds ? tryOut(rom, options.seconds) : load(rom, options.yes));
}

main().catch(error => {
    if (error instanceof Stop) {
        // Red for what went wrong, but not for the advice after it.
        const [problem, ...rest] = error.message.split('\n');
        console.error([color('red', problem, process.stderr), ...rest].join('\n'));
    } else console.error(error);
    process.exitCode = 1;
});
