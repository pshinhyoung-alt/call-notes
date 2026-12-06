import { pipeline, env } from "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.1";

import { isGarbage } from "./quality.js";

env.allowLocalModels = false;

const CHUNK_S = 30;
const STRIDE_S = 5;

let current = { model: null, device: null, transcriber: null };
let gpuNote = ""; // WebGPU를 켰는데 쓰지 못한 이유 (결과 카드에 표시)

async function gpuUsable() {
  if (!self.navigator?.gpu) return "이 기기/브라우저는 WebGPU를 지원하지 않습니다.";
  try {
    const adapter = await self.navigator.gpu.requestAdapter();
    return adapter ? "" : "WebGPU 어댑터를 얻지 못했습니다(GPU 사용 불가).";
  } catch (e) {
    return "WebGPU 확인 중 오류: " + e.message;
  }
}

async function load(model, wantGpu) {
  gpuNote = "";
  let useGpu = false;
  if (wantGpu) {
    gpuNote = await gpuUsable();
    useGpu = !gpuNote;
  }
  return loadWith(model, useGpu);
}

async function loadWith(model, useGpu) {
  const device = useGpu ? "webgpu" : "wasm";
  if (current.transcriber && current.model === model && current.device === device) return current.transcriber;

  const progress_callback = (p) => {
    if (p.status === "progress") postMessage({ type: "download", file: p.file, progress: p.progress });
  };
  const options = device === "webgpu"
    ? { device, dtype: { encoder_model: "fp32", decoder_model_merged: "q4" }, progress_callback }
    : { device, dtype: "q8", progress_callback };

  let t;
  try {
    t = await pipeline("automatic-speech-recognition", `onnx-community/${model}`, options);
  } catch (e) {
    if (device === "webgpu") {
      gpuNote = "WebGPU 실행에 실패해 WASM으로 전환했습니다: " + e.message;
      postMessage({ type: "info", message: gpuNote });
      return loadWith(model, false);
    }
    throw e;
  }
  current = { model, device, transcriber: t };
  return t;
}

function runTranscribe(transcriber, pcm, duration) {
  postMessage({ type: "stage", stage: "transcribing", device: current.device });
  const step = CHUNK_S - 2 * STRIDE_S;
  const totalChunks = Math.max(1, Math.ceil(duration / step));
  let done = 0;
  return transcriber(pcm, {
    language: "korean",
    task: "transcribe",
    chunk_length_s: CHUNK_S,
    stride_length_s: STRIDE_S,
    return_timestamps: true,
    chunk_callback: () => {
      done += 1;
      postMessage({ type: "chunk", done: Math.min(done, totalChunks), total: totalChunks });
    },
  });
}

self.onmessage = async (e) => {
  const { model, wantGpu, pcm, duration } = e.data;
  try {
    postMessage({ type: "stage", stage: "loading" });
    const t0 = performance.now();
    let transcriber = await load(model, wantGpu);
    let loadMs = performance.now() - t0;

    let t1 = performance.now();
    let out = await runTranscribe(transcriber, pcm, duration);

    // 일부 폰 GPU는 WebGPU 계산이 틀어져 "!!!!"만 나온다. 깨진 결과면 WASM으로 다시 변환한다.
    if (current.device === "webgpu" && isGarbage(out.text, duration)) {
      gpuNote = "WebGPU 결과가 깨져 WASM으로 다시 변환했습니다.";
      postMessage({ type: "info", message: gpuNote });
      const t2 = performance.now();
      transcriber = await loadWith(model, false);
      loadMs += performance.now() - t2;
      t1 = performance.now();
      out = await runTranscribe(transcriber, pcm, duration);
    }
    const transcribeMs = performance.now() - t1;
    postMessage({
      type: "done",
      text: out.text || "",
      chunks: out.chunks || [],
      device: current.device,
      gpuNote,
      loadMs,
      transcribeMs,
    });
  } catch (err) {
    postMessage({ type: "error", message: String(err?.message || err) });
  }
};
