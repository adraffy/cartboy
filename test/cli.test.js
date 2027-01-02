// Runs the command against a pretend Chromatic. No device is needed or touched.
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const { join } = require('node:path');

const CLI = join(__dirname, '../cli.js');
const FAKE = join(__dirname, 'fake-chromatic.cjs');
const RUNTIME = process.env.RUNTIME || process.execPath;     // RUNTIME=bun tests it with Bun
const EXPECT = '/usr/bin/expect';               // types the answers in a real terminal

// A file with nothing in it but a correct header.
function rom(title, { bytes = 0x8000, chip = 0x19, version = 0, color = 0xc0, saves = 0 } = {}) {
    const data = Buffer.alloc(bytes);
    data.write(title, 0x134, 'latin1');
    data[0x143] = color;
    data[0x147] = chip;
    data[0x148] = Math.log2(bytes / 0x8000);
    data[0x149] = saves;
    data[0x14c] = version;
    for (let i = 0x134; i <= 0x14c; i++) data[0x14d] -= data[i] + 1;
    data.writeUInt16BE(data.reduce((sum, byte) => sum + byte, 0) & 0xffff, 0x14e);
    return data;
}
const OLD = rom('OLD');
const NEW = rom('NEW');

async function run({ env = {}, mode = '', old = OLD, game = NEW, name = 'game.gbc', args = [name], answer }) {
    const dir = fs.mkdtempSync(join(os.tmpdir(), 'cartboy-'));
    fs.writeFileSync(join(dir, 'cart'), old);
    fs.writeFileSync(join(dir, name), game);
    const [program, options] = answer === undefined ? [RUNTIME, [CLI, ...args]]
        : [EXPECT, ['-c', `set timeout 30\nspawn -noecho {${RUNTIME}} {${CLI}} ${args.map(arg => `{${arg}}`).join(' ')}\nexpect -re {N\\] |type\\): }\nsend -- "${answer}"\nexpect eof\nexit [lindex [wait] 3]`]];
    const child = spawn(program, options, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, TERM: 'xterm-256color', NO_COLOR: undefined, NODE_DISABLE_COLORS: undefined, FORCE_COLOR: undefined, CHROMATIC_CLI: FAKE, FAKE_DIR: dir, FAKE_MODE: mode, ...env } });
    let output = '', errors = '';
    child.stdout.on('data', data => output += data);
    child.stderr.on('data', data => { output += data; errors += data; });
    const code = await new Promise(done => child.on('close', done));
    const log = join(dir, 'log');
    const result = { code, output, errors, files: fs.readdirSync(dir), cart: fs.readFileSync(join(dir, 'cart')), log: fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '' };
    fs.rmSync(dir, { recursive: true });
    return result;
}

// It must stop with this message, and never get as far as writing.
const refuses = (name, options, message) => test(name, async () => {
    const { code, output, cart, log } = await run(options);
    assert.match(output, message);
    assert.equal(code, 1);
    assert.doesNotMatch(log, /write-homebrew/);
    assert.deepEqual(cart, OLD);
});

describe('cartboy', { concurrency: true }, () => {
    for (const [kilobytes, time] of [[64, 'usually about 30 s'], [128, 'probably under 2 minutes'], [2048, 'usually about 2 minutes'], [4096, 'probably over 2 minutes']])
        test(`a ${kilobytes} KB game is ${time}`, async () => {
            const { code, output } = await run({ game: rom('BIG', { bytes: kilobytes << 10 }), args: ['game.gbc', '--yes'] });
            assert.ok(output.includes(`Writing BIG (${time})\n`), output);
            assert.equal(code, 0);
        });
    test('--yes replaces the game', async () => {
        const { code, output, cart } = await run({ args: ['game.gbc', '--yes'] });
        assert.match(output, /now: +OLD\n.*with: NEW, 32 KB/);
        assert.match(output, /Writing NEW \(usually about 30 s\)\n[^]*Done\. NEW is on the cartridge/);
        assert.doesNotMatch(output, /\x1b/);       // no timer or colors in a log file
        assert.equal(code, 0);
        assert.deepEqual(cart, NEW);
    });
    test('says when the same version is already there', async () => {
        assert.match((await run({ game: OLD, args: ['game.gbc', '--yes'] })).output, /OLD \(this same version\)/);
    });
    test('tells two versions of a game apart', async () => {
        assert.doesNotMatch((await run({ game: rom('OLD', { version: 1 }), args: ['game.gbc', '--yes'] })).output, /same version/);
    });
    test('warns about other cartridge chips, and takes names with spaces', async () => {
        const { code, output } = await run({ name: 'my game.gb', game: rom('MBC3', { chip: 0x11 }), args: ['my game.gb', '--yes'] });
        assert.match(output, /made for a different kind of cartridge/);
        assert.equal(code, 0);
    });
    for (const [args, seconds] of [[['game.gbc', '--try'], 120], [['--try', '7', 'game.gbc'], 7]]) test(`${args.join(' ')} writes nothing`, async () => {
        const { code, cart, log } = await run({ args });
        assert.equal(code, 0);
        assert.match(log, new RegExp(`live-demo .*--duration ${seconds} `));
        assert.doesNotMatch(log, /write-homebrew/);
        assert.deepEqual(cart, OLD);
    });

    const info = options => run({ args: ['info'], ...options });
    test('info shows the cartridge and changes nothing', async () => {
        const { code, output, cart, log } = await info();
        for (const row of ['Chromatic:    player 1', 'Cartridge:    4 MB, rewritable (ISSI IS29GL032)', 'Game:         OLD, 32 KB', 'Runs on:      Game Boy Color only', 'Made for:     MBC5', 'Save memory:  none']) assert.ok(output.includes(`  ${row}\n`), `${row} is missing from ${output}`);
        assert.equal(code, 0);
        assert.doesNotMatch(log, /write-homebrew/);
        assert.deepEqual(cart, OLD);
    });
    test('info on a game that saves', async () => {
        const { output } = await info({ old: rom('SAVER', { chip: 0x1b, color: 0x80, saves: 3 }) });
        assert.match(output, /Runs on: +Game Boy and Game Boy Color\n.*MBC5\+RAM\+BATTERY\n.*Save memory: +32 KB/);
    });
    test('info on an old game for another kind of cartridge', async () => {
        assert.match((await info({ old: rom('MONO', { chip: 0x04, color: 0 }) })).output, /Runs on: +Game Boy\n.*unknown kind of cartridge/);
    });
    test('info on a cartridge that cannot be rewritten', async () => {
        assert.match((await info({ mode: 'retail' })).output, /cannot be rewritten\n.*Game: +OLD/);
    });
    test('info when the game is unreadable', async () => {
        const { code, output } = await info({ mode: 'blank' });
        assert.match(output, /Game: +something unreadable\n\n$/);
        assert.equal(code, 0);
    });
    test('waits for a Chromatic that is still restarting', async () => {
        assert.match((await info({ mode: 'restarting' })).output, /Game: +OLD/);
    });
    for (const args of [['info'], ['verify', 'game.gbc'], ['reset'], ['game.gbc', '--try']]) test(`${args.join(' ')} tries again if the Chromatic was just dropping off`, async () => {
        const { code, output } = await run({ mode: 'dropping', game: OLD, args });
        assert.doesNotMatch(output, /none_found/);
        assert.equal(code, 0);
    });
    refuses('a Chromatic that never answers', { mode: 'unplugged', args: ['info'] }, /none_found\)\nNothing was erased\. Check the cable/);
    test('reset restarts it and waits until it is back', async () => {
        const { code, output, log } = await run({ args: ['reset'] });
        assert.match(output, /Done\. It is back/);
        assert.equal(code, 0);
        assert.match(log, /reset-device /);
        assert.doesNotMatch(log, /write-homebrew/);
    });
    test('reset works while a game is streaming, though the player number changes', async () => {
        const { code, output } = await run({ mode: 'streaming', args: ['reset'] });
        assert.match(output, /Done\. It is back/);
        assert.equal(code, 0);
    });
    for (const args of [['info'], ['verify', 'game.gbc'], ['game.gbc', '--yes'], ['game.gbc', '--try']]) test(`${args.join(' ')} leaves a streaming game alone`, async () => {
        const { code, output, log } = await run({ mode: 'streaming', args });
        assert.match(output, /streaming to the Chromatic/);
        assert.equal(code, 1);
        assert.match(log, /^(list-devices .*\n)+$/);
    });
    const check = game => run({ args: ['check', 'game.gbc'], game, mode: 'none', env: { CHROMATIC_CLI: '/nowhere' } });
    test('check describes a file without a Chromatic or chromatic-cli', async () => {
        const { code, output, errors, log } = await check(rom('SAVER', { bytes: 0x20000, chip: 0x1b, color: 0x80, saves: 3 }));
        assert.match(output, /Game: +SAVER, 128 KB\n +Runs on: +Game Boy and Game Boy Color\n +Made for: +MBC5\+RAM\+BATTERY\n +Save memory: +32 KB\n\nNo problems found/);
        assert.equal(errors, '');
        assert.equal(code, 0);
        assert.equal(log, '');
    });
    test('check notes what could go wrong', async () => {
        const game = rom('ODD', { bytes: 8 << 20, chip: 0x11 });
        game[0x4000] ^= 1;
        const { code, output } = await check(game);
        for (const text of [/too big for the 4 MB/, /different kind of cartridge/, /checksum is wrong/]) assert.match(output, text);
        assert.doesNotMatch(output, /No problems/);
        assert.equal(code, 0);
    });
    refuses('check on a damaged file', { args: ['check', 'game.gbc'], game: Buffer.from(NEW).fill(1, 0x134, 0x135) }, /damaged or not a Game Boy game/);

    test('verify finds the same version', async () => {
        const { code, output, cart, log } = await run({ args: ['verify', 'game.gbc'], game: OLD });
        assert.match(output, /Yes, the cartridge holds this version of OLD/);
        assert.equal(code, 0);
        assert.doesNotMatch(log, /write-homebrew/);
        assert.deepEqual(cart, OLD);
    });
    refuses('verify with another game', { args: ['verify', 'game.gbc'] }, /No, the cartridge holds OLD, not NEW/);
    refuses('verify with another version', { args: ['verify', 'game.gbc'], game: rom('OLD', { version: 1 }) }, /No, the cartridge holds a different version of OLD/);
    refuses('verify with nothing readable', { args: ['verify', 'game.gbc'], mode: 'blank' }, /nothing readable/);
    refuses('verify without a game', { args: ['verify'] }, /Which game\?/);
    refuses('verify with --yes', { args: ['verify', 'game.gbc', '--yes'] }, /doesn't take --yes or --try/);
    describe('screenshot', { concurrency: true, skip: process.platform !== 'darwin' && 'needs a Mac' }, () => {
        const env = { PATH: `${join(__dirname, 'fake-mac')}:${process.env.PATH}` };
        for (const [args, name] of [[['screenshot'], /^chromatic-\d{8}-\d{6}\.png$/], [['screenshot', 'my game.png'], /^my game\.png$/]]) test(`${args.join(' ')} saves a picture without restarting anything`, async () => {
            const { code, output, files, log } = await run({ args, env });
            assert.match(output, /^Saved .*\.png\n$/);
            assert.equal(files.filter(file => name.test(file)).length, 1, files.join());
            assert.equal(code, 0);
            assert.match(log, /^(list-devices .*\n)+$/);
        });
        for (const args of [['screenshot', '--open'], ['screenshot', '--open', 'a.png'], ['screenshot', 'a.png', '--open']]) test(`${args.join(' ')} opens the picture`, async () => {
            const { code, output, files } = await run({ args, env });
            assert.match(output, /^Saved .*\.png\n$/);
            assert.equal(files.filter(file => file.endsWith('.png')).length, 1);
            assert.equal(files.filter(file => file.endsWith('.png.opened')).length, 1, files.join());
            assert.equal(code, 0);
        });
        for (const [args, times] of [[[], 2], [['--up', '4'], 4], [['--up', '1', 'a.png'], 1], [['a.png', '--open', '--up', '16'], 16]]) test(`screenshot ${args.join(' ')} is ${times} times the size`, async () => {
            const { code, files } = await run({ args: ['screenshot', ...args], env });
            assert.ok(files.includes(`times-${times}`), files.join());
            assert.equal(files.filter(file => file.endsWith('.png')).length, 1);
            assert.equal(code, 0);
        });
        for (const up of [[], ['0'], ['17'], ['2.5'], ['-1'], ['big'], ['a.png']]) refuses(`screenshot --up ${up}`, { args: ['screenshot', '--up', ...up], env }, /whole number from 1 to 16/);
        test('screenshot leaves the picture closed unless asked', async () => {
            const { files } = await run({ args: ['screenshot'], env });
            assert.ok(!files.some(file => file.endsWith('.opened')), files.join());
        });
        test('screenshot --open says the picture is saved when it cannot be opened', async () => {
            const { code, output, files } = await run({ mode: 'cannot-open', args: ['screenshot', '--open'], env });
            assert.match(output, /Saved .*It is saved, but macOS could not open it/s);
            assert.equal(files.filter(file => file.endsWith('.png')).length, 1);
            assert.equal(code, 1);
        });
        for (const [mode, message] of Object.entries({
            'no-camera': /camera is not showing up/,
            'not-allowed': /Privacy & Security > Camera/,
            'no-picture': /did not send a picture/,
            'cannot-ask': /in the Terminal app/,
            broken: /Could not save the picture: it broke/,
            'no-tools': /xcode-select --install/,
            streaming: /its camera is off/,
            none: /No Chromatic found/,
        })) test(`screenshot with ${mode}`, async () => {
            const { code, output, files } = await run({ mode, args: ['screenshot'], env });
            assert.match(output, message);
            assert.equal(code, 1);
            assert.ok(!files.some(file => file.endsWith('.png')));
        });
        refuses('screenshot over another file', { args: ['screenshot', 'old.png'], name: 'old.png', env }, /old\.png already exists/);
        refuses('screenshot as something else', { args: ['screenshot', 'game.gbc'], env }, /has to be a \.png/);
        refuses('screenshot into a missing folder', { args: ['screenshot', 'nowhere/a.png'], env }, /no folder at .*nowhere/);
        refuses('screenshot with an option', { args: ['screenshot', '--try'], env }, /only takes a file name/);
    });
    refuses('activate with nobody there to type', { args: ['activate'] }, /Run this in a terminal, so/);
    refuses('a code typed where it would be saved', { args: ['activate', 'SOME-CODE'] }, /Use activate on its own/);
    refuses('chromatic-cli is missing', { args: ['info'], env: { CHROMATIC_CLI: '/nowhere' } }, /chromatic-cli is missing/);
    refuses('info and reset with anything else', { args: ['info', 'game.gbc'] }, /Use info on its own/);
    refuses('reset with no Chromatic', { mode: 'none', args: ['reset'] }, /No Chromatic found/);

    const yes = ['game.gbc', '--yes'];
    refuses('no Chromatic', { mode: 'none', args: yes }, /No Chromatic found/);
    refuses('switched off', { mode: 'off', args: yes }, /switched off/);
    refuses('two of them', { mode: 'two', args: yes }, /More than one/);
    refuses('unreadable cartridge', { mode: 'dirty', args: yes }, /Could not read the cartridge.*\nNothing was erased/);
    refuses('cartridge that cannot be rewritten', { mode: 'retail', args: yes }, /cannot be rewritten/);
    refuses('game too big', { game: rom('HUGE', { bytes: 8 << 20 }), args: yes }, /only holds 4 MB/);
    refuses('game cut short', { game: rom('CUT', { bytes: 0x10000 }).subarray(0, 40000), args: yes }, /cut short/);
    refuses('damaged header', { game: Buffer.from(NEW).fill(1, 0x134, 0x135), args: yes }, /damaged or not a Game Boy game/);
    refuses('tiny file', { game: Buffer.from('hi'), args: yes }, /damaged or not a Game Boy game/);
    refuses('some other file', { name: 'notes.txt', args: ['notes.txt', '--yes'] }, /not a \.gb or \.gbc/);
    refuses('missing file', { args: ['nope.gbc', '--yes'] }, /no file at/);
    refuses('mistyped option', { args: ['game.gbc', '--yse'] }, /don't know the option --yse/);
    refuses('an option but no game', { args: ['--yes'] }, /Which game\?/);
    for (const args of [[], ['help'], ['--help'], ['-h'], ['game.gbc', '--help']]) test(`help is not an error: ${args.join(' ') || 'nothing typed'}`, async () => {
        const { code, output, errors, log } = await run({ args });
        assert.match(output, /^cartboy puts Game Boy games[^]*cartboy game\.gbc --yes +the same[^]*cartboy reset +restart it\n/);
        assert.equal(errors, '');
        assert.equal(code, 0);
        assert.equal(log, '');
    });
    refuses('nobody there to answer', {}, /Run this in a terminal/);

    test('computer not activated', async () => {
        const { code, output, cart } = await run({ mode: 'inactive', args: yes });
        assert.match(output, /not activated.*Nothing was erased\.\nRun "cartboy activate"/);
        assert.equal(code, 1);
        assert.deepEqual(cart, OLD);
    });
    test('a failed write says so', async () => {
        const { code, output } = await run({ mode: 'fail', args: yes });
        assert.match(output, /write failed.*while erasing\n.*half written/);
        assert.equal(code, 1);
    });
    test('a write that did not take is noticed', async () => {
        const { code, output } = await run({ mode: 'liar', args: yes });
        assert.match(output, /does not match the game/);
        assert.equal(code, 1);
    });

    describe('asking first', { concurrency: true, skip: !fs.existsSync(EXPECT) && 'needs expect' }, () => {
        test('y goes ahead', async () => {
            const { code, cart } = await run({ answer: 'y\\r' });
            assert.equal(code, 0);
            assert.deepEqual(cart, NEW);
        });
        test('counts the seconds while it writes', async () => {
            const { code, output } = await run({ mode: 'slow', answer: 'y\\r' });
            for (const text of ['0 s (usually about 30 s)', '1 s (usually about 30 s)', '2 s (usually about 30 s)', '2 s\r\nChecking']) assert.ok(output.includes(`\r\x1b[KWriting NEW... ${text}`), `${text} is missing from ${JSON.stringify(output)}`);
            assert.equal(code, 0);
        });
        test('colors the question and the result', async () => {
            const { output } = await run({ answer: 'y\\r' });
            assert.match(output, /\x1b\[33mErase OLD\?[^\x1b]*\x1b\[39m \[y\/N\] /);
            assert.match(output, /\x1b\[32mDone\. NEW is on/);
        });
        test('colors a problem red, but not the advice after it', async () => {
            assert.match((await run({ mode: 'fail', answer: 'y\\r' })).output, /\x1b\[31mThe write failed[^\n]*\x1b\[39m\r\nThe cartridge may/);
        });
        test('NO_COLOR turns the colors off', async () => {
            const { code, output } = await run({ answer: 'y\\r', env: { NO_COLOR: '1' } });
            assert.doesNotMatch(output, /\x1b\[\d+m/);
            assert.equal(code, 0);
        });
        const activate = answer => run({ args: ['activate'], answer });
        test('activate passes the code on without showing it', async () => {
            const { code, output } = await activate('GOOD-CODE\\r');
            assert.match(output, /Done\. This computer can write/);
            assert.doesNotMatch(output, /GOOD/);
            assert.equal(code, 0);
        });
        for (const [name, answer, message] of [
            ['a wrong code', 'WRONG\\r', /did not accept that code/],
            ['a failure that repeats the code', 'OFFLINE\\r', /\/activations\/\(your code\) timed out/],
            ['something that is not a code', '--help\\r', /does not look like/],
            ['nothing', '\\r', /Nothing was activated/],
            ['Ctrl-C', '\\003', /Nothing was activated/],
        ]) test(`activate with ${name}`, async () => {
            const { code, output } = await activate(answer);
            assert.match(output, message);
            assert.doesNotMatch(output, /WRONG|OFFLINE|--help/);
            assert.equal(code, 1);
        });
        for (const [key, answer] of Object.entries({ n: 'n\\r', Enter: '\\r', 'Ctrl-C': '\\003', 'Ctrl-D': '\\004' })) refuses(`${key} stops`, { answer }, /Stopped\. Nothing was erased/);
    });
});
