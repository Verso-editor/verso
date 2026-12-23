/* Runs beside the sound (an AudioWorklet): passes on what the microphone hears, in pieces of about a tenth of a second. */
class Ear extends AudioWorkletProcessor {
  constructor() { super(); this.piece = new Float32Array(Math.round(sampleRate / 10)); this.n = 0; }
  process([input]) {
    const ch = input[0];
    if (ch) for (let i = 0; i < ch.length; i++) {
      this.piece[this.n++] = ch[i];
      if (this.n === this.piece.length) { this.port.postMessage(this.piece, [this.piece.buffer]); this.piece = new Float32Array(this.n); this.n = 0; }
    }
    return true;
  }
}
registerProcessor('verso-ear', Ear);
