declare module "sherpa-onnx-node" {
  export function readWave(path: string): { samples: Float32Array; sampleRate: number };
  
  export class OnlineRecognizer {
    constructor(config: any);
    createStream(): any;
    isReady(stream: any): boolean;
    decode(stream: any): void;
    getResult(stream: any): { text: string };
  }
}
