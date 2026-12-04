class RecorderProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (input && input[0]) {
      // Copy buffer to avoid transferring the same underlying memory.
      const channelData = new Float32Array(input[0].length);
      channelData.set(input[0]);
      this.port.postMessage({ type: "audio", buffer: channelData });
    }
    return true;
  }
}

registerProcessor("recorder-processor", RecorderProcessor);
