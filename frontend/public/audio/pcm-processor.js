const TARGET_SAMPLE_RATE = 16000;
const CHUNK_SAMPLES = 1600; // 100 ms of 16 kHz mono audio = 3,200 bytes PCM

/**
 * AudioWorkletProcessor that:
 * 1. Downmixes incoming microphone audio to mono.
 * 2. Resamples from the AudioContext's native sampleRate to 16,000 Hz using
 *    linear interpolation with phase continuity across render quanta.
 * 3. Encodes samples as signed 16-bit little-endian PCM and transfers chunks
 *    to the main thread for WebSocket streaming to Amazon Transcribe.
 */
class PcmResamplerProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / TARGET_SAMPLE_RATE;
    this.sourceOffset = 0;
    this.prevSample = 0;
    this.outputBuffer = new Float32Array(CHUNK_SAMPLES);
    this.outputOffset = 0;

    this.port.onmessage = (event) => {
      if (event.data === 'flush') {
        this.flushRemaining();
      }
    };
  }

  emitPcmChunk(sampleCount) {
    if (sampleCount <= 0) return;

    const pcmBuffer = new ArrayBuffer(sampleCount * 2);
    const view = new DataView(pcmBuffer);

    for (let i = 0; i < sampleCount; i += 1) {
      const clamped = Math.max(-1, Math.min(1, this.outputBuffer[i]));
      const int16 =
        clamped < 0
          ? Math.round(clamped * 0x8000)
          : Math.round(clamped * 0x7fff);
      view.setInt16(i * 2, int16, true); // Signed 16-bit little-endian
    }

    this.port.postMessage(pcmBuffer, [pcmBuffer]);
  }

  flushRemaining() {
    if (this.outputOffset > 0) {
      this.emitPcmChunk(this.outputOffset);
      this.outputOffset = 0;
    }
  }

  process(inputs) {
    const inputChannels = inputs[0];
    if (!inputChannels || inputChannels.length === 0) {
      return true;
    }

    const firstChannel = inputChannels[0];
    if (!firstChannel || firstChannel.length === 0) {
      return true;
    }

    const frameCount = firstChannel.length;
    const channelCount = inputChannels.length;

    // 1. Downmix to mono
    let mono;
    if (channelCount === 1) {
      mono = firstChannel;
    } else {
      mono = new Float32Array(frameCount);
      for (let i = 0; i < frameCount; i += 1) {
        let sum = 0;
        for (let ch = 0; ch < channelCount; ch += 1) {
          sum += inputChannels[ch][i] || 0;
        }
        mono[i] = sum / channelCount;
      }
    }

    // 2. Resample to 16,000 Hz with linear interpolation
    if (sampleRate === TARGET_SAMPLE_RATE) {
      for (let i = 0; i < frameCount; i += 1) {
        this.outputBuffer[this.outputOffset] = mono[i];
        this.outputOffset += 1;
        if (this.outputOffset >= CHUNK_SAMPLES) {
          this.emitPcmChunk(CHUNK_SAMPLES);
          this.outputOffset = 0;
        }
      }
    } else {
      while (true) {
        const index0 = Math.floor(this.sourceOffset);
        const index1 = index0 + 1;
        if (index1 >= frameCount) {
          break;
        }

        const frac = this.sourceOffset - index0;
        const s0 = index0 < 0 ? this.prevSample : mono[index0];
        const s1 = mono[index1];
        const interpolated = s0 + (s1 - s0) * frac;

        this.outputBuffer[this.outputOffset] = interpolated;
        this.outputOffset += 1;

        if (this.outputOffset >= CHUNK_SAMPLES) {
          this.emitPcmChunk(CHUNK_SAMPLES);
          this.outputOffset = 0;
        }

        this.sourceOffset += this.ratio;
      }

      this.prevSample = mono[frameCount - 1];
      this.sourceOffset -= frameCount;
    }

    return true;
  }
}

registerProcessor('pcm-resampler-processor', PcmResamplerProcessor);
