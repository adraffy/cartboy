#!/usr/bin/env node
// Load a Game Boy game onto the cartridge in a connected ModRetro Chromatic.
// Run it without arguments for help. All the USB work is done by ModRetro's own
// chromatic-cli, which npm installs alongside this.

const SEE_HELP = 'Run "cartboy help" to see how to use it.';

const { spawn, spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { existsSync, readFileSync, statSync } = require('node:fs');
const { basename, dirname, join, resolve } = require('node:path');
const { createInterface } = require('node:readline/promises');
const { Writable } = require('node:stream');
const { setTimeout: sleep } = require('node:timers/promises');
const { styleText } = require('node:util');

const TOOL = process.env.CHROMATIC_CLI || findTool();

function findTool() {
    try {
        return require.resolve('@modretro/chromatic-cli/bin/chromatic-cli.cjs');
    } catch {
        return '';
    }
}

// Plain text when the output isn't a terminal, or when NO_COLOR is set.
const color = (name, text, stream = process.stdout) => styleText(name, text, { stream });

const HELP = {
    Games: [
        ['game.gbc', 'put it on the cartridge (asks first)'],
        ['game.gbc --yes', 'the same, without asking'],
        ['game.gbc --try [seconds]', 'play it without writing it (120 s)'],
        ['check game.gbc', 'look the file over, no Chromatic needed'],
        ['verify game.gbc', 'see if the cartridge holds this version'],
    ],
    Chromatic: [
        ['info', 'show what is on the cartridge'],
        ['screenshot [picture.png]', 'save a picture of the screen (Mac only)'],
        ['screenshot --open', 'the same, then open it'],
        ['screenshot --up 4', '4x the Game Boy\'s 160x144 (normally 2x)'],
        ['reset', 'restart it'],
        ['activate', 'let this computer write cartridges'],
    ],
};

function showHelp() {
    const lines = [`${color(['bold', 'green'], 'cartboy')} puts Game Boy games on a ModRetro Chromatic cartridge.`];
    for (const [group, commands] of Object.entries(HELP)) {
        lines.push('', color('bold', group));
        for (const [command, meaning] of commands) {
            // Words to type as they are in cyan, the parts to fill in without color.
            const words = command.split(' ').map(word => /^(\[|\d|.*\.gbc$)/.test(word) ? word : color('cyan', word)).join(' ');
            lines.push(`  ${color('dim', 'cartboy')} ${words}${' '.repeat(26 - command.length)}${meaning}`);
        }
    }
    lines.push('', color('dim', 'Games are .gb or .gbc files. More at https://github.com/adraffy/cartboy'));
    console.log(lines.join('\n'));
}

class Stop extends Error {}
function cancel(message) {
    console.log(message);
    process.exitCode = 1;
}
const stop = message => { throw new Stop(message); };
const CODEX_BYTES = 4 << 20;
const size = bytes => bytes < 1 << 20 ? `${Math.round(bytes / 1024)} KB` : `${bytes / (1 << 20)} MB`;

const timestamp = () => new Date().toLocaleString('sv').replace(/\D/g, '').replace(/(?=.{6}$)/, '-');

function readOptions(args) {
    const [command] = args;
    if (!args.length || command === 'help' || args.includes('--help') || args.includes('-h')) return { command: 'help' };
    if (['info', 'reset', 'activate'].includes(command)) {
        if (args.length > 1) stop(`Use ${command} on its own.\n${SEE_HELP}`);
        return { command };
    }
    if (command === 'screenshot') {
        const options = { command, open: false, times: 2 }, files = [];
        for (args.shift(); args.length;) {
            const arg = args.shift();
            if (arg === '--open') options.open = true;
            else if (arg === '--up') {
                options.times = Number(args.shift());
                if (!Number.isInteger(options.times) || options.times < 1 || options.times > 16) stop('--up needs a whole number from 1 to 16, like --up 4.');
            } else files.push(arg);
        }
        const [file = `chromatic-${timestamp()}.png`, ...rest] = files;
        if (rest.length || file.startsWith('-')) stop(`screenshot only takes a file name, --open and --up.\n${SEE_HELP}`);
        return { ...options, picture: resolve(file) };
    }
    const options = { yes: false, seconds: 0 };
    if (command === 'check' || command === 'verify') options.command = args.shift();
    const files = [];
    while (args.length) {
        const arg = args.shift();
        if (arg === '--yes' || arg === '-y') options.yes = true;
        else if (arg === '--try') options.seconds = /^\d+$/.test(args[0]) ? Number(args.shift()) : 120;
        else if (arg.startsWith('-')) stop(`I don't know the option ${arg}.\n${SEE_HELP}`);
        else files.push(arg);
    }
    if (files.length !== 1) stop(`${files.length ? 'One game at a time, please.' : 'Which game?'}\n${SEE_HELP}`);
    if (options.command && (options.yes || options.seconds)) stop(`${options.command} doesn't take --yes or --try.\n${SEE_HELP}`);
    return { ...options, file: resolve(files[0]) };
}

function readRom(file) {
    if (!existsSync(file) || !statSync(file).isFile()) stop(`There is no file at ${file}`);
    if (!/\.gbc?$/i.test(file)) stop(`${basename(file)} is not a .gb or .gbc file.`);
    const rom = readFileSync(file);
    let sum = 0, total = 0;
    for (let i = 0; i < rom.length; i++) if (i !== 0x14e && i !== 0x14f) total = (total + rom[i]) & 0xffff;
    for (let i = 0x134; i <= 0x14c; i++) sum = (sum - rom[i] - 1) & 0xff;
    if (rom.length < 0x8000 || sum !== rom[0x14d]) stop(`${basename(file)} is damaged or not a Game Boy game: its header is wrong, so it would not start.`);
    if (rom.length !== 0x8000 << rom[0x148]) stop(`${basename(file)} is ${size(rom.length)}, but its header says ${size(0x8000 << rom[0x148])}. It may be cut short.`);
    return {
        file,
        bytes: rom.length,
        title: rom.toString('latin1', 0x134, rom[0x143] & 0x80 ? 0x143 : 0x144).replace(/\0.*$/s, '').trim() || basename(file),
        headerSum: rom[0x14d],
        checksum: rom.readUInt16BE(0x14e),
        intact: total === rom.readUInt16BE(0x14e),
        sha256: createHash('sha256').update(rom).digest('hex'),
        color: rom[0x143],
        chip: rom[0x147],
        saves: rom[0x149],
    };
}

// The byte at 0x147 in a game's header: the kind of cartridge it was made for.
const CHIPS = {
    0x00: 'no chip', 0x01: 'MBC1', 0x02: 'MBC1+RAM', 0x03: 'MBC1+RAM+BATTERY', 0x05: 'MBC2', 0x06: 'MBC2+BATTERY', 0x08: 'RAM', 0x09: 'RAM+BATTERY',
    0x0f: 'MBC3+TIMER+BATTERY', 0x10: 'MBC3+TIMER+RAM+BATTERY', 0x11: 'MBC3', 0x12: 'MBC3+RAM', 0x13: 'MBC3+RAM+BATTERY',
    0x19: 'MBC5', 0x1a: 'MBC5+RAM', 0x1b: 'MBC5+RAM+BATTERY', 0x1c: 'MBC5+RUMBLE', 0x1d: 'MBC5+RUMBLE+RAM', 0x1e: 'MBC5+RUMBLE+RAM+BATTERY',
};
const SAVE_BYTES = { 1: 0x800, 2: 0x2000, 3: 0x8000, 4: 0x20000, 5: 0x10000 };

// No chip, or an MBC5: the kinds that are known to work on the Codex cartridge.
const isUsualChip = chip => chip === 0 || (chip >= 0x19 && chip <= 0x1e);
const UNUSUAL_CHIP = 'Note: this game was made for a different kind of cartridge, so it may not run on this one.';

const gameRows = ({ title, bytes, color, chip, saves }) => [
    ['Game', `${title || 'no name'}, ${size(bytes)}`],
    ['Runs on', color === 0xc0 ? 'Game Boy Color only' : color === 0x80 ? 'Game Boy and Game Boy Color' : 'Game Boy'],
    ['Made for', CHIPS[chip] ?? 'an unknown kind of cartridge'],
    ['Save memory', !/BATTERY/.test(CHIPS[chip]) ? 'none' : SAVE_BYTES[saves] ? size(SAVE_BYTES[saves]) : 'built in'],
];
const showRows = rows => console.log(`\n${rows.map(([name, value]) => `  ${color('cyan', `${name}:`.padEnd(14))}${value}`).join('\n')}\n`);

function check(rom) {
    showRows(gameRows(rom));
    const notes = [];
    if (rom.bytes > CODEX_BYTES) notes.push(`Note: this is too big for the ${size(CODEX_BYTES)} Codex cartridge.`);
    if (!isUsualChip(rom.chip)) notes.push(UNUSUAL_CHIP);
    if (!rom.intact) notes.push('Note: its checksum is wrong, so the file may be damaged. The console does not check this.');
    console.log(notes.length ? color('yellow', notes.join('\n')) : color('green', 'No problems found. This only looks at the file, so play it to be sure.'));
}

async function run(program, args) {
    const child = spawn(program, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '', errors = '';
    child.stdout.setEncoding('utf8').on('data', text => output += text);
    child.stderr.setEncoding('utf8').on('data', text => errors += text);
    const status = await new Promise((done, fail) => child.on('close', done).on('error', fail));
    return { status, output, errors };
}

// Runs one chromatic-cli command and gives back its JSON answer.
async function chromatic(...args) {
    const { status, output, errors } = await run(process.execPath, [TOOL, ...args, '--yes', '--format', 'json']);
    try {
        return JSON.parse(output.trim().split('\n').pop());
    } catch {
        return { ok: false, error: { message: (output + errors).trim() || `chromatic-cli stopped with exit code ${status}` } };
    }
}

// Writing 64 KB took 31 s. Loading 2 MB took 124 s with the checks before and after, so the
// writing was a bit under 2 minutes. Other sizes are a guess from those two.
const writeTime = bytes => bytes <= 0x10000 ? 'usually about 30 s' : bytes < 0x200000 ? 'probably under 2 minutes'
    : bytes === 0x200000 ? 'usually about 2 minutes' : 'probably over 2 minutes';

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

// Gives back what was typed, or nothing after Ctrl-C or Ctrl-D.
async function readLine(question, { hidden = false } = {}) {
    const nowhere = new Writable({ write: (chunk, encoding, done) => done() });
    const lines = createInterface({ input: process.stdin, output: hidden ? nowhere : process.stdout, terminal: true });
    const closed = new Promise(done => lines.once('close', () => done(null)));
    const typed = lines.question(hidden ? '' : question);
    if (hidden) process.stdout.write(question);  // only now, when the terminal has stopped showing keys
    const answer = await Promise.race([typed, closed]);
    lines.close();
    if (hidden || answer === null) console.log();
    return answer?.trim() ?? '';
}

const ask = async question => /^y(es)?$/i.test(await readLine(question));

// The code goes straight to chromatic-cli. It is never shown or saved here.
async function activate() {
    console.log('This lets this computer write cartridges. Use the activation code that came with your Chromatic.');
    const code = await readLine('Activation code (hidden as you type): ', { hidden: true });
    if (!code) return cancel('Stopped. Nothing was activated.');
    if (!/^[^\s-]\S*$/.test(code)) stop('That does not look like an activation code. Nothing was activated.');
    const result = await chromatic('activate', code);
    if (result.ok) return console.log(color('green', 'Done. This computer can write cartridges now.'));
    if (result.error?.code === 'activation.rejected') stop('ModRetro did not accept that code. Check it and try again.');
    stop(`That did not work: ${reason(result).replaceAll(code, '(your code)')}`);
}

// For commands that write nothing. The Chromatic stays listed for a moment before it
// drops off to restart, so a command sent right after another can miss it.
async function chromaticAgain(...args) {
    const first = await chromatic(...args);
    if (first.ok || !isMissing(first) || !await waitForRestart()) return first;
    return chromatic(...args);
}
const isMissing = ({ error }) => /^device\.(none_found|player_not_found)$/.test(error?.code);

async function tryOut(rom, seconds) {
    console.log(`Playing ${rom.title} on the Chromatic for ${seconds} seconds. The cartridge is not touched.`);
    const demo = await chromaticAgain('live-demo', rom.file, '--expect-sha256', rom.sha256, '--duration', `${seconds}`, '--no-save');
    if (!demo.ok) stop(`That did not work: ${reason(demo)}`);
    console.log(color('green', 'Done.'));
}

async function readCartridge() {
    console.log('Reading the cartridge. This restarts the Chromatic.');
    const read = await chromaticAgain('detect-cart', '--all');
    if (!read.ok) stop(`Could not read the cartridge: ${reason(read)}\nNothing was erased. ${isMissing(read) ? 'Check the cable and that the Chromatic is on, then' : 'Take the cartridge out, put it back in and'} try again.`);
    return read.result.cartridge;
}

async function showInfo(player) {
    const { flash, header } = await readCartridge();
    const rows = [
        ['Chromatic', `player ${player}`],
        ['Cartridge', flash ? `${size(flash.capacity_bytes)}, rewritable (${flash.make} ${flash.model})` : 'cannot be rewritten'],
    ];
    if (header?.header_checksum === 'valid') {
        rows.push(...gameRows({ title: header.title, bytes: 0x8000 << header.rom_size?.code, color: header.cgb_flag, chip: header.cartridge_type_code, saves: header.ram_size?.code }));
    } else rows.push(['Game', 'something unreadable']);
    showRows(rows);
}

// The Chromatic is also a USB camera that shows its own screen. This restarts nothing.
function checkPicture(file) {
    if (process.platform !== 'darwin') stop('Screenshots only work on a Mac.');
    if (!/\.png$/i.test(file)) stop('The picture has to be a .png file.');
    if (existsSync(file)) stop(`${file} already exists. Pick another name.`);
    if (!existsSync(dirname(file))) stop(`There is no folder at ${dirname(file)}`);
    if (spawnSync('xcode-select', ['-p']).status !== 0) stop('Screenshots need Apple\'s command line tools. Install them with:\n  xcode-select --install');
}

async function screenshot({ picture: file, open, times }) {
    const { status, output, errors } = await run('swift', [join(__dirname, 'screenshot.swift'), file, String(times)]);
    if (status === 3) stop('The Chromatic\'s camera is not showing up. Unplug it, plug it back in and try again.');
    if (status === 4) stop('macOS is not letting this app use cameras. Allow it in System Settings, under Privacy & Security > Camera, then try again.');
    if (status === 6) stop('macOS would not let this app ask to use the camera. Run the same command in the Terminal app.');
    if (status === 5) stop('The Chromatic did not send a picture. Close any other app that is using it as a camera and try again.');
    if (status !== 0) stop(`Could not save the picture: ${(errors + output).trim() || `swift stopped with exit code ${status}`}`);
    console.log(color('green', `Saved ${file}`));
    if (open && (await run('open', [file])).status !== 0) stop('It is saved, but macOS could not open it.');
}

async function verify(rom) {
    const { header } = await readCartridge();
    if (matches(header, rom)) return console.log(color('green', `Yes, the cartridge holds this version of ${rom.title}.`));
    if (header?.header_checksum !== 'valid') stop('No, there is nothing readable on the cartridge.');
    stop(header.title === rom.title ? `No, the cartridge holds a different version of ${rom.title}.`
        : `No, the cartridge holds ${header.title || 'a game with no name'}, not ${rom.title}.`);
}

async function restart() {
    console.log('Restarting the Chromatic.');
    const reset = await chromaticAgain('reset-device');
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
    if (!isUsualChip(rom.chip)) console.log(`${color('yellow', UNUSUAL_CHIP)}\n`);
    if (!yes && !await ask(`${color('yellow', `Erase ${old}? There is no way to get it back from the cartridge.`)} [y/N] `)) return cancel('Stopped. Nothing was erased.');

    if (!await waitForRestart()) stop('The Chromatic did not come back after restarting. Nothing was erased. Switch it off and on, then try again.');
    console.log(color('yellow', 'Don\'t unplug the Chromatic or switch it off.'));
    const write = await timed(`Writing ${rom.title}`, ` (${writeTime(rom.bytes)})`,
        chromatic('write-homebrew', rom.file, '--expect-sha256', rom.sha256));
    if (!write.ok) {
        const { code = '', message = '', details } = write.error ?? {};
        if (/developer.mode/i.test(code + message)) stop('This computer is not activated for writing cartridges. Nothing was erased.\nRun "cartboy activate" with the code that came with the Chromatic, then try again.');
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
    if (options.command === 'help') return showHelp();
    const rom = options.file && readRom(options.file);
    if (options.command === 'check') return check(rom);
    if (options.command === 'screenshot') checkPicture(options.picture);
    if (!TOOL || !existsSync(TOOL)) stop(`ModRetro's chromatic-cli is missing. Run "npm install" in ${__dirname}`);
    if (options.command === 'activate') return process.stdin.isTTY ? activate() : stop('Run this in a terminal, so it can ask for the code.');
    if (!options.command && !options.yes && !options.seconds && !process.stdin.isTTY) stop('Run this in a terminal so it can ask before erasing, or add --yes.');
    if (spawnSync('pgrep', ['-f', '/Contents/MacOS/(ChromaticFirmwareUpdater|MRUpdater)']).status === 0) stop('Quit the Chromatic Firmware Updater first. It keeps the USB connection busy.');
    const device = await findChromatic();
    if (options.command === 'screenshot' && isStreaming(device)) stop('A game is streaming to the Chromatic, and its camera is off while that lasts.\nScreenshots work when it plays from the cartridge.');
    if (options.command !== 'reset' && isStreaming(device)) stop('A game is streaming to the Chromatic, and this would cut it off. Stop that first.\nIf nothing is streaming, run "cartboy reset" and try again.');
    if (options.command === 'info') await showInfo(device.player);
    else if (options.command === 'reset') await restart();
    else if (options.command === 'verify') await verify(rom);
    else if (options.command === 'screenshot') await screenshot(options);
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
