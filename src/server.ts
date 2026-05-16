import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import * as fs from "fs";
import * as path from "path";
import { listModels, getModel, getDefaultModel } from "./model-manager.js";
import { transcribeFile } from "./transcriber.js";
import { getConfig } from "./config.js";

const server = new McpServer({
  name: "handy-mcp",
  version: "1.0.0",
});

// ─── Tool: list_models ────────────────────────────────────────────────────────

server.tool(
  "list_models",
  "List all speech-to-text models available from your local Handy installation.",
  {},
  async () => {
    const config = getConfig();
    const models = listModels();

    if (models.length === 0) {
      return {
        content: [
          {
            type: "text",
            text: [
              `❌ No models found in: ${config.modelsDir}`,
              "",
              "Make sure Handy is installed and you have downloaded at least one model.",
              "Open Handy → Settings → Model to download a model.",
            ].join("\n"),
          },
        ],
      };
    }

    const lines = [
      `✅ Found ${models.length} model(s) in: ${config.modelsDir}`,
      "",
      ...models.map((m, i) => `${i + 1}. ${m.name}\n   ID: ${m.id}\n   Type: ${m.type}\n   Files: ${m.files.join(", ")}`),
    ];

    return { content: [{ type: "text", text: lines.join("\n") }] };
  }
);

// ─── Tool: transcribe_file ────────────────────────────────────────────────────

server.tool(
  "transcribe_file",
  "Transcribe a single audio file (WAV, MP3, M4A, etc.) to text using your locally installed Handy STT models. Returns the transcribed text.",
  {
    file_path: z.string().describe("Absolute path to the audio file to transcribe"),
    model_id: z.string().optional().describe("Model ID to use (from list_models). Defaults to your preferred model."),
    language: z.string().optional().describe("Language hint (e.g. 'en', 'es'). Not all models support this."),
  },
  async ({ file_path, model_id }) => {
    // Resolve model
    const model = model_id ? getModel(model_id) : getDefaultModel();
    if (!model) {
      const available = listModels().map((m) => m.id).join(", ");
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: available
              ? `❌ Model not found. Available models: ${available}`
              : `❌ No models found. Open Handy and download a model first.`,
          },
        ],
      };
    }

    if (!fs.existsSync(file_path)) {
      return {
        isError: true,
        content: [{ type: "text", text: `❌ File not found: ${file_path}` }],
      };
    }

    try {
      const result = await transcribeFile(file_path, model);
      const output = [
        `📄 File: ${path.basename(file_path)}`,
        `🤖 Model: ${result.modelName}`,
        `⏱️  Processing: ${(result.processingMs / 1000).toFixed(1)}s`,
        "",
        "─── Transcription ───",
        result.text || "(no speech detected)",
      ].join("\n");

      return { content: [{ type: "text", text: output }] };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        isError: true,
        content: [{ type: "text", text: `❌ Transcription failed: ${msg}` }],
      };
    }
  }
);

// ─── Tool: batch_transcribe ───────────────────────────────────────────────────

server.tool(
  "batch_transcribe",
  "Transcribe all audio files in a folder. Returns results for each file. Supports WAV, MP3, M4A, OGG, FLAC, and more.",
  {
    folder_path: z.string().describe("Absolute path to the folder containing audio files"),
    extensions: z
      .array(z.string())
      .optional()
      .describe("File extensions to include (e.g. ['wav', 'mp3']). Defaults to all supported formats."),
    model_id: z.string().optional().describe("Model ID to use (from list_models). Defaults to your preferred model."),
    save_results: z
      .boolean()
      .optional()
      .describe("If true, saves each transcription as a .txt file next to the audio file. Default: false."),
  },
  async ({ folder_path, extensions, model_id, save_results }) => {
    const model = model_id ? getModel(model_id) : getDefaultModel();
    if (!model) {
      return {
        isError: true,
        content: [{ type: "text", text: "❌ No models available. Open Handy and download a model first." }],
      };
    }

    if (!fs.existsSync(folder_path)) {
      return {
        isError: true,
        content: [{ type: "text", text: `❌ Folder not found: ${folder_path}` }],
      };
    }

    const allowedExts = extensions
      ? extensions.map((e) => (e.startsWith(".") ? e : `.${e}`).toLowerCase())
      : [".wav", ".mp3", ".m4a", ".ogg", ".flac", ".aac", ".wma", ".opus"];

    const files = fs
      .readdirSync(folder_path)
      .filter((f) => allowedExts.includes(path.extname(f).toLowerCase()))
      .sort();

    if (files.length === 0) {
      return {
        content: [
          {
            type: "text",
            text: `⚠️ No audio files found in: ${folder_path}\nLooking for: ${allowedExts.join(", ")}`,
          },
        ],
      };
    }

    const lines: string[] = [
      `🎙️ Batch transcription — ${files.length} file(s) found`,
      `🤖 Model: ${model.name}`,
      `📁 Folder: ${folder_path}`,
      "─".repeat(60),
    ];

    let successCount = 0;
    let failCount = 0;
    const totalStart = Date.now();

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const filePath = path.join(folder_path, file);
      const fileNum = `[${i + 1}/${files.length}]`;

      try {
        const result = await transcribeFile(filePath, model);
        successCount++;

        lines.push(`\n${fileNum} ✅ ${file} (${(result.processingMs / 1000).toFixed(1)}s)`);
        lines.push(result.text || "(no speech detected)");

        if (save_results && result.text) {
          const txtPath = filePath.replace(/\.[^.]+$/, ".txt");
          fs.writeFileSync(txtPath, result.text, "utf-8");
          lines.push(`   💾 Saved: ${path.basename(txtPath)}`);
        }
      } catch (err: unknown) {
        failCount++;
        const msg = err instanceof Error ? err.message : String(err);
        lines.push(`\n${fileNum} ❌ ${file}: ${msg}`);
      }
    }

    const totalMs = Date.now() - totalStart;
    lines.push("\n" + "─".repeat(60));
    lines.push(`Done: ${successCount} succeeded, ${failCount} failed — total time: ${(totalMs / 1000).toFixed(1)}s`);

    return { content: [{ type: "text", text: lines.join("\n") }] };
  }
);

// ─── Start server ─────────────────────────────────────────────────────────────

export async function startServer() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write("handy-mcp running on stdio\n");
}
