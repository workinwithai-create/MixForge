"""Built-page Hum to MIDI regression. Uses a synthetic audio fixture, never the machine's microphone."""
import io
import math
import os
import tempfile
import wave
from array import array
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright

def phrase():
    audio = io.BytesIO()
    rate = 48000
    samples = array('h',[0])*int(rate*.2)
    for i, pitch in enumerate([48,52,55,57,55,52]):
        freq = 440*2**((pitch-69)/12)
        phase = 0
        for j in range(rate//2):
            t = j/rate
            phase += 2*math.pi*freq*(1+.012*math.sin(t*31.4))/rate
            env = max(0,min(1,t/.02,(.42-t)/.02))
            samples.append(round((3300+850*i)*env*(math.sin(phase)+.4*math.sin(phase*2))))
    with wave.open(audio,'wb') as out:
        out.setparams((1,2,rate,0,'NONE','not compressed'))
        out.writeframes(samples.tobytes())
    return audio.getvalue()

def serve(route):
    url = urlparse(route.request.url)
    assert url.hostname == 'localhost' and route.request.method=='GET',route.request.url
    path = Path('dist') / url.path.lstrip('/')
    if path.is_file() and path.resolve().is_relative_to(Path('dist').resolve()):
        return route.fulfill(path=path)
    return route.fulfill(status=404,json={})

with tempfile.TemporaryDirectory() as temp, sync_playwright() as pw:
    fixture = Path(temp,'hum.wav')
    fixture.write_bytes(phrase())
    browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM'),args=[
        '--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream',
        '--use-file-for-fake-audio-capture='+str(fixture)])
    context = browser.new_context(viewport={'width':390,'height':860},accept_downloads=True)
    context.route('**/*',serve)
    page = context.new_page()
    page.set_default_timeout(12000)
    errors=[]
    page.on('pageerror',lambda e: errors.append(str(e)))
    page.on('console',lambda msg:print(msg.text) if msg.type=='error' else None)
    page.add_init_script('''window.micTracks=[];
        const capture=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia=async opts=>{
          const stream=await capture(opts);
          micTracks.push(...stream.getTracks());
          return stream;
        };''')
    page.goto('http://localhost/stem-studio.html')
    def click(name):
        page.get_by_role('button',name=name,exact=True).first.click()
    def screen(name):
        if os.getenv('STUDIO_OUTPUT'):
            page.screenshot(path=str(Path(os.getenv('STUDIO_OUTPUT'),name+'.png')),full_page=True)
    click('Hum to MIDI')
    click('Record melody')
    page.get_by_text('Stop recording',exact=False).wait_for()
    page.wait_for_timeout(2850)
    page.get_by_text('Stop recording',exact=False).click()
    page.get_by_text('detected',exact=False).wait_for()
    print('Fake microphone',page.locator('.notes').inner_text())
    assert page.evaluate("micTracks.length===1 && micTracks.every(t=>t.readyState==='ended')")
    assert page.locator('.notes button').count()>=4
    click('Cancel melody')
    page.get_by_text('Monterey Dusk',exact=True).wait_for()
    click('Hum to MIDI')
    page.get_by_label('Import melody recording').set_input_files(fixture)
    page.get_by_text('6 detected notes',exact=False).wait_for()
    assert page.locator('.notes button').all_text_contents()==['C3','E3','G3','A3','G3','E3']
    page.get_by_label('Melody BPM').fill('120')
    page.locator('select').select_option('0.5')
    click('Note 3 G3')
    click('Up one semitone')
    assert page.locator('.notes button').nth(2).inner_text()=='G♯3'
    click('Remove note')
    assert page.locator('.notes button').count()==5
    click('Undo')
    click('Undo')
    assert page.locator('.notes button').nth(2).inner_text()=='G3'
    assert page.evaluate('document.documentElement.scrollWidth')==390
    click('Hear on piano')
    page.get_by_role('button',name='Stop piano').wait_for()
    page.wait_for_timeout(550)
    click('Stop piano')
    screen('review')
    with page.expect_download() as saved:click('Save MIDI')
    mid=saved.value.path().read_bytes()
    assert mid[:4]==b'MThd'
    click('Use as master')
    page.get_by_role('heading',name='My melody').wait_for()
    click('Restore clip')
    page.get_by_text('Monterey Dusk',exact=True).wait_for()
    page.locator('input[accept*=".mid,"]').set_input_files({'name':'Take.mid','mimeType':'audio/midi','buffer':mid})
    page.get_by_text('120 BPM',exact=True).wait_for()
    page.get_by_text('6 notes',exact=True).first.wait_for(state='attached')
    for i,sound in enumerate(['Grand Piano','Synth Strings']):
        click(sound)
        click('Audition')
        page.get_by_text('Auditioning '+sound,exact=False).wait_for()
        page.wait_for_timeout(750)
        click('Stop')
        click('Print to Stem')
        page.locator('article').nth(i).wait_for()
        with page.expect_download() as dl:page.locator('[download]').nth(i).click()
        data=dl.value.path().read_bytes()
        if os.getenv('STUDIO_OUTPUT'):
            Path(os.getenv('STUDIO_OUTPUT'),str(i)+'-hum.wav').write_bytes(data)
        with wave.open(io.BytesIO(data)) as wav:
            assert wav.getparams()[:4]==(2,2,48000,384000)
            pcm=memoryview(wav.readframes(384000)).cast('h')
            assert max(map(abs,pcm))>1000
            assert max(map(abs,pcm))<=29204
    assert page.get_by_role('button',name='Hum to MIDI').is_disabled()
    assert page.evaluate('document.documentElement.scrollWidth')==390
    screen('stack')
    page.set_viewport_size({'width':1350,'height':950})
    screen('desktop')
    assert not errors,errors
    print('Hum browser passed. Six notes, MIDI export and reimport, piano and strings, 384000 frames each.')
    browser.close()
