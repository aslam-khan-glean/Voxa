// Copies raw microphone samples out of the audio thread in ~40 ms batches.
class VoxaPcm extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = 2048;
    this.buf = new Float32Array(this.size);
    this.fill = 0;
    this.port.onmessage = (event) => {
      if (event.data === "flush") {
        if (this.fill) this.port.postMessage(this.buf.slice(0, this.fill));
        this.fill = 0;
        this.port.postMessage("flushed");
      }
    };
  }

  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (channel) {
      let i = 0;
      while (i < channel.length) {
        const n = Math.min(channel.length - i, this.size - this.fill);
        this.buf.set(channel.subarray(i, i + n), this.fill);
        this.fill += n;
        i += n;
        if (this.fill === this.size) {
          this.port.postMessage(this.buf);
          this.buf = new Float32Array(this.size);
          this.fill = 0;
        }
      }
    }
    return true;
  }
}

registerProcessor("voxa-pcm", VoxaPcm);
