import unittest
import numpy as np
from mega53_infer import assemble, correlation

class Calibration(unittest.TestCase):
    def test_family_calibration_and_reconstruction(self):
        t=np.arange(44100)/44100
        def tone(hz): return np.repeat((.1*np.sin(2*np.pi*hz*t))[:,None],2,axis=1).astype(np.float32)
        v,b,k,s,d,g=[tone(hz) for hz in (440,55,880,990,110,330)]
        z=np.zeros_like(v)
        raw={"vocal":v,"lead-vocal":2*v,"back-vocal":z,"bass":b,"guitar":g,"keys":k,"synth":s,"drums":.2*d}
        mix=v+b+k+s+d+g
        stems,diag=assemble(raw,["lead-vocal","back-vocal","bass","guitar","keys","drums","other"],mix,d)
        self.assertAlmostEqual(diag["vocalGain"],.5,places=5)
        self.assertLess(np.max(np.abs(stems["lead-vocal"]-v)),1e-6)
        self.assertLess(np.max(np.abs(stems["drums"]-d)),1e-6)
        self.assertLess(np.max(np.abs(stems["keys"]-k-s)),1e-6)
        self.assertLess(np.max(np.abs(stems["other"])),1e-6)
        self.assertLess(np.max(np.abs(sum(stems.values())-mix)),1e-6)
    def test_duplicate_synth_not_summed_twice(self):
        k=np.ones((20,2),np.float32)*.1
        z=np.zeros_like(k)
        raw={"vocal":z,"lead-vocal":z,"back-vocal":z,"bass":z,"guitar":z,"keys":k,"synth":k,"drums":z}
        stems,_=assemble(raw,["keys"],k)
        self.assertTrue(np.allclose(stems["keys"],k))
    def test_alignment_guard(self):
        z=np.zeros((20,2),np.float32)
        raw={k:z for k in ("vocal","lead-vocal","back-vocal","bass","guitar","keys","synth","drums")}
        with self.assertRaises(ValueError): assemble(raw,["drums"],z,z[:-1])

if __name__=="__main__":unittest.main()
