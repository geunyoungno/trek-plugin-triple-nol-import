import { defineConfig } from 'tsup';

// 결과물이 두 가지다.
// 1) 플러그인 서버: TREK 이 require 로 불러오므로 CommonJS 파일 하나(server/index.js)여야 한다.
//    trek-plugin-sdk 는 TREK 이 실행 시점에 끼워 주므로 묶으면 안 된다.
// 2) 터미널용 내보내기 도구: TREK 과 무관하게 node 로 직접 실행한다.
// zod 는 devDependencies 에 있어서 tsup 이 결과물 안에 함께 묶는다.
export default defineConfig([
  {
    entry: { index: 'src/server/index.ts' },
    outDir: 'server',
    format: ['cjs'],
    outExtension: () => ({ js: '.js' }),
    target: 'node20',
    platform: 'node',
    external: ['trek-plugin-sdk'],
    clean: false,
    sourcemap: false,
    splitting: false,
  },
  {
    entry: { export: 'src/cli/export.ts' },
    outDir: 'dist/cli',
    format: ['esm'],
    outExtension: () => ({ js: '.mjs' }),
    target: 'node20',
    platform: 'node',
    banner: { js: '#!/usr/bin/env node' },
    clean: true,
    sourcemap: false,
    splitting: false,
  },
]);
