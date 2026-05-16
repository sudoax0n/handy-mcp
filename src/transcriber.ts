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

  if (!encoderFile || !decoderFile || !vocabFile) {
    throw new Error(`Parakeet model files incomplete in ${modelDir}`);
  }

  // BULLETPROOF CONFIG: Explicitly define all parameters to bypass metadata check
  const recognizerConfig = {
    featConfig: {
      sampleRate: 16000,
      featureDim: 80,
    },
    modelConfig: {
      tokens: path.join(modelDir, vocabFile),
      numThreads: 4,
      debug: false,
      provider: "cpu",
      modelType: "nemo_ctc", // Try forcing CTC if Transducer fails
      nemoCtc: {
        model: path.join(modelDir, encoderFile),
      }
    },
    decodingMethod: "greedy_search",
  };

  try {
    const recognizer = new sherpa.OfflineRecognizer(recognizerConfig);
    const wave = sherpa.readWave(wavPath);
    const stream = recognizer.createStream();
    stream.acceptWaveform({ sampleRate: wave.sampleRate, samples: wave.samples });
    recognizer.decode(stream);
    const result = recognizer.getResult(stream);
    return result.text.trim();
  } catch (err) {
    // If CTC fails, try Transducer
    recognizerConfig.modelConfig.modelType = "transducer";
    // @ts-ignore
    recognizerConfig.modelConfig.transducer = {
      encoder: path.join(modelDir, encoderFile),
      decoder: path.join(modelDir, decoderFile),
      joiner: path.join(modelDir, decoderFile),
    };
    const recognizer = new sherpa.OfflineRecognizer(recognizerConfig);
    const wave = sherpa.readWave(wavPath);
    const stream = recognizer.createStream();
    stream.acceptWaveform({ sampleRate: wave.sampleRate, samples: wave.samples });
    recognizer.decode(stream);
    const result = recognizer.getResult(stream);
    return result.text.trim();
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
    const sherpa = await import("sherpa-onnx-node");
    const text = await transcribeParakeet(sherpa, model, audioInfo.wavPath);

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
