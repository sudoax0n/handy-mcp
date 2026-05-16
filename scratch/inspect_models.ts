import * as ort from "onnxruntime-node";
import * as path from "path";
import * as fs from "fs";

async function inspectModel(modelPath: string) {
    try {
        const session = await ort.InferenceSession.create(modelPath);
        console.log(`Model: ${modelPath}`);
        console.log("Metadata: [Skipped]");
        console.log("Inputs:");
        for (const input of session.inputNames) {
            console.log(`  - ${input}`);
        }
        console.log("Outputs:");
        for (const output of session.outputNames) {
            console.log(`  - ${output}`);
        }

        if (modelPath.includes("decoder_joint")) {
            console.log("Running dummy inference for joint model...");
            const encoder_outputs = new ort.Tensor("float32", new Float32Array(1 * 1024 * 10), [1, 1024, 10]);
            const targets = new ort.Tensor("int32", new Int32Array([8192, 8192]), [1, 2]);
            const target_length = new ort.Tensor("int32", new Int32Array([2]), [1]);
            const states1 = new ort.Tensor("float32", new Float32Array(2 * 1 * 640), [2, 1, 640]);
            const states2 = new ort.Tensor("float32", new Float32Array(2 * 1 * 640), [2, 1, 640]);

            const results = await session.run({
                encoder_outputs,
                targets,
                target_length,
                input_states_1: states1,
                input_states_2: states2
            });

            for (const [name, tensor] of Object.entries(results)) {
                console.log(`  Output [${name}] shape: ${tensor.dims}`);
                if (name === "outputs") {
                    const data = tensor.data as Float32Array;
                    // Print first 5 and last 5 of the last U, last T
                    const lastBase = (10 - 1) * 2 * 8193 + (2 - 1) * 8193;
                    console.log(`  Output [outputs] last values: ${data.slice(lastBase + 8193 - 10, lastBase + 8193)}`);
                }
                if (tensor.dims.length <= 1) {
                    console.log(`  Output [${name}] data: ${tensor.data}`);
                }
            }
        }
    } catch (e) {
        console.error(`Error inspecting ${modelPath}: ${e}`);
    }
}

async function main() {
    const modelDir = "C:\\Users\\systemm\\AppData\\Roaming\\com.pais.handy\\models\\parakeet-tdt-0.6b-v3-int8";
    const files = [
        "nemo128.onnx",
        "encoder-model.int8.onnx",
        "decoder_joint-model.int8.onnx"
    ];

    for (const file of files) {
        await inspectModel(path.join(modelDir, file));
    }
}

main();
