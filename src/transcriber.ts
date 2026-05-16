import * as path from "path";
import { ModelInfo } from "./model-manager.js";
import { prepareAudio, cleanupAudio } from "./audio-converter.js";

export interface TranscriptionResult {
  text: string;
  modelId: string;
  modelName: string;
  inputFile: string;
  processingMs: number;
}

async function transcribeParakeet(
  sherpa: any,
  model: ModelInfo,
  wavPath: string
): Promise<string> {
  const modelDir = model.dirPath;
  const files = model.files;
  const encoderFile = files.find((f) => f.includes("encoder") && f.endsWith(".onnx") && !f.startsWith("._"));
  const decoderFile = files.find((f) => f.includes("decoder") && f.endsWith(".onnx") && !f.startsWith("._"));
  const vocabFile   = files.find((f) => f === "vocab.txt");

  if (!encoderFile || !vocabFile) {
    throw new Error(`Parakeet model files incomplete in ${modelDir}`);
  }

  // Detect model type: if there's a decoder, it's likely a Transducer (TDT)
  const isTransducer = !!decoderFile;
  
  const recognizerConfig: any = {
    featConfig: {
      sampleRate: 16000,
      featureDim: 128,
    },
    modelConfig: {
      tokens: path.join(modelDir, vocabFile),
      numThreads: 4,
      debug: false,
      provider: "cpu",
    },
    decodingMethod: "greedy_search",
  };

  // OVERRIDE: We stitched the TDT model into a CTC model
  const mergedFile = files.find((f) => f === "merged_ctc.onnx");
  
  if (mergedFile) {
    recognizerConfig.modelConfig.modelType = "nemo_ctc";
    recognizerConfig.modelConfig.nemoCtc = {
      model: path.join(modelDir, mergedFile),
    };
  } else if (isTransducer) {
    recognizerConfig.modelConfig.modelType = "nemo_transducer";
    recognizerConfig.modelConfig.transducer = {
      encoder: path.join(modelDir, encoderFile),
      decoder: path.join(modelDir, decoderFile!),
      joiner: path.join(modelDir, decoderFile!), // Parakeet TDT often combines decoder and joiner
    };
  } else {
    recognizerConfig.modelConfig.modelType = "nemo_ctc";
    recognizerConfig.modelConfig.nemoCtc = {
      model: path.join(modelDir, encoderFile),
    };
  }

  try {
    console.log("Initializing OfflineRecognizer...");
    const recognizer = new sherpa.OfflineRecognizer(recognizerConfig);
    console.log("Reading wave file...");
    const wave = sherpa.readWave(wavPath);
    console.log("Creating stream...");
    const stream = recognizer.createStream();
    console.log("Accepting waveform...");
    stream.acceptWaveform({ sampleRate: wave.sampleRate, samples: wave.samples });
    console.log("Decoding...");
    recognizer.decode(stream);
    console.log("Getting result...");
    const result = recognizer.getResult(stream);
    console.log("Transcription successful!");
    return result.text.trim();
  } catch (err) {
    console.error("Transcription error:", err);
    throw err;
  }
}

export async function transcribeFile(
  inputPath: string,
  model: ModelInfo,
  enhanceAudio: boolean = false
): Promise<TranscriptionResult> {
  const audioInfo = prepareAudio(inputPath, enhanceAudio);
  const startMs = Date.now();

  try {
    let text = "";
    if (model.type === "parakeet") {
      console.log(`  Using Direct Inference for Parakeet model: ${model.name}`);
      const { directTranscribe } = await import("./direct-inference.js");
      text = await directTranscribe(audioInfo.wavPath, model);
    } else {
      console.log(`  Using Sherpa-ONNX for model: ${model.name}`);
      const sherpa = await import("sherpa-onnx-node");
      text = await transcribeParakeet(sherpa, model, audioInfo.wavPath);
    }

    return {
      text,
      modelId: model.id,
      modelName: model.name,
      inputFile: inputPath,
      processingMs: Date.now() - startMs,
    };
  } finally {
    cleanupAudio(audioInfo);
  }
}

