Mozilla's PDF.js, unchanged: the only thing in Draw that was not written for Verso. It turns the pages of a PDF into
pictures, inside the browser. It is loaded when a PDF is added to a handwritten note, and at no other time.

  from      npm pdfjs-dist 6.5.438 (Apache-2.0, LICENSE)
  sha512    vg8Pw1x+AFKy4AMDvhuWl5cOYV8d698UoEANoFFhc79hqXDnZQqnOXoxw3HG907WHOg1JYOvLhP756boddFxpA==

  pdf.min.js, pdf.worker.min.js                 legacy/build/*.min.mjs (named .js, so every server knows their type)
  openjpeg_..., jbig2_nowasm_fallback.js        wasm/ (the versions without WebAssembly, which Verso's rules for scripts refuse)
  cmaps/, fonts/, icc/                          cmaps/, standard_fonts/, iccs/ (for PDFs that do not bring their own)

To update: npm pack pdfjs-dist@<version>, check the sha512 against `npm view`, copy these files again, change this page,
and run the desktop tests (they add a PDF).
