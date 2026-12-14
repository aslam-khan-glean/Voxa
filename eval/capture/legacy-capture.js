// The capture path Voxa 1.0.1 shipped (renderer/overlay.js before the upgrade), kept
// verbatim in behaviour so the harness can measure old against new on the same audio.
window.LegacyCapture = (() => {
  let stream = null;
  let recorder = null;
  let chunks = [];

  function downsample(input, fromRate, toRate) {
    if (fromRate === toRate) return input;
    const ratio = fromRate / toRate;
    const length = Math.round(input.length / ratio);
    const output = new Float32Array(length);
    for (let i = 0; i < length; i += 1) {
      const start = Math.round(i * ratio);
      const end = Math.max(start + 1, Math.round((i + 1) * ratio));
      let sum = 0;
      let count = 0;
      for (let j = start; j < end && j < input.length; j += 1) {
        sum += input[j];
        count += 1;
      }
      output[i] = count ? sum / count : 0;
    }
    return output;
  }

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

  async function start() {
    chunks = [];
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    recorder = new MediaRecorder(stream);
    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size) chunks.push(event.data);
    };
    recorder.start(80);
  }

  async function stop() {
    if (!recorder) return null;
    await new Promise((resolve) => {
      if (recorder.state === "inactive") return resolve();
      recorder.onstop = resolve;
      recorder.stop();
    });
    stream.getTracks().forEach((track) => track.stop());
    const blob = new Blob(chunks, { type: chunks[0]?.type || "audio/webm" });
    recorder = null;
    if (blob.size < 200) return null;
    const ctx = new AudioContext();
    const audioBuf = await ctx.decodeAudioData(await blob.arrayBuffer());
    await ctx.close();
    return encodeWav(downsample(audioBuf.getChannelData(0), audioBuf.sampleRate, 16000), 16000);
  }

  return { start, stop };
})();
