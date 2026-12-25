declare module 'heic-decode' {
  interface HeicImage {
    width: number;
    height: number;
    /** Interleaved RGBA, 4 bytes per pixel. */
    data: Uint8ClampedArray;
  }
  function decode(input: { buffer: Uint8Array }): Promise<HeicImage>;
  export default decode;
}
