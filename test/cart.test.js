// Runs the command against a pretend Chromatic. No device is needed or touched.
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const { join } = require('node:path');

const CART = join(__dirname, '../cart.js');
const FAKE = join(__dirname, 'fake-cli.cjs');
const EXPECT = '/usr/bin/expect';               // types the answers in a real terminal

// A file with nothing in it but a correct header.
function rom(title, { bytes = 0x8000, chip = 0x19, version = 0 } = {}) {
    const data = Buffer.alloc(bytes);
    data.write(title, 0x134, 'latin1');
    data[0x143] = 0xc0;
    data[0x147] = chip;
    data[0x148] = Math.log2(bytes / 0x8000);
    data[0x14c] = version;
    for (let i = 0x134; i <= 0x14c; i++) data[0x14d] -= data[i] + 1;
    data.writeUInt16BE(data.reduce((sum, byte) => sum + byte, 0) & 0xffff, 0x14e);
    return data;
}
const OLD = rom('OLD');
const NEW = rom('NEW');

async function run({ mode = '', game = NEW, name = 'game.gbc', args = [name], answer }) {
    const dir = fs.mkdtempSync(join(os.tmpdir(), 'chromatic-cart-'));
    fs.writeFileSync(join(dir, 'cart'), OLD);
    fs.writeFileSync(join(dir, name), game);
    const [program, options] = answer === undefined ? [process.execPath, [CART, ...args]]
        : [EXPECT, ['-c', `set timeout 30\nspawn -noecho {${process.execPath}} {${CART}} {${name}}\nexpect -re {N\\] }\nsend "${answer}"\nexpect eof\nexit [lindex [wait] 3]`]];
    const child = spawn(program, options, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CHROMATIC_CLI: FAKE, FAKE_DIR: dir, FAKE_MODE: mode } });
    let output = '';
    child.stdout.on('data', data => output += data);
    child.stderr.on('data', data => output += data);
    const code = await new Promise(done => child.on('close', done));
    const log = join(dir, 'log');
    const result = { code, output, cart: fs.readFileSync(join(dir, 'cart')), log: fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '' };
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

describe('chromatic-cart', { concurrency: true }, () => {
    test('--yes replaces the game', async () => {
        const { code, output, cart } = await run({ args: ['game.gbc', '--yes'] });
        assert.match(output, /now: +OLD\n.*with: NEW, 32 KB/);
        assert.match(output, /Done\. NEW is on the cartridge/);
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
    refuses('no game', { args: [] }, /^Usage/);
    refuses('nobody there to answer', {}, /Run this in a terminal/);

    test('computer not activated', async () => {
        const { code, output, cart } = await run({ mode: 'inactive', args: yes });
        assert.match(output, /not activated/);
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
        for (const [key, answer] of Object.entries({ n: 'n\\r', Enter: '\\r', 'Ctrl-C': '\\003', 'Ctrl-D': '\\004' })) refuses(`${key} stops`, { answer }, /Stopped\. Nothing was erased/);
    });
});
