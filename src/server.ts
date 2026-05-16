import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import * as fs from "fs";
import * as path from "path";
import { listModels, getModel, getDefaultModel } from "./model-manager.js";
import { transcribeFile } from "./transcriber.js";
import { getConfig } from "./config.js";
import { SUPPORTED_FORMATS } from "./audio-converter.js";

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
  "Transcribe a single audio OR video file (WAV, MP3, MP4, MKV, etc.) to text using your locally installed Handy STT models.",
  {
    file_path: z.string().describe("Absolute path to the media file to transcribe"),
    model_id: z.string().optional().describe("Model ID to use (from list_models). Defaults to your preferred model."),
    language: z.string().optional().describe("Language hint (e.g. 'en', 'es'). Not all models support this."),
    save_results: z.boolean().optional().describe("If true, saves the transcription to a file next to the audio file. Default: false."),
    save_format: z.enum(["txt", "md", "json"]).optional().default("txt").describe("The format to save the result in (txt, md, json). Default: txt."),
    enhance_audio: z.boolean().optional().default(false).describe("If true, applies volume normalization and silence removal before transcription. Improves accuracy for noisy/quiet files but takes longer. Default: false."),
  },
  async ({ file_path, model_id, save_results, save_format, enhance_audio }) => {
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
      const result = await transcribeFile(file_path, model, enhance_audio);
      const output = [
        `📄 File: ${path.basename(file_path)}`,
        `🤖 Model: ${result.modelName}`,
        `⏱️  Processing: ${(result.processingMs / 1000).toFixed(1)}s`,
        "",
        "─── Transcription ───",
        result.text || "(no speech detected)",
      ];

      if (save_results && result.text) {
        const ext = save_format === "json" ? ".json" : save_format === "md" ? ".md" : ".txt";
        const outPath = file_path.replace(/\.[^.]+$/, ext);
        let content = result.text;
        
        if (save_format === "md") {
          content = `# Transcription: ${path.basename(file_path)}\n\n**Model:** ${result.modelName}\n**Time:** ${new Date().toLocaleString()}\n\n---\n\n${result.text}`;
        } else if (save_format === "json") {
          content = JSON.stringify(result, null, 2);
        }
        
        fs.writeFileSync(outPath, content, "utf-8");
        output.push("", `💾 Saved to: ${path.basename(outPath)}`);
      }

      return { content: [{ type: "text", text: output.join("\n") }] };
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
  "Transcribe all media files in a folder. Supports Audio (WAV, MP3, etc.) and Video (MP4, MKV, etc.).",
  {
    folder_path: z.string().describe("Absolute path to the folder containing media files"),
    extensions: z
      .array(z.string())
      .optional()
      .describe(`File extensions to include. Defaults to all supported formats: ${SUPPORTED_FORMATS.join(", ")}`),
    model_id: z.string().optional().describe("Model ID to use (from list_models). Defaults to your preferred model."),
    save_results: z
      .boolean()
      .optional()
      .describe("If true, saves each transcription as a file next to the audio file. Default: false."),
    save_format: z
      .enum(["txt", "md", "json"])
      .optional()
      .default("txt")
      .describe("The format to save the results in (txt, md, json). Default: txt."),
    skip_existing: z
      .boolean()
      .optional()
      .default(true)
      .describe("If true, skips transcription for files that already have a saved result. Huge time saver! Default: true."),
    enhance_audio: z
      .boolean()
      .optional()
      .default(false)
      .describe("If true, applies volume normalization and silence removal before transcription. Default: false."),
    concurrency: z
      .number()
      .int()
      .min(1)
      .max(5)
      .optional()
      .default(1)
      .describe("Number of files to process in parallel. Default: 1. (Note: 1 is recommended for stability and to prevent system lag)."),
  },
  async ({ folder_path, extensions, model_id, save_results, save_format, skip_existing, enhance_audio, concurrency }) => {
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
      : SUPPORTED_FORMATS;

    const files = fs
      .readdirSync(folder_path)
      .filter((f) => allowedExts.includes(path.extname(f).toLowerCase()))
      .sort();

    if (files.length === 0) {
      return {
        content: [
          {
            type: "text",
            text: `⚠️ No media files found in: ${folder_path}\nLooking for: ${allowedExts.join(", ")}`,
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
    let skipCount = 0;
    const totalStart = Date.now();

    // Process files with concurrency control
    const results: string[] = [];
    const queue = [...files];
    const activeWorkers: Promise<void>[] = [];

    const worker = async () => {
      while (queue.length > 0) {
        const file = queue.shift()!;
        const index = files.indexOf(file);
        const filePath = path.join(folder_path, file);
        const fileNum = `[${index + 1}/${files.length}]`;

        // --- SMART CACHING LOGIC ---
        if (skip_existing && save_results) {
          const ext = save_format === "json" ? ".json" : save_format === "md" ? ".md" : ".txt";
          const expectedOutPath = filePath.replace(/\.[^.]+$/, ext);
          if (fs.existsSync(expectedOutPath)) {
            results[index] = `${fileNum} ⏭️  Skipped ${file} (Transcription already exists)`;
            skipCount++;
            continue;
          }
        }

        try {
          const result = await transcribeFile(filePath, model, enhance_audio);
          successCount++;

          let log = `${fileNum} ✅ ${file} (${(result.processingMs / 1000).toFixed(1)}s)\n${result.text || "(no speech detected)"}`;

          if (save_results && result.text) {
            const ext = save_format === "json" ? ".json" : save_format === "md" ? ".md" : ".txt";
            const outPath = filePath.replace(/\.[^.]+$/, ext);
            let content = result.text;
            
            if (save_format === "md") {
              content = `# Transcription: ${file}\n\n**Model:** ${result.modelName}\n**Time:** ${new Date().toLocaleString()}\n\n---\n\n${result.text}`;
            } else if (save_format === "json") {
              content = JSON.stringify(result, null, 2);
            }
            
            fs.writeFileSync(outPath, content, "utf-8");
            log += `\n   💾 Saved: ${path.basename(outPath)}`;
          }
          results[index] = log;
        } catch (err: unknown) {
          failCount++;
          const msg = err instanceof Error ? err.message : String(err);
          results[index] = `${fileNum} ❌ ${file}: ${msg}`;
        }
      }
    };

    // Start workers
    for (let i = 0; i < Math.min(concurrency, files.length); i++) {
      activeWorkers.push(worker());
    }
    await Promise.all(activeWorkers);

    lines.push(...results.filter(r => r !== undefined));

    const totalMs = Date.now() - totalStart;
    lines.push("\n" + "─".repeat(60));
    lines.push(`Done: ${successCount} transcribed, ${skipCount} skipped, ${failCount} failed — total time: ${(totalMs / 1000).toFixed(1)}s`);

    return { content: [{ type: "text", text: lines.join("\n") }] };
  }
);

// ─── Start server ─────────────────────────────────────────────────────────────

export async function startServer() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write("handy-mcp running on stdio\n");
}
