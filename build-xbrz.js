// GPL-3.0-only with the Snes9x permission in NOTICE.txt.
import { execFileSync } from 'node:child_process'

execFileSync(process.env.ZIG || 'zig', [
  'c++', '-target', 'wasm32-wasi', '-std=c++23', '-O3', '-DNDEBUG',
  '-fno-exceptions', '-fno-rtti', '-fno-threadsafe-statics', '-mexec-model=reactor',
  '-Wl,--export=input', '-Wl,--export=scale', '-Wl,--strip-all', '-Wl,-z,stack-size=131072',
  'vendor/xbrz/bridge.cpp', 'vendor/xbrz/xbrz.cpp', '-o', 'web/xbrz.wasm'
], {stdio:'inherit'})
