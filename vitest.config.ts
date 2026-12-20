import { defineConfig } from 'vitest/config';

// 仅覆盖 shared 层纯函数（时间对齐、项目时长、上限校验），不依赖 DOM/Electron。
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
});
