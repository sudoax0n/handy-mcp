import * as path from "path";
import * as os from "os";
import * as fs from "fs";

export interface Config {
  modelsDir: string;
  defaultModel: string;
  supportedFormats: string[];
}

/**
 * Discovers Handy's model directory on the current platform.
 * Handy uses Tauri's app data dir with bundle ID com.pais.handy
 */
function findHandyModelsDir(): string {
  // Allow override via env var
  if (process.env.HANDY_MODELS_DIR) {
    return process.env.HANDY_MODELS_DIR;
  }

  const platform = os.platform();
  const home = os.homedir();

  let candidates: string[] = [];

  if (platform === "win32") {
    const appData = process.env.APPDATA || path.join(home, "AppData", "Roaming");
    const localAppData = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
    candidates = [
      path.join(appData, "com.pais.handy", "models"),
      path.join(localAppData, "com.pais.handy", "models"),
      path.join(process.cwd(), "models"), // Local project models
    ];
  } else if (platform === "darwin") {
    candidates = [
      path.join(home, "Library", "Application Support", "com.pais.handy", "models"),
    ];
  } else {
    // Linux
    const xdgData = process.env.XDG_DATA_HOME || path.join(home, ".local", "share");
    candidates = [
      path.join(xdgData, "com.pais.handy", "models"),
      path.join(home, ".local", "share", "com.pais.handy", "models"),
    ];
  }

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  // Fallback: return first candidate even if it doesn't exist yet
  return candidates[0];
}

export function getConfig(): Config {
  return {
    modelsDir: findHandyModelsDir(),
    defaultModel: process.env.HANDY_DEFAULT_MODEL || "parakeet-tdt-0.6b-v3-int8",
    supportedFormats: ["wav", "mp3", "m4a", "ogg", "flac", "aac", "wma", "opus"],
  };
}
