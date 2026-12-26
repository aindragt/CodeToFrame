// Pembungkus tipis di atas modul WASM.
//
// Dimuat sebagai classic script (bukan ES module) supaya bisa di-inject lewat
// chrome.scripting maupun manifest. Semua file content script berbagi isolated
// world yang sama, jadi namespace di sini juga terlihat oleh content.js.
//
// WASM diekspor dengan ABI gaya C, tanpa wasm-bindgen: pemanggil mengalokasi
// buffer, menulis input di sana, memanggil fungsi, lalu membaca hasil berformat
//   [4 byte panjang][1 byte status][data]
//
// Semua fungsi di sini sinkron. WASM-nya kecil dan build-nya cepat, jadi tidak
// perlu worker.

(() => {
  const NS = (globalThis.CodeToFrame = globalThis.CodeToFrame ?? {});
  let instancePromise = null;

  /**
   * @param {string} wasmUrl
   * @returns {Promise<WasmEngine>}
   */
  NS.loadEngine = function loadEngine(wasmUrl) {
    if (!instancePromise) {
      instancePromise = (async () => {
        const response = await fetch(wasmUrl);
        if (!response.ok) {
          throw new Error(`cannot load wasm (${response.status}) from ${wasmUrl}`);
        }
        // instantiateStreaming is faster but needs the right content type; fall
        // back so this also works when the server does not set it.
        let result;
        if (typeof WebAssembly.instantiateStreaming === "function") {
          try {
            result = await WebAssembly.instantiateStreaming(response.clone(), {});
          } catch {
            result = await WebAssembly.instantiate(await response.arrayBuffer(), {});
          }
        } else {
          result = await WebAssembly.instantiate(await response.arrayBuffer(), {});
        }
        return new WasmEngine(result.instance);
      })();
    }
    return instancePromise;
  };

  class WasmEngine {
    /** @param {WebAssembly.Instance} instance */
    constructor(instance) {
      this.instance = instance;
      this.exports = instance.exports;
    }

    /**
     * Build the clipboard HTML for a scene.
     *
     * @param {object} scene
     * @returns {string} CF_HTML document
     */
    buildPaste(scene) {
      const input = new TextEncoder().encode(JSON.stringify(scene));
      const { memory, cf_alloc, cf_build_paste, cf_free, cf_result_len } =
        this.exports;

      const inPtr = cf_alloc(input.length);
      if (!inPtr) throw new Error("wasm: allocation failed for scene input");
      new Uint8Array(memory.buffer, inPtr, input.length).set(input);

      const outPtr = cf_build_paste(inPtr, input.length);
      cf_free(inPtr, input.length);
      if (!outPtr) throw new Error("wasm: cf_build_paste returned null");

      const len = cf_result_len(outPtr);
      // memory.buffer can be replaced when wasm grows its heap, so re-create the
      // view after the call rather than holding one across it.
      const view = new Uint8Array(memory.buffer, outPtr, 5 + len);
      const status = view[4];
      // ignoreBOM preserves the leading U+FEFF, which the format requires.
      const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(
        view.subarray(5, 5 + len)
      );
      cf_free(outPtr, 5 + len);

      if (status !== 0) throw new Error(text);
      return text;
    }
  }
})();

