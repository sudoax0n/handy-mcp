import * as ort from "onnxruntime-node";
import * as path from "path";
import * as fs from "fs";
import { ModelInfo } from "./model-manager.js";

/**
 * Read a WAV file and return Float32 samples normalized to [-1, 1].
 * Supports 16-bit PCM mono/stereo WAV files.
 */
function readWavSamples(wavPath: string): { samples: Float32Array; sampleRate: number } {
  const buffer = fs.readFileSync(wavPath);
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);

  // Parse WAV header
  const riff = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
  if (riff !== "RIFF") throw new Error("Not a valid WAV file");

  const numChannels = view.getUint16(22, true);
  const sampleRate = view.getUint32(24, true);
  const bitsPerSample = view.getUint16(34, true);

  // Find the 'data' chunk
  let offset = 36;
  while (offset < buffer.length - 8) {
    const chunkId = String.fromCharCode(
      view.getUint8(offset), view.getUint8(offset + 1),
      view.getUint8(offset + 2), view.getUint8(offset + 3)
    );
    const chunkSize = view.getUint32(offset + 4, true);
    if (chunkId === "data") {
      offset += 8;
      const numSamples = chunkSize / (bitsPerSample / 8);
      const monoSamples = Math.floor(numSamples / numChannels);
      const samples = new Float32Array(monoSamples);

      for (let i = 0; i < monoSamples; i++) {
        // Read first channel only
        const byteOffset = offset + i * numChannels * (bitsPerSample / 8);
        if (bitsPerSample === 16) {
          samples[i] = view.getInt16(byteOffset, true) / 32768.0;
        } else if (bitsPerSample === 32) {
          samples[i] = view.getFloat32(byteOffset, true);
        }
      }

      return { samples, sampleRate };
    }
    offset += 8 + chunkSize;
  }

  throw new Error("Could not find data chunk in WAV file");
}

/**
 * Simple linear resampler from any sample rate to 16000 Hz.
 */
function resampleTo16k(samples: Float32Array, fromRate: number): Float32Array {
  if (fromRate === 16000) return samples;
  const ratio = fromRate / 16000;
  const newLength = Math.floor(samples.length / ratio);
  const resampled = new Float32Array(newLength);
  for (let i = 0; i < newLength; i++) {
    const srcIdx = i * ratio;
    const lo = Math.floor(srcIdx);
    const hi = Math.min(lo + 1, samples.length - 1);
    const frac = srcIdx - lo;
    resampled[i] = samples[lo] * (1 - frac) + samples[hi] * frac;
  }
  return resampled;
}

/**
 * Load vocab.txt and return an array of tokens indexed by ID.
 */
function loadVocab(vocabPath: string): string[] {
  const content = fs.readFileSync(vocabPath, "utf-8");
  const lines = content.split("\n").map((l) => l.trim());
  // Each line is: "token index" or just "token"
  return lines.map((line) => {
    const parts = line.split(/\s+/);
    return parts[0] || "";
  });
}

/**
 * CTC greedy decode: argmax at each time step, collapse repeats, remove blanks.
 */
function ctcGreedyDecode(logits: Float32Array, timeSteps: number, vocabSize: number, vocab: string[], blankId: number): string {
  const tokens: number[] = [];
  let prevToken = -1;

  for (let t = 0; t < timeSteps; t++) {
    // Find argmax for this time step
    let maxVal = -Infinity;
    let maxIdx = 0;
    for (let v = 0; v < vocabSize; v++) {
      const val = logits[t * vocabSize + v];
      if (val > maxVal) {
        maxVal = val;
        maxIdx = v;
      }
    }

    // CTC collapse: skip blanks and repeated tokens
    if (maxIdx !== blankId && maxIdx !== prevToken) {
      tokens.push(maxIdx);
    }
    prevToken = maxIdx;
  }

  // Map token IDs to text
  return tokens.map((id) => vocab[id] || "").join("").replace(/▁/g, " ").trim();
}

/**
 * Transcribe audio using onnxruntime-node directly.
 * Pipeline: WAV -> nemo128 (feature extractor) -> encoder -> decoder_joint -> CTC greedy decode
 */
export async function directTranscribe(
  wavPath: string,
  model: ModelInfo
): Promise<string> {
  const modelDir = model.dirPath;

  // 1. Find the required files
  const featureExtractorPath = path.join(modelDir, "nemo128.onnx");
  const encoderPath = path.join(modelDir, "encoder-model.int8.onnx");
  const decoderPath = path.join(modelDir, "decoder_joint-model.int8.onnx");
  const vocabPath = path.join(modelDir, "vocab.txt");

  if (!fs.existsSync(featureExtractorPath)) {
    throw new Error(`Feature extractor not found: ${featureExtractorPath}`);
  }
  if (!fs.existsSync(encoderPath)) {
    throw new Error(`Encoder not found: ${encoderPath}`);
  }
  if (!fs.existsSync(decoderPath)) {
    throw new Error(`Decoder not found: ${decoderPath}`);
  }

  // 2. Read and resample audio to 16kHz
  console.log("  Reading WAV file...");
  const { samples, sampleRate } = readWavSamples(wavPath);
  const audio16k = resampleTo16k(samples, sampleRate);

  // 3. Run the feature extractor (nemo128.onnx)
  console.log("  Extracting mel features...");
  const feSession = await ort.InferenceSession.create(featureExtractorPath);
  const waveformTensor = new ort.Tensor("float32", audio16k, [1, audio16k.length]);
  const waveformLensTensor = new ort.Tensor("int64", BigInt64Array.from([BigInt(audio16k.length)]), [1]);

  const feResults = await feSession.run({
    waveforms: waveformTensor,
    waveforms_lens: waveformLensTensor,
  });

  const features = feResults["features"];
  const featuresLens = feResults["features_lens"];

  // 4. Run the encoder (encoder-model.int8.onnx)
  console.log("  Running encoder...");
  const encSession = await ort.InferenceSession.create(encoderPath);
  const encResults = await encSession.run({
    audio_signal: features,
    length: featuresLens,
  });

  const encoderOutputs = encResults["outputs"]; // [1, 1024, T]

  // 5. Run the decoder_joint to get logits
  console.log("  Running decoder...");
  const decSession = await ort.InferenceSession.create(decoderPath);

  const contextSize = 2; 
  const predHidden = 640; 
  const blankId = 8192; 

  // Start with blank tokens as initial context
  const targets = new Int32Array(contextSize).fill(blankId);
  const targetsTensor = new ort.Tensor("int32", targets, [1, contextSize]);
  const targetLengthTensor = new ort.Tensor("int32", Int32Array.from([contextSize]), [1]);

  // Zero-initialized LSTM states
  const states1 = new Float32Array(2 * 1 * predHidden).fill(0);
  const states2 = new Float32Array(2 * 1 * predHidden).fill(0);
  const states1Tensor = new ort.Tensor("float32", states1, [2, 1, predHidden]);
  const states2Tensor = new ort.Tensor("float32", states2, [2, 1, predHidden]);

  const decResults = await decSession.run({
    encoder_outputs: encoderOutputs,
    targets: targetsTensor,
    target_length: targetLengthTensor,
    input_states_1: states1Tensor,
    input_states_2: states2Tensor,
  });

  // 6. CTC Greedy Decode on the joint output
  const outputTensor = decResults["outputs"];
  const outputData = outputTensor.data as Float32Array;
  const outputDims = outputTensor.dims; // [1, T, 1, 8193]
  const timeSteps = Number(outputDims[1]);
  const vocabSizeFull = Number(outputDims[3]); 

  console.log(`  Decoding ${timeSteps} time steps (vocab size: ${vocabSizeFull})...`);

  // Load vocab
  const vocab = loadVocab(vocabPath);

  // Reshape: flatten to [T, 8193]
  const flatLogits = new Float32Array(timeSteps * vocabSizeFull);
  for (let i = 0; i < flatLogits.length; i++) {
    flatLogits[i] = outputData[i];
  }

  const text = ctcGreedyDecode(flatLogits, timeSteps, vocabSizeFull, vocab, blankId);
  console.log("  ✅ Transcription complete!");

  return text;
}
