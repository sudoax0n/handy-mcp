import * as fs from "fs";
import * as path from "path";
import { getModel, getDefaultModel, listModels } from "./model-manager.js";
import { transcribeFile } from "./transcriber.js";
import { SUPPORTED_FORMATS } from "./audio-converter.js";

function printUsage() {
  console.log(`
🎙️ handy-mcp CLI

Usage:
  node dist/index.js                                Starts the MCP Server (default)
  node dist/index.js list                           Lists available models
  node dist/index.js transcribe <path> [options]    Transcribes a single file or batch processes a folder

Options for 'transcribe':
  --model <id>       Specific model ID to use
  --enhance          Apply volume normalization and silence removal
  --concurrency <n>  Batch only: Number of files to process in parallel (default: 1)
  --save <format>    Save transcriptions (txt, md, json)
`);
}

export async function runCli(args: string[]) {
  const command = args[0];

  if (command === "list") {
    const models = listModels();
    if (models.length === 0) {
      console.log("❌ No models found. Make sure Handy is installed.");
      return;
    }
    console.log(`✅ Found ${models.length} model(s):\n`);
    models.forEach((m, i) => {
      console.log(`${i + 1}. ${m.name}`);
      console.log(`   ID: ${m.id}`);
      console.log(`   Type: ${m.type}\n`);
    });
    return;
  }

  if (command === "transcribe") {
    const targetPath = args[1];
    if (!targetPath) {
      console.error("❌ Error: You must provide a file or folder path.");
      process.exit(1);
    }

    if (!fs.existsSync(targetPath)) {
      console.error(`❌ Error: Path not found: ${targetPath}`);
      process.exit(1);
    }

    // Parse options
    let modelId: string | undefined;
    let enhance = false;
    let concurrency = 1;
    let saveFormat: "txt" | "md" | "json" | undefined;

    for (let i = 2; i < args.length; i++) {
      if (args[i] === "--model" && args[i + 1]) {
        modelId = args[++i];
      } else if (args[i] === "--enhance") {
        enhance = true;
      } else if (args[i] === "--concurrency" && args[i + 1]) {
        concurrency = parseInt(args[++i], 10);
      } else if (args[i] === "--save" && args[i + 1]) {
        saveFormat = args[++i] as any;
      }
    }

    const model = modelId ? getModel(modelId) : getDefaultModel();
    if (!model) {
      console.error("❌ Error: Model not found. Use 'list' to see available models.");
      process.exit(1);
    }

    const stat = fs.statSync(targetPath);
    if (stat.isFile()) {
      // Single file transcription
      console.log(`🎙️ Transcribing: ${targetPath}`);
      console.log(`🤖 Model: ${model.name}`);
      if (enhance) console.log(`✨ Audio enhancement enabled`);

      try {
        const result = await transcribeFile(targetPath, model, enhance);
        console.log(`\n✅ Done in ${(result.processingMs / 1000).toFixed(1)}s`);
        console.log("─".repeat(40));
        console.log(result.text || "(no speech detected)");

        if (saveFormat && result.text) {
          const outPath = targetPath.replace(/\.[^.]+$/, `.${saveFormat}`);
          let content = result.text;
          if (saveFormat === "md") {
            content = `# Transcription\n**Model:** ${result.modelName}\n**Time:** ${new Date().toLocaleString()}\n\n---\n\n${result.text}`;
          } else if (saveFormat === "json") {
            content = JSON.stringify(result, null, 2);
          }
          fs.writeFileSync(outPath, content, "utf-8");
          console.log(`\n💾 Saved to: ${outPath}`);
        }
      } catch (e: any) {
        console.error(`❌ Transcription failed: ${e.message}`);
        process.exit(1);
      }
    } else if (stat.isDirectory()) {
      // Batch transcription
      const files = fs
        .readdirSync(targetPath)
        .filter((f) => SUPPORTED_FORMATS.includes(path.extname(f).toLowerCase()))
        .sort();

      if (files.length === 0) {
        console.log(`⚠️ No supported media files found in: ${targetPath}`);
        return;
      }

      console.log(`🎙️ Batch transcribing ${files.length} files in: ${targetPath}`);
      console.log(`🤖 Model: ${model.name}`);
      console.log(`🚦 Concurrency: ${concurrency}`);
      if (enhance) console.log(`✨ Audio enhancement enabled`);
      console.log("─".repeat(40));

      const queue = [...files];
      let successCount = 0;
      let failCount = 0;
      let skipCount = 0;
      const totalStart = Date.now();

      const worker = async () => {
        while (queue.length > 0) {
          const file = queue.shift()!;
          const index = files.indexOf(file);
          const filePath = path.join(targetPath, file);
          const fileNum = `[${index + 1}/${files.length}]`;

          // Skip existing logic (always on for CLI batch if saving)
          if (saveFormat) {
            const expectedOutPath = filePath.replace(/\.[^.]+$/, `.${saveFormat}`);
            if (fs.existsSync(expectedOutPath)) {
              console.log(`${fileNum} ⏭️  Skipped ${file} (already exists)`);
              skipCount++;
              continue;
            }
          }

          console.log(`${fileNum} ⏳ Processing ${file}...`);
          try {
            const result = await transcribeFile(filePath, model, enhance);
            successCount++;

            if (saveFormat && result.text) {
              const outPath = filePath.replace(/\.[^.]+$/, `.${saveFormat}`);
              let content = result.text;
              if (saveFormat === "md") {
                content = `# Transcription: ${file}\n\n**Model:** ${result.modelName}\n**Time:** ${new Date().toLocaleString()}\n\n---\n\n${result.text}`;
              } else if (saveFormat === "json") {
                content = JSON.stringify(result, null, 2);
              }
              fs.writeFileSync(outPath, content, "utf-8");
            }
            console.log(`${fileNum} ✅ Finished ${file} (${(result.processingMs / 1000).toFixed(1)}s)`);
          } catch (e: any) {
            failCount++;
            console.error(`${fileNum} ❌ Failed ${file}: ${e.message}`);
          }
        }
      };

      const activeWorkers = [];
      for (let i = 0; i < Math.min(concurrency, files.length); i++) {
        activeWorkers.push(worker());
      }
      await Promise.all(activeWorkers);

      const totalMs = Date.now() - totalStart;
      console.log("─".repeat(40));
      console.log(`Done: ${successCount} transcribed, ${skipCount} skipped, ${failCount} failed. Total time: ${(totalMs / 1000).toFixed(1)}s`);
    }

    return;
  }

  printUsage();
  process.exit(1);
}
