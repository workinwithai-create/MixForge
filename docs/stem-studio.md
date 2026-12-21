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
