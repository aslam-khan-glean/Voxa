// Microphone capture shared by the overlay and the evaluation harness.
//
// Audio is kept as raw PCM from the moment the microphone opens (which can be during the
// push-to-talk hold, before "listening"), and recording continues for a short tail after
// release so the last word is not cut off. The take is resampled to 16 kHz mono 16-bit WAV.
(function (global) {
  const TARGET_RATE = 16000;
  const DEFAULT_TAIL_MS = 350;
  // Chromium voice processing stays on: in the acoustic eval (eval/capture) it matched raw
  // capture on clean speech and had fewer errors with background noise.
  const DEFAULT_PROCESSING = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };

  function encodeWav(float32, sampleRate) {
    const buffer = new ArrayBuffer(44 + float32.length * 2);
    const view = new DataView(buffer);
    const write = (offset, string) => {
      for (let i = 0; i < string.length; i += 1) view.setUint8(offset + i, string.charCodeAt(i));
    };
    write(0, "RIFF");
    view.setUint32(4, 36 + float32.length * 2, true);
    write(8, "WAVE");
    write(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    write(36, "data");
    view.setUint32(40, float32.length * 2, true);
    let offset = 44;
    for (let i = 0; i < float32.length; i += 1, offset += 2) {
      const s = Math.max(-1, Math.min(1, float32[i]));
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
    return buffer;
  }

  async function resample(samples, fromRate) {
    if (fromRate === TARGET_RATE || !samples.length) return samples;
    const length = Math.max(1, Math.round((samples.length * TARGET_RATE) / fromRate));
    const offline = new OfflineAudioContext(1, length, TARGET_RATE);
    const buffer = offline.createBuffer(1, samples.length, fromRate);
    buffer.copyToChannel(samples, 0);
    const source = offline.createBufferSource();
    source.buffer = buffer;
    source.connect(offline.destination);
    source.start();
    const rendered = await offline.startRendering();
    return rendered.getChannelData(0).slice();
  }

  // One audio context is reused for every take (it holds no microphone and is suspended
  // between takes), which keeps ~45 ms of setup off the start of each recording.
  let shared = null;
  function sharedContext(workletUrl) {
    if (!shared || shared.context.state === "closed") {
      const context = new AudioContext({ latencyHint: "interactive" });
      const worklet = context.audioWorklet
        ? context.audioWorklet.addModule(workletUrl).then(() => true, () => false)
        : Promise.resolve(false);
      shared = { context, worklet };
      context.suspend().catch(() => {});
    }
    return shared;
  }

  function concat(chunks, total) {
    const out = new Float32Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    return out;
  }

  class VoxaCapture {
    constructor({ onLevel, processing, workletUrl } = {}) {
      this.onLevel = onLevel || (() => {});
      this.processing = { ...DEFAULT_PROCESSING, ...(processing || {}) };
      this.workletUrl = workletUrl || "pcm-worklet.js";
      this.reset();
    }

    reset() {
      this.stream = null;
      this.context = null;
      this.node = null;
      this.chunks = [];
      this.total = 0;
      this.sampleRate = 0;
      this.openedAt = 0;
      this.startSample = 0;
      this.startedAt = 0;
      this.opening = null;
      this.flushWaiter = null;
      this.closed = false;
    }

    get isOpen() {
      return Boolean(this.opening || this.stream);
    }

    open(deviceId) {
      if (this.opening) return this.opening;
      this.closed = false;
      this.opening = this.openNow(deviceId).catch((error) => {
        this.release();
        throw error;
      });
      return this.opening;
    }

    async openNow(deviceId) {
      const requestedAt = performance.now();
      const audio = { channelCount: 1, ...this.processing };
      if (deviceId) audio.deviceId = { exact: deviceId };
      const { context, worklet } = sharedContext(this.workletUrl);
      const running = context.resume().catch(() => {});
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio });
      } catch (error) {
        // A saved microphone that is no longer connected falls back to the system default.
        if (!deviceId || !/notfound|overconstrained/i.test(`${error.name} ${error.message}`)) throw error;
        delete audio.deviceId;
        stream = await navigator.mediaDevices.getUserMedia({ audio });
      }
      if (this.closed) {
        stream.getTracks().forEach((track) => track.stop());
        throw new Error("capture closed");
      }
      this.stream = stream;
      this.context = context;
      this.sampleRate = context.sampleRate;
      const source = context.createMediaStreamSource(stream);
      this.source = source;
      const onChunk = (chunk) => {
        if (this.closed) return;
        this.chunks.push(chunk);
        this.total += chunk.length;
        let sum = 0;
        for (let i = 0; i < chunk.length; i += 1) sum += chunk[i] * chunk[i];
        this.onLevel(Math.sqrt(sum / chunk.length));
      };
      if (await worklet) {
        const node = new AudioWorkletNode(context, "voxa-pcm", { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1 });
        node.port.onmessage = (event) => {
          if (event.data === "flushed") {
            if (this.flushWaiter) this.flushWaiter();
            return;
          }
          onChunk(event.data);
        };
        this.node = node;
      } else {
        const node = context.createScriptProcessor(2048, 1, 1);
        node.onaudioprocess = (event) => onChunk(event.inputBuffer.getChannelData(0).slice());
        this.node = node;
      }
      const mute = context.createGain();
      mute.gain.value = 0;
      this.mute = mute;
      source.connect(this.node);
      this.node.connect(mute);
      mute.connect(context.destination);
      await running;
      this.openedAt = performance.now();
      return { openMs: Math.round(this.openedAt - requestedAt), sampleRate: this.sampleRate };
    }

    // Marks the moment push-to-talk became "listening"; audio captured before it is pre-roll.
    markStart() {
      this.startedAt = performance.now();
      this.startSample = this.total;
    }

    async flush() {
      if (!this.node || !this.node.port) return;
      await Promise.race([
        new Promise((resolve) => {
          this.flushWaiter = resolve;
          this.node.port.postMessage("flush");
        }),
        new Promise((resolve) => setTimeout(resolve, 250)),
      ]);
      this.flushWaiter = null;
    }

    release() {
      this.closed = true;
      if (this.stream) this.stream.getTracks().forEach((track) => track.stop());
      for (const node of [this.source, this.node, this.mute]) {
        if (!node) continue;
        try {
          node.disconnect();
        } catch {
          /* already disconnected */
        }
      }
      if (this.node && this.node.port) this.node.port.onmessage = null;
      if (this.context && this.context.state === "running") this.context.suspend().catch(() => {});
      this.stream = null;
      this.context = null;
      this.source = null;
      this.node = null;
      this.mute = null;
    }

    abort() {
      this.release();
      this.reset();
      this.closed = true;
    }

    // Keeps recording for the tail, drains the audio thread, then returns the whole take.
    async finish({ tailMs = DEFAULT_TAIL_MS } = {}) {
      const releasedAt = performance.now();
      if (this.opening) await this.opening.catch(() => {});
      if (!this.stream) {
        this.abort();
        return null;
      }
      if (tailMs > 0) await new Promise((resolve) => setTimeout(resolve, tailMs));
      await this.flush();
      const rate = this.sampleRate;
      const preRollSamples = this.startedAt ? this.startSample : 0;
      const raw = concat(this.chunks, this.total);
      const total = this.total;
      this.release();
      this.chunks = [];
      let peak = 0;
      let sum = 0;
      let clipped = 0;
      for (let i = 0; i < raw.length; i += 1) {
        const a = Math.abs(raw[i]);
        if (a > peak) peak = a;
        if (a >= 0.999) clipped += 1;
        sum += raw[i] * raw[i];
      }
      const pcm = await resample(raw, rate);
      const stats = {
        inputRate: rate,
        totalMs: Math.round((total / rate) * 1000),
        preRollMs: Math.round((preRollSamples / rate) * 1000),
        tailMs,
        heldMs: this.startedAt ? Math.round(releasedAt - this.startedAt) : Math.round(releasedAt - this.openedAt),
        peakDb: peak ? Math.round(20 * Math.log10(peak)) : -120,
        rmsDb: raw.length && sum ? Math.round(10 * Math.log10(sum / raw.length)) : -120,
        clippedSamples: clipped,
        processing: this.processing,
      };
      this.reset();
      this.closed = true;
      return { wav: encodeWav(pcm, TARGET_RATE), stats };
    }
  }

  VoxaCapture.warm = (workletUrl = "pcm-worklet.js") => {
    sharedContext(workletUrl);
  };

  global.VoxaCapture = VoxaCapture;
  global.VoxaCaptureDefaults = { TARGET_RATE, DEFAULT_TAIL_MS, DEFAULT_PROCESSING };
})(typeof window !== "undefined" ? window : globalThis);
