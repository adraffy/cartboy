// Stands in for chromatic-cli. The pretend cartridge is a file in $FAKE_DIR, and
// $FAKE_MODE picks what goes wrong. Like the real console, it drops off USB for a
// moment after every command.
const fs = require('node:fs');
const { join } = require('node:path');

const { FAKE_DIR, FAKE_MODE } = process.env;
const [command, ...args] = process.argv.slice(2);
const cart = join(FAKE_DIR, 'cart');
const restart = join(FAKE_DIR, 'restart');

function answer(ok, result, error) {
    console.log(JSON.stringify({ schema_version: 1, operation: command, ok, result, error }));
    process.exit(ok ? 0 : 1);
}
const good = result => answer(true, result, null);
const bad = (code, message, details) => answer(false, null, { code, message, details });

fs.appendFileSync(join(FAKE_DIR, 'log'), [command, ...args].join(' ') + '\n');
const restarting = fs.existsSync(restart) && Date.now() < Number(fs.readFileSync(restart, 'utf8'));

if (command === 'list-devices') {
    const players = FAKE_MODE === 'none' || FAKE_MODE === 'off' || restarting ? [] : FAKE_MODE === 'two' ? [1, 2] : [1];
    good({ devices: players.map(player => ({ player })), unmatched: FAKE_MODE === 'off' || restarting ? [{ function: 'gwu2x' }] : [] });
}
if (restarting) bad('device.player_not_found', 'still restarting');
fs.writeFileSync(restart, String(Date.now() + 1500));

if (command === 'detect-cart') {
    if (FAKE_MODE === 'dirty') bad('cartridge.not_readable', 'no cartridge');
    const rom = fs.readFileSync(cart);
    good({ cartridge: {
        flash: FAKE_MODE === 'retail' ? null : { capacity_bytes: 4 << 20 },
        header: { title: rom.toString('latin1', 0x134, 0x143).replace(/\0.*/s, ''), header_checksum: 'valid', stored_header_checksum: rom[0x14d], global_checksum: rom.readUInt16BE(0x14e) },
    } });
}
if (command === 'write-homebrew') {
    if (FAKE_MODE === 'inactive') bad('feature.developer_mode_required', 'Developer mode is required');
    if (FAKE_MODE === 'fail') bad('flash.write_failed', 'timed out', { phase: 'erasing' });
    if (FAKE_MODE !== 'liar') fs.copyFileSync(args[0], cart);
    good({ player: 1 });
}
if (command === 'live-demo') good({ stop_reason: 'duration_elapsed' });
bad('usage', `unknown command ${command}`);
