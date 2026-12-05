import tempfile
import unittest
import wave
from pathlib import Path
from mega53 import validate_requested, verify_asset, residual
import hashlib
import shutil
import subprocess

class Contract(unittest.TestCase):
    def test_distinct_instruments(self):
        self.assertEqual(validate_requested(["vocals","bass","drums","guitar","keys","other"])[3:5], ["guitar","keys"])
    def test_overlapping_vocal_heads_rejected(self):
        with self.assertRaises(ValueError):
            validate_requested(["vocals","lead-vocal"])
    def test_partial_residual_rejected(self):
        with self.assertRaises(ValueError):
            validate_requested(["guitar","other"])
    def test_checksum(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/"asset"; p.write_bytes(b"abc")
            verify_asset(p,hashlib.sha256(b"abc").hexdigest())
            with self.assertRaises(RuntimeError): verify_asset(p,"bad")
    @unittest.skipUnless(shutil.which("ffmpeg"), "ffmpeg required")
    def test_residual_subtracts_instead_of_duplicating(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d)
            for name,value in [("mix",12000),("a",5000),("b",3000)]:
                with wave.open(str(root/(name+".wav")),"wb") as w:
                    w.setparams((2,2,44100,0,"NONE","not compressed"))
                    w.writeframes(value.to_bytes(2,"little",signed=True)*2048)
            residual(root/"mix.wav",[root/"a.wav",root/"b.wav"],root/"other.wav")
            raw=subprocess.check_output(["ffmpeg","-v","error","-i",str(root/"other.wav"),"-f","s16le","-"])
            self.assertEqual(int.from_bytes(raw[:2],"little",signed=True),4000)

if __name__=="__main__": unittest.main()

