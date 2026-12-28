// Runs hooks.wasm next to the gateway, so that a long text never stops it from answering others. The module has no
// imports: it can't read files, open connections or see the environment. All it knows is what comes in as a message.
import { readFileSync } from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';

const module = new WebAssembly.Module(readFileSync(workerData.file));
/** A module never gives memory back, so after a very long text the next one starts anew. */
const MOST_MEMORY = 64 * 1_048_576;
let hooks;
/** What is wrong with the list of names. */
let wrong = '';

function run(name, input) {
  const bytes = Buffer.from(input);
  // Making room can move the memory, so it has to come first.
  const at = hooks.room(bytes.length);
  new Uint8Array(hooks.memory.buffer, at, bytes.length).set(bytes);
  const length = hooks[name]();
  return Buffer.from(hooks.memory.buffer, hooks.answer(), length).toString('utf8');
}

function start() {
  hooks = new WebAssembly.Instance(module, {}).exports;
  if (workerData.model !== undefined) {
    if (run('learn', readFileSync(workerData.model)) !== 'ready') throw new Error('the model is for another version');
    return;
  }
  // The list comes first and only once, because it makes the module forget all that it knew.
  wrong = run('list', workerData.names);
  run('know', workerData.variables);
}

/** After `until`, there is an empty answer for each text that is left. */
parentPort.on('message', ({ id, name, texts, until = Infinity }) => {
  try {
    if (hooks === undefined || hooks.memory.buffer.byteLength > MOST_MEMORY) start();
    parentPort.postMessage({ id, answers: name === 'check' ? [wrong] : texts.map(text => (Date.now() < until ? run(name, text) : '')) });
  } catch {
    // The memory is in no good state after this. What went wrong is in no message, because it could quote the text.
    hooks = undefined;
    parentPort.postMessage({ id, error: 'hooks_failed' });
  }
});
