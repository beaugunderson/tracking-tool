/// <reference types="electron-vite/node" />

declare namespace NodeJS {
  interface ProcessEnv {
    ELECTRON_RENDERER_URL?: string;
  }
}
