import * as fs from "fs";
import * as path from "path";
import { getConfig } from "./config.js";

export interface ModelInfo {
  id: string;
  name: string;
  type: "parakeet" | "whisper" | "unknown";
  dirPath: string;
  files: string[];
}

const MODEL_DISPLAY_NAMES: Record<string, string> = {
  "parakeet-tdt-0.6b-v3-int8": "Parakeet TDT 0.6B v3 (INT8, fast)",
  "ggml-base.bin": "Whisper Base (Standard)",
  "ggml-small.bin": "Whisper Small (Standard)",
  "ggml-medium.bin": "Whisper Medium (Standard)",
  "ggml-large-v3.bin": "Whisper Large v3 (Standard)",
};

function detectModelType(itemPath: string): "parakeet" | "whisper" | "unknown" {
  if (fs.statSync(itemPath).isDirectory()) {
    const configPath = path.join(itemPath, "config.json");
    if (fs.existsSync(configPath)) {
      try {
        const cfg = JSON.parse(fs.readFileSync(configPath, "utf-8"));
        if (cfg.model_type?.includes("conformer") || cfg.model_type?.includes("nemo")) {
          return "parakeet";
        }
      } catch {}
    }
    const files = fs.readdirSync(itemPath);
    if (files.some(f => f.endsWith(".bin"))) return "whisper";
    if (files.some(f => f.includes("encoder") && f.endsWith(".onnx"))) return "parakeet";
  } else {
    if (itemPath.endsWith(".bin")) return "whisper";
  }
  return "unknown";
}

export function listModels(): ModelInfo[] {
  const config = getConfig();
  const modelsDir = config.modelsDir;

  if (!fs.existsSync(modelsDir)) return [];

  const items = fs.readdirSync(modelsDir);
  const models: ModelInfo[] = [];

  for (const name of items) {
    const fullPath = path.join(modelsDir, name);
    const type = detectModelType(fullPath);
    if (type === "unknown") continue;

    if (fs.statSync(fullPath).isDirectory()) {
      models.push({
        id: name,
        name: MODEL_DISPLAY_NAMES[name] || name,
        type,
        dirPath: fullPath,
        files: fs.readdirSync(fullPath).filter(f => !f.startsWith("._")),
      });
    } else {
      models.push({
        id: name,
        name: MODEL_DISPLAY_NAMES[name] || name,
        type,
        dirPath: modelsDir,
        files: [name],
      });
    }
  }

  return models;
}

export function getModel(modelId: string): ModelInfo | undefined {
  return listModels().find((m) => m.id === modelId);
}

export function getDefaultModel(): ModelInfo | undefined {
  const models = listModels();
  if (models.length === 0) return undefined;
  // Prefer whisper base if available for standard transcription
  const whisperBase = models.find(m => m.id === "ggml-base.bin");
  if (whisperBase) return whisperBase;
  return models[0];
}
