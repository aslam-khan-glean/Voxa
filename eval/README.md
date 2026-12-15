# Voxa accuracy tests

Everything here runs on your Mac. No audio or text is sent anywhere.

## Quick checks

```bash
npm test
```

Checks the text cleanup and Dictionary rules in `eval/format.test.cjs`, and corrections, suggestions and recognizer hints in `eval/personalisation.test.cjs`. For example, "the trial period" must stay text, and "clean" must never become "Glean".

## Personalisation with the real speech engine

```bash
node eval/personal-e2e.cjs
```

Speaks sentences with `say`, transcribes them with the Voxa speech helper and checks the learning workflow: Dictionary words reach the recognizer hints, a saved correction fixes the next dictation, the raw text is kept, recurring words are suggested but not saved, deleted entries stop being used, and broken learning data never stops dictation. It uses a throwaway settings file.

## Recognition accuracy (same recordings for every engine)

```bash
npm run eval:corpus   # makes eval/audio/*.wav from corpus.json with the macOS "say" voices
npm run eval          # transcribes every clip with each engine and scores it
```

`corpus.json` holds the reference sentences: short, long, conversational, fast, slow, pauses, technical terms, names, numbers, common words, and a guard sentence that must not pick up Dictionary words. Each sentence is rendered with Samantha (the main set) and a second US voice (the `alt` set). Some sentences also get quiet, pink-noise and babble versions.

The table reports, per engine, vocabulary setting and formatter:

| Column | Meaning |
| --- | --- |
| WER | word error rate: (wrong + missing + extra words) ÷ reference words |
| main / alt / noisy | WER on the Samantha clips, the second-voice clips, and the quiet/noisy clips |
| sub / miss / extra | wrong, missing and extra word counts |
| punctF1 | punctuation agreement with the reference (1.0 = identical) |
| 1stOK / lastOK | share of clips whose first / last word is right (catches clipped starts and ends) |
| ms | average time for the speech helper per clip |

Rows are named `engine|vocabulary|formatter`. Engines: `speech` (SpeechTranscriber, the default on macOS 26+), `dictation` (DictationTranscriber), `legacy` (SFSpeechRecognizer). Vocabulary: `none`, `old` (Dictionary plus the 36 built-in terms of 1.0.x), `dict` (Dictionary only). Formatters: `raw`, `baseline` (1.0.x cleanup, frozen in `eval/baseline/`), `current`.

Transcripts are cached in `eval/results/transcripts.json`; use `node eval/run.cjs --fresh` to redo them.

## Microphone capture (plays sound through the speakers)

```bash
npm run eval:capture   # old vs new capture, timed like a real push-to-talk
npm run eval:overlay   # drives the real widget code through hold, cancel, hands-free
```

`eval/capture/main.cjs` plays clips aloud and records them with the 1.0.x capture code (`legacy-capture.js`) and with `renderer/capture.js`. Options: `--keydown` (ms between key down and playback; negative means the key goes down earlier), `--release` (ms after the last word that the key is released; negative releases early), `--configs old,new-raw,new-proc`, `--clips`, `--out`. Score a run with `node eval/capture/score.cjs speech <out>`.

Synthetic voices are a stand-in for real speech: they are cleaner and more regular than a person, so absolute numbers will be better than real use. Comparisons between engines, settings and capture paths on the same audio are the useful part.
