/* Web Worker: runs the Monte Carlo off the main thread and keeps the samples for draft evaluation. */
importScripts('sim-core.js');

let cache = {};
let last = null; // the result that goes with `cache`

self.onmessage = (e) => {
  const msg = e.data || {};
  try {
    if (msg.type === 'run') {
      const t0 = Date.now();
      const { result, cache: c } = self.SimCore.runAll(msg.state, msg.N);
      cache = c;
      last = result;
      result.ms = Date.now() - t0;
      self.postMessage({ type: 'result', id: msg.id, result });
    } else if (msg.type === 'rescore') { // only the entries changed: score them on the samples kept from the last run
      if (!last) { self.postMessage({ type: 'error', id: msg.id, error: 'no run to rescore' }); return; }
      const t0 = Date.now();
      const result = self.SimCore.rescoreEntries(msg.state, cache, last);
      last = result;
      result.ms = Date.now() - t0;
      self.postMessage({ type: 'result', id: msg.id, result });
    } else if (msg.type === 'eval') {
      const C = cache[msg.stage];
      let r = null;
      if (C) r = C.S ? self.SimCore.evalSwiss(C, msg.picks) : self.SimCore.evalPO(C, msg.picks);
      self.postMessage({ type: 'eval', id: msg.id, r });
    } else if (msg.type === 'history') { // pass chance after each result of one stage (its own runs; keeps `cache`)
      self.postMessage({ type: 'history', id: msg.id, h: self.SimCore.stageHistory(msg.state, msg.stage, msg.N, msg.hist) });
    } else if (msg.type === 'suggest') {
      const C = cache[msg.stage];
      let picks = null;
      if (C) picks = C.S ? self.SimCore.suggestSwiss(C) : self.SimCore.suggestPO(C, msg.k);
      self.postMessage({ type: 'suggest', id: msg.id, picks });
    }
  } catch (err) {
    self.postMessage({ type: 'error', id: msg.id, error: String((err && err.stack) || err) });
  }
};
