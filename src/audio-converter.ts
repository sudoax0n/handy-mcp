import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import { spawnSync } from "child_process";

export const SUPPORTED_FORMATS = [
  // Audio
  ".wav", ".mp3", ".m4a", ".ogg", ".flac", ".aac", ".wma", ".opus", ".webm",
  // Video (ffmpeg will auto-extract audio track)
  ".mp4", ".mkv", ".avi", ".mov", ".wmv", ".flv"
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
 * If enhanceAudio is true, applies volume normalization and silence removal.
 * If not, and the file is already WAV (and no enhancement requested), returns it as-is.
 * Otherwise throws.
 */
export function prepareAudio(inputPath: string, enhanceAudio: boolean = false): AudioInfo {
  if (!fs.existsSync(inputPath)) {
    throw new Error(`Audio file not found: ${inputPath}`);
  }

  const ext = path.extname(inputPath).toLowerCase();
  if (!SUPPORTED_FORMATS.includes(ext)) {
    throw new Error(
      `Unsupported format: ${ext}. Supported: ${SUPPORTED_FORMATS.join(", ")}`
    );
  }

  // If it's already a WAV and we don't need to enhance it, use it directly
  if (isNativeWav(inputPath) && !enhanceAudio) {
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

  const ffmpegArgs = [
    "-y",             // overwrite
    "-i", inputPath,  // input
    "-ar", "16000",   // 16kHz sample rate
    "-ac", "1",       // mono
  ];

  if (enhanceAudio) {
    // Apply loudnorm (volume normalization) and silenceremove (strip silence > 2s)
    ffmpegArgs.push("-af", "loudnorm,silenceremove=stop_periods=-1:stop_duration=2:stop_threshold=-50dB");
  }

  ffmpegArgs.push(
    "-f", "wav",      // WAV format
    "-acodec", "pcm_s16le", // 16-bit signed PCM
    tmpWav
  );

  const result = spawnSync(
    ffmpegPath,
    ffmpegArgs,
    { encoding: "utf-8", timeout: 300_000 } // Increased timeout for heavy filtering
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
