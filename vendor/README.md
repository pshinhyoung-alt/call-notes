# vendor/anthropic-sdk.js

공식 Anthropic TypeScript SDK(`@anthropic-ai/sdk`)를 브라우저용 단일 ESM 파일로 묶은 것이다. 외부 CDN을 쓰지 않고 이 저장소에서 같은 출처로 제공해,
API 키가 저장된 화면에서 제3자 서버의 코드를 실행하지 않게 하려는 목적이다.

- 패키지: `@anthropic-ai/sdk` **1.12.0** (라이선스 Apache-2.0, `ANTHROPIC-SDK-LICENSE.txt`)
- 번들 SHA-256: `c92931cb7ee3c52fd374ce508f1616ff0e77e0551f52d8f83c0cf3ab2cc2025d`
- 만든 방법(빈 폴더에서):
  ```
  npm init -y && npm install @anthropic-ai/sdk@1.12.0 esbuild
  echo 'export { default as Anthropic } from "@anthropic-ai/sdk";' > entry.mjs
  npx esbuild entry.mjs --bundle --format=esm --platform=browser --minify --legal-comments=none --outfile=anthropic-sdk.js
  ```
- 업그레이드할 때는 새 버전으로 위 과정을 다시 하고 이 파일의 버전·해시를 갱신한다.
