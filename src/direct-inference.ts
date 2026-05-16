import * as ort from "onnxruntime-node";
import * as path from "path";
import * as fs from "fs";
import { ModelInfo } from "./model-manager.js";

/**
 * Read a WAV file and return Float32 samples normalized to [-1, 1].
 */
function readWavSamples(wavPath: string): { samples: Float32Array; sampleRate: number } {
  const buffer = fs.readFileSync(wavPath);
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);

  const riff = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
  if (riff !== "RIFF") throw new Error("Not a valid WAV file");

  const numChannels = view.getUint16(22, true);
  const sampleRate = view.getUint32(24, true);
  const bitsPerSample = view.getUint16(34, true);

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

function loadVocab(vocabPath: string): string[] {
  const content = fs.readFileSync(vocabPath, "utf-8");
  const lines = content.split("\n").map((l) => l.trim());
  return lines.map((line) => {
    const parts = line.split(/\s+/);
    return parts[0] || "";
  });
}

/**
 * Transcribe audio using onnxruntime-node directly with Transducer Greedy Search.
 */
export async function directTranscribe(
  wavPath: string,
  model: ModelInfo
): Promise<string> {
  const modelDir = model.dirPath;

  const featureExtractorPath = path.join(modelDir, "nemo128.onnx");
  const encoderPath = path.join(modelDir, "encoder-model.int8.onnx");
  const decoderPath = path.join(modelDir, "decoder_joint-model.int8.onnx");
  const vocabPath = path.join(modelDir, "vocab.txt");

  const vocab = loadVocab(vocabPath);
  const blankId = 8192; // <blk>

  console.log("  Reading WAV file...");
  const { samples, sampleRate } = readWavSamples(wavPath);
  const audio16k = resampleTo16k(samples, sampleRate);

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

  console.log("  Running encoder...");
  const encSession = await ort.InferenceSession.create(encoderPath);
  const encResults = await encSession.run({
    audio_signal: features,
    length: featuresLens,
  });

  const encoderOutputs = encResults["outputs"]; // [1, 1024, T]
  const encoderOutputsData = encoderOutputs.data as Float32Array;
  const T = Number(encoderOutputs.dims[2]);
  const D = Number(encoderOutputs.dims[1]);

  console.log(`  Running Transducer Greedy Search (${T} frames)...`);
  const decSession = await ort.InferenceSession.create(decoderPath);

  const contextSize = 2;
  const predHidden = 640;
  
  // Transcription results
  const resultTokens: number[] = [];
  
  // Initial context: all blanks
  let targets = new Int32Array(contextSize).fill(blankId);
  let states1 = new Float32Array(2 * 1 * predHidden).fill(0);
  let states2 = new Float32Array(2 * 1 * predHidden).fill(0);

  const U_max = 5; // Max tokens per frame to avoid infinite loops

  // Iterate over time frames
  const frameData = new Float32Array(D);
  const targetLengthTensor = new ort.Tensor("int32", Int32Array.from([contextSize]), [1]);

  for (let t = 0; t < T; t++) {
    // Extract encoder output for this frame: shape [1, 1024, 1]
    for (let d = 0; d < D; d++) {
        frameData[d] = encoderOutputsData[d * T + t];
    }
    const encoderFrame = new ort.Tensor("float32", frameData, [1, D, 1]);

    let u = 0;
    while (u < U_max) {
        const targetsTensor = new ort.Tensor("int32", targets, [1, contextSize]);
        const states1Tensor = new ort.Tensor("float32", states1, [2, 1, predHidden]);
        const states2Tensor = new ort.Tensor("float32", states2, [2, 1, predHidden]);

        const decResults = await decSession.run({
            encoder_outputs: encoderFrame,
            targets: targetsTensor,
            target_length: targetLengthTensor,
            input_states_1: states1Tensor,
            input_states_2: states2Tensor,
        });

        const outputs = decResults["outputs"];
        const outputData = outputs.data as Float32Array;
        const V = Number(outputs.dims[3]);
        
        // The joint output for T=1, U=contextSize might be at a specific index
        // If U=contextSize, the last prediction is at index (U-1) * V
        const lastUOffset = (outputs.dims[2] - 1) * V;

        let maxVal = -Infinity;
        let maxIdx = 0;
        for (let v = 0; v < V; v++) {
            const val = outputData[lastUOffset + v];
            if (val > maxVal) {
                maxVal = val;
                maxIdx = v;
            }
        }

        if (maxIdx === blankId) {
            // Predicted blank, move to next frame
            break;
        } else {
            // Predicted a token
            resultTokens.push(maxIdx);
            
            // Update context (targets)
            // Shift left and append new token
            for (let i = 0; i < contextSize - 1; i++) {
                targets[i] = targets[i + 1];
            }
            targets[contextSize - 1] = maxIdx;

            // Update states for the next iteration in the SAME frame
            states1 = decResults["output_states_1"].data as any;
            states2 = decResults["output_states_2"].data as any;

            u++;
        }
    }

    if (t % 100 === 0 && t > 0) {
        console.log(`    Processed ${t}/${T} frames...`);
    }
  }

  const text = resultTokens.map((id) => vocab[id] || "").join("").replace(/▁/g, " ").trim();
  console.log("  ✅ Transcription complete!");

  return text;
}
