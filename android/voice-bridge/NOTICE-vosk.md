# Third-party recognition notices

Phone Life Voice Bridge bundles Vosk Android 0.3.75, JNA 5.18.1, and the `vosk-model-small-cn-0.22` Mandarin model. Vosk and the model are distributed under Apache License 2.0. JNA is dual-licensed under LGPL-2.1-or-later or Apache License 2.0; this distribution uses its Apache license option. The model is the official 42 MB lightweight Chinese model listed for Android/Raspberry Pi use; it runs locally and does not send audio over a network.

- Vosk API source and license: https://github.com/alphacep/vosk-api
- Model catalogue and license listing: https://alphacephei.com/vosk/models
- Android integration guide: https://alphacephei.com/vosk/android
- Apache License 2.0 text: https://www.apache.org/licenses/LICENSE-2.0

Bundled archive: `app/src/main/assets/vosk-model-small-cn-0.22.zip` (43,898,754 bytes), fetched from `https://alphacephei.com/vosk/models/vosk-model-small-cn-0.22.zip`. SHA-256: `3af8b0e7e0f835ae9d414ce5df580237a3cfb08d586c9fbbb0f7ff29ad5b14ba`. The model is unpacked once into the app's private files directory; audio is processed locally and no recording is retained. The Apache 2.0 license text is included as `LICENSE-APACHE-2.0.txt`.
