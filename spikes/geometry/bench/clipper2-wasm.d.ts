// clipper2-wasm 0.4.0's package.json "types" points at a file that does not exist; shim it.
declare module 'clipper2-wasm/dist/es/clipper2z.js' {
  import type { MainModule } from 'clipper2-wasm/dist/clipper2z.d.ts';
  const factory: () => Promise<MainModule>;
  export default factory;
}
