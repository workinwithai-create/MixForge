# Music Suite adoption — MixForge 2.8.1

Source: https://github.com/GeekatplayStudio/music-suite
Pinned revision: 37c66d595e3f9af57983e6d8b8fb4bca74ea77e3
Reference: audioqi/mastering.py, _marker_regression and MARKER_NEVER_WORSEN.

## Implemented

Targeted repairs now reject material increases in harshness, sibilance, clipping,
peak-risk and mono-cancellation events even when aggregate problem load improves.
The original master remains available; rejected candidates cannot replace it.
The timeline self-check also reports regression instead of an aggregate-score win.

The count tolerance follows Music Suite: reject growth exceeding both one event
and 25%. MixForge additionally compares unioned affected time, so joining bad
sections into one longer marker cannot evade the guard. Duration tolerance is one
analysis window and 25%. These are heuristic detectors, not listening judgments.
Existing tests and synthetic PCM tests cover the integration; no listening claim.

## Reviewed, not imported

- Music Suite's gated loudness, peak limiting, windowed repairs and monotonic
  square-root scoring already have equivalents in MixForge. Duplicating them
  would introduce a second processing path.
- Its symbolic arranger is relevant to INK/SideMan, but must use the existing
  instrument routing and preserve user chord progressions before adoption.
- Mega 53 and local generation require separately installed model weights and
  hardware validation. This change does not replace the RunPod splitter or claim
  that those engines have been installed.

## License for adapted regression logic

MIT License

Copyright (c) 2026 Geekatplay Studio

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
