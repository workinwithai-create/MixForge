# Stem Studio

Run `npm ci` and `npm run build`. Serve `dist` on localhost for local MIDI and presets, or run Vercel with the Node routes. Open `/stem-studio.html` from the MixForge home page. The studio owns its Tone transport on this page. The mastering page does not load React or Tone.

## Record a stack

1. Start with Monterey Dusk or load a beat-based type 0/1 MIDI clip. All tracks play through one instrument. Import keeps note starts, lengths, velocities, leading rests and final bar padding. It accepts one tempo and meter. Sustain CC, pitch bends and program changes are outside this note-only format.
2. Choose a preset or describe a sound. Dictation fills the text field where Web Speech is available. Check the words before generating. Refine current includes the existing patch. The server uses MixForge's existing `GEMINI_API_KEY`, optional `GEMINI_MODEL` and AI allowance checks. No keys enter the browser. MIDI and WAV files stay local.
3. Audition the patch alongside the audible lanes. Brightness, attack, reverb and chorus can be adjusted while playing. Attack changes affect subsequent notes. A patch swap fades the old graph and uses the new instrument for subsequent notes. Restart to hear it from bar one.
4. Print renders the current settings from the start in a separate audio context. The WAV includes two bars of tail and a 15 ms end fade. Printed stems are stereo 48 kHz 16-bit PCM. Loop playback repeats the musical bars only. Play stems mutes MIDI. Choose a new patch or unmute to audition another layer.
5. Each download is the original print. Mix in MixForge transfers 2–24 audible prints to the existing stem desk at original levels by same-origin tab messaging. Check the groups and set final levels there. Save WAVs before leaving the page. The stack lives in memory and is limited by device RAM. Remove all tracks to change the master.

## Host integration

Pass a `saveStem` callback to `StemStudio` to enable each lane's save button. The callback receives the WAV Blob, patch JSON, mix controls and track ID, plus the master clip. A signed-in host can upload to a private Supabase bucket, then store the path and metadata against its project. Throw on failure to leave the local track available. The default page does not upload or provision tables. `StudioSession.stream()` exposes a post-limiter MediaStream for a host recording live control moves. Offline print uses a snapshot.

## Checks

Run `npm test` for route validation, mocked Gemini refinement and the existing suite including live production health. With Python Playwright and Chromium installed, run `python tests/studio-browser.py` after the build. Set `CHROMIUM` to a local executable if needed. This test uses the built site and actual Web Audio, inspects the downloaded WAVs and observes loop starts. Test browser dictation and a live generated patch separately on an HTTPS preview with the Gemini key.

## Hum to MIDI

Open **Hum to MIDI** before printing a stack. Record or import up to 30 seconds of solo singing or humming. Browser recording requires a secure context and permission. Tap **Stop recording** to finish early. The recorder stops its microphone tracks on finish or cancel. The import limit is 12 MB. The original take is local to the review panel. Closing it discards the recording.

The browser decodes at 12 kHz and estimates the fundamental with a normalized difference function over 40 ms frames. A level gate, median filter and minimum note duration suppress noise and pitch wobble. This is monophonic and intended for roughly 65–1,000 Hz. Slides, strong vibrato, hard-to-hear notes, repeated pitches and room noise can produce missed or extra notes. No chords or backing track separation.

The first accepted note starts at beat one. Set the BPM for a 4/4 grid. Keep the original timing or snap it, correct individual pitches, remove unwanted notes and undo edits. **Hear on piano** plays the reviewed notes against the original take's timing or the chosen grid. Use the audio player to compare with the take. **Save MIDI** exports a standard MIDI file. **Use as master** replaces the current source. **Restore clip** returns to the previous source before printing. No voice recording is sent to Gemini.

## Piano

**Grand Piano** uses two velocity layers of [Salamander Grand Piano v3](https://github.com/sfzinstruments/SalamanderGrandPiano) by Alexander Holm, [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/). MP3 selections are packaged from @audio-samples/piano-mp3-velocity6 and @audio-samples/piano-mp3-velocity12. Build renames sharp signs for URLs. Playback transposes the nearest recorded key and applies the patch effects. Samples are served from the app's origin as needed. Keep this attribution with redistributed samples. The local source choice is saved with the patch and retained through refinement. Oscillator controls apply to the synth presets.

Run `python tests/hum-browser.py` after building to exercise the microphone path with a generated Chromium audio fixture, file import, correction, review, MIDI round-trip and both print engines. This does not validate accuracy on a human voice or on iOS.
