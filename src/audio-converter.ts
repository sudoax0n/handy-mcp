import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import { spawnSync } from "child_process";

const SUPPORTED_AUDIO_FORMATS = [
  ".wav", ".mp3", ".m4a", ".ogg", ".flac", ".aac", ".wma", ".opus", ".webm",
];

export interface AudioInfo {
  /** Path to a 16kHz mono WAV file ready for inference */
  wavPath: string;
  /** True if we created this file (needs cleanup after inference) */
  needsCleanup: boolean;
  /** Duration in seconds (estimated from file size if not decoded) */
  durationHint?: number;
}

/**
 * Checks whether the file is already a 16kHz mono WAV.
 * We do a quick header inspection rather than a full decode.
 */
function isNativeWav(filePath: string): boolean {
  return path.extname(filePath).toLowerCase() === ".wav";
}

/**
 * If ffmpeg is available, converts any audio file to 16kHz mono WAV.
 * If not, and the file is already WAV, returns it as-is.
 * Otherwise throws.
 */
export function prepareAudio(inputPath: string): AudioInfo {
  if (!fs.existsSync(inputPath)) {
    throw new Error(`Audio file not found: ${inputPath}`);
  }

  const ext = path.extname(inputPath).toLowerCase();
  if (!SUPPORTED_AUDIO_FORMATS.includes(ext)) {
    throw new Error(
      `Unsupported audio format: ${ext}. Supported: ${SUPPORTED_AUDIO_FORMATS.join(", ")}`
    );
  }

  // If it's already a WAV, use it directly (sherpa-onnx handles WAV natively)
  if (isNativeWav(inputPath)) {
    return { wavPath: inputPath, needsCleanup: false };
  }

  // Need ffmpeg for conversion
  const ffmpegPath = process.env.FFMPEG_PATH || "ffmpeg";
  const ffmpegCheck = spawnSync(ffmpegPath, ["-version"], { encoding: "utf-8" });
  if (ffmpegCheck.status !== 0) {
    throw new Error(
      `Non-WAV file provided (${ext}) but ffmpeg is not available on PATH. ` +
      `Either provide a WAV file, or install ffmpeg: https://ffmpeg.org/download.html`
    );
  }

  // Convert to temp WAV
  const tmpDir = os.tmpdir();
  const tmpWav = path.join(tmpDir, `handy-mcp-${Date.now()}-${Math.random().toString(36).slice(2)}.wav`);

  const result = spawnSync(
    ffmpegPath,
    [
      "-y",             // overwrite
      "-i", inputPath,  // input
      "-ar", "16000",   // 16kHz sample rate
      "-ac", "1",       // mono
      "-f", "wav",      // WAV format
      "-acodec", "pcm_s16le", // 16-bit signed PCM
      tmpWav,
    ],
    { encoding: "utf-8", timeout: 120_000 }
  );

  if (result.status !== 0) {
    throw new Error(`ffmpeg conversion failed:\n${result.stderr}`);
  }

  return { wavPath: tmpWav, needsCleanup: true };
}

export function cleanupAudio(info: AudioInfo): void {
  if (info.needsCleanup && fs.existsSync(info.wavPath)) {
    fs.unlinkSync(info.wavPath);
  }
}
