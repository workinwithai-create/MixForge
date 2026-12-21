"""Run from repo root after npm run build with Python Playwright and Chromium."""
import io
import os
from pathlib import Path
from urllib.parse import urlparse
import wave
from playwright.sync_api import sync_playwright

# One bar of 3/4 at 120 bpm. Half a beat of silence followed by a chord.
events = bytes.fromhex('00 ff 58 04 03 02 18 08 00 ff 51 03 07 a1 20 '
                       '30 90 3c 64 00 90 40 55 60 80 3c 00 00 80 40 00 81 10 ff 2f 00')
midi = bytes.fromhex('4d546864 00000006 0000 0001 0060 4d54726b') + len(events).to_bytes(4,'big') + events

def serve(route):
    url = urlparse(route.request.url)
    if url.hostname != 'localhost':
        return route.abort()
    path = Path('dist') / (url.path.lstrip('/') or 'index.html')
    if path.is_file() and path.resolve().is_relative_to(Path('dist').resolve()):
        return route.fulfill(path=path)
    return route.fulfill(status=404, json={})

with sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path=os.getenv('CHROMIUM'))
    context = browser.new_context(viewport={'width':390,'height':840}, accept_downloads=True)
    context.route('**/*',serve)
    page = context.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    # Observe Web Audio scheduling without replacing playback or the DSP.
    page.add_init_script('''window.starts=[];
      const original=AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start=function(...args) {
        if(this.context instanceof AudioContext && this.buffer?.duration===4.5)
          starts.push([args[0],args[1]||0]);
        return original.apply(this,args);
      };''')
    page.goto('http://localhost/stem-studio.html')
    def click(name):
        page.get_by_role('button',name=name,exact=True).first.click()
    page.locator('input[type=file]').set_input_files(
        {'name':'Chord.mid','mimeType':'audio/midi','buffer':midi})
    page.get_by_text('Chord.mid',exact=True).wait_for()
    click('Warm Sub Bass')
    click('Audition')
    page.get_by_text('Auditioning Warm Sub Bass', exact=False).wait_for()
    page.wait_for_timeout(450)
    click('Stop')
    starts = []
    for i in range(2):
        click('Print to Stem')
        page.locator('article').nth(i).wait_for()
        with page.expect_download() as download:
            page.locator('[download]').nth(i).click()
        with wave.open(io.BytesIO(download.value.path().read_bytes())) as wav:
            assert wav.getparams()[:4] == (2, 2, 48000, 216000)
            frames = memoryview(wav.readframes(216000)).cast('h')
            assert max(map(abs,frames)) <= 29204
            starts.append(next(j//2 for j,v in enumerate(frames) if abs(v)>3))
    assert starts[0]==starts[1] and 12000<=starts[0]<13000, starts
    assert page.evaluate('document.documentElement.scrollWidth')==390
    click('Loop')
    click('Play stems')
    page.wait_for_timeout(2150)
    scheduled = page.evaluate('starts')
    assert len(scheduled)>=4 and scheduled[0]==scheduled[1] and scheduled[2]==scheduled[3],scheduled
    assert abs(scheduled[2][0]-scheduled[0][0]-1.5)<.0001,scheduled
    click('Solo')
    click('Mute')
    page.get_by_label('Pan',exact=True).first.press('ArrowRight')
    page.get_by_label('Level',exact=True).first.press('ArrowLeft')
    click('Mute')
    click('Solo')
    click('Stop')
    with context.expect_page() as opened:
        click('Mix in MixForge')
    opened.value.get_by_text('Mix your stems',exact=True).first.wait_for()
    page.get_by_text('MixForge received 2 original WAVs.',exact=False).wait_for()
    click('Delete stem')
    click('Delete stem')
    assert not page.locator('article').count()
    assert not errors,errors
    print('Studio browser test passed. First audible frames',starts,'Live player starts',scheduled)
    browser.close()
