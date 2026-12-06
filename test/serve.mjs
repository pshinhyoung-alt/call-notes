// 시험용 정적 서버(파이썬 http.server는 큰 파일에서 느리고 연결이 끊기는 경우가 있어 대신 쓴다).
// 사용: node test/serve.mjs [포트=8765]   — 이 저장소 폴더를 서빙한다. 개발·시험용이며 배포에는 쓰지 않는다.
import http from "node:http";
import { createReadStream, statSync } from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const port = Number(process.argv[2] || 8765);
const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".wav": "audio/wav", ".md": "text/markdown; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".png": "image/png", ".txt": "text/plain; charset=utf-8",
};

http.createServer((req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
    if (p.endsWith("/")) p += "index.html";
    const file = resolve(join(root, normalize(p)));
    if (file !== root && !file.startsWith(root + sep)) { res.writeHead(403); res.end("forbidden"); return; } // 폴더 밖 접근 차단
    const st = statSync(file);
    if (!st.isFile()) throw new Error("not a file");
    res.writeHead(200, { "content-type": TYPES[extname(file)] || "application/octet-stream", "content-length": st.size, "cache-control": "no-store" });
    createReadStream(file).pipe(res);
  } catch {
    res.writeHead(404); res.end("not found");
  }
}).listen(port, "127.0.0.1", () => console.log(`http://localhost:${port}/ 에서 ${root} 서빙 중`));
