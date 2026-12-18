// Stand-in for Ren's native messaging host, for tests/e2e-ren.mjs only. It
// behaves the way Ren's host does (docs/ren-bridge.md):
//
// - Chrome starts it for each connectNative call. It relays Chrome's frames
//   (stdio: 4-byte little-endian length, then JSON) to the test's stand-in Ren
//   over TCP (one JSON message per line), and back.
// - While Ren isn't there it keeps Chrome's connection open and retries Ren
//   every 200 ms. When Ren goes away it tells Chromarc `detached`; when Ren
//   comes back it replays Chromarc's hello.
// - After relaying a `bye` it closes Chrome's connection.
//
// Test-only controls from the stand-in Ren, never relayed: `__exit` ends the
// host at once, as a crash would. On each connection it first tells Ren its
// pid (`__host`), so the test can count host starts.
import { connect } from 'node:net';

const port = Number(process.env.CHROMARC_E2E_REN_PORT);
let socket;
let attached = false;
let hello;

function frame(message) {
  const body = Buffer.from(JSON.stringify(message), 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length);
  return Buffer.concat([head, body]);
}

function toChrome(message, then) {
  process.stdout.write(frame(message), then);
}

function attach() {
  const s = connect(port, '127.0.0.1');
  socket = s;
  s.setEncoding('utf8');
  s.on('connect', () => {
    attached = true;
    s.write(`${JSON.stringify({ type: '__host', pid: process.pid })}\n`);
    if (hello) s.write(`${JSON.stringify(hello)}\n`);
  });
  let lines = '';
  s.on('data', (chunk) => {
    lines += chunk;
    let end;
    while ((end = lines.indexOf('\n')) >= 0) {
      const message = JSON.parse(lines.slice(0, end));
      lines = lines.slice(end + 1);
      if (message.type === '__exit') process.exit(0);
      if (message.type === 'bye') toChrome(message, () => process.exit(0));
      else toChrome(message);
    }
  });
  s.on('error', () => {});
  s.on('close', () => {
    if (attached) toChrome({ type: 'detached' });
    attached = false;
    setTimeout(attach, 200);
  });
}

let frames = Buffer.alloc(0);
process.stdin.on('data', (chunk) => {
  frames = Buffer.concat([frames, chunk]);
  while (frames.length >= 4) {
    const length = frames.readUInt32LE(0);
    if (frames.length < 4 + length) break;
    const text = frames.subarray(4, 4 + length).toString('utf8');
    frames = frames.subarray(4 + length);
    const message = JSON.parse(text);
    if (message.type === 'hello') hello = message;
    // Kept only for the hello: anything else for an absent Ren is dropped, as Ren's host does.
    if (attached) socket.write(`${text}\n`);
  }
});
// Chrome closed the connection (Chromarc disconnected, or Chrome quit).
process.stdin.on('end', () => process.exit(0));

attach();
