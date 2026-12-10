# Third-party notices

bedside ships these unmodified third-party files. Each keeps its own licence.

| Files | What | Source | Licence |
|---|---|---|---|
| `vendor/tf.min.js` | TensorFlow.js 4.22.0 (bundle) | npm `@tensorflow/tfjs@4.22.0` | Apache License 2.0, © Google LLC. The bundle also contains core-js and regenerator-runtime (MIT); their notices are kept inside the file. |
| `model/yamnet/model.json`, `model/yamnet/group1-shard*.bin` | YAMNet sound-event model, TensorFlow.js format, version 1 | Kaggle Models `google/yamnet`, variation `tfjs` | Apache License 2.0, © Google LLC |
| `model/yamnet/yamnet_class_map.csv` | AudioSet class names for YAMNet | `tensorflow/models`, `research/audioset/yamnet/` | Apache License 2.0, © Google LLC |

The full Apache License 2.0 text is in [LICENSES/Apache-2.0.txt](LICENSES/Apache-2.0.txt).

The automated tests can use clips from the ESC-50 dataset (K. J. Piczak, "ESC: Dataset for Environmental Sound Classification", 2015; CC BY-NC 3.0). Those clips are **not** included in this repository.
