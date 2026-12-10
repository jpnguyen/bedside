// Loaded before vendor/tf.min.js. TensorFlow.js bundles an old regenerator-runtime that, in strict mode,
// falls back to Function("r", "regeneratorRuntime = r"), which our Content Security Policy blocks (no eval).
// Declaring the global first makes its plain assignment succeed, so the eval fallback never runs.
globalThis.regeneratorRuntime = undefined;
